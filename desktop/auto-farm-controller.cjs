const { randomUUID } = require('node:crypto');

// On the farm map, stop waiting for the game's own Auto movement after this long without progress
// (character standing at the warp) or this long in total (Auto fighting away from the farm spot).
const ON_FARM_MAP_IDLE_MS = 2500;
const ON_FARM_MAP_NATIVE_MAX_MS = 15_000;
// Lie dead at the farm spot this long first (the game may still revive the character there); if the
// town revive button is still showing after that, revive in town and walk back on a normal channel.
const DEATH_WAIT_MS = 30_000;
const RECOVER_DELAY_MS = 20_000;
// Walking back counts as arrived only within 1 cell of the saved spot (Auto stays off until then).
const ARRIVAL_TOLERANCE_CELLS = 1;
// Arrival area (user 2026-12-17): the walk can stop a few cells short (obstacles, mobs). Inside this many cells
// of the farm point, a character that has stopped moving for ARRIVAL_AREA_STILL_MS counts as arrived, so Auto starts.
const ARRIVAL_AREA_CELLS = 4;
const ARRIVAL_AREA_STILL_MS = 1500;
// Once at the spot, Auto may fight this far away before the app walks back again.
const FARM_RANGE_MIN_CELLS = 5;

const MAP_NAME_ALIASES = { 'aurelia forum': 'rome', 'aurelia arena': 'arena', 'training grounds': 'training', 'verdant forest': 'field', 'honeybloom meadow': 'meadow',
  'frostveil pass': 'snow', 'sunscar desert': 'desert', 'mirewillow marsh': 'swamp', 'elderwood forest': 'wildwood', 'sakuramori shrine': 'shrine',
  'crimson dunes': 'dunes', 'frostfang glacier': 'glacier', 'emberfall caldera': 'caldera', 'gloomveil moor': 'moor', 'amethyst hollows': 'crystal',
  'stormcrest peaks': 'tempest', 'sunfallen citadel': 'citadel', 'iron graveyard': 'colony', 'frostbell toyworks': 'toyworks',
  'frostbell chocolate works': 'chocolate', 'starfall ruins': 'starfall', 'drowned sanctum': 'abyss', 'shattered moon': 'lunar', 'crownhold castle': 'castle',
  'จันทราแตกสลาย': 'lunar' };
function canonicalMapKey(value, learned = {}) {
  const head = String(value || '').split(/[·•|\n]/)[0].replace(/\b(?:lv|lvl|level)\.?\s*\d.*$/i, '').replace(/\s+pk$/i, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  if (!head) return '';
  return learned[head] || MAP_NAME_ALIASES[head] || head;
}

function createAutoFarmController({ request, report = () => {}, onTraveling = async () => {}, onWalkAuto = async () => {}, chooseChannel = async () => null, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let generation = 0; let enabled = false; let stopping = false; let phase = 'OFF'; let error = ''; let timer = null; let running = false;
  let lastReviveRequestAt = 0;
  let point = null; let config = {}; let deadHandled = false; let reviveWaitSince = 0; let lifeUnknownSince = 0; let retries = 0; let mapTravelRequested = ''; let mapTravelStartedAt = 0; let travelAttempts = 0; let lastProgress = null; let missingLocationSince = 0; let nextPollDelay = 1000;
  let exactFarmCellArrival = false;
  let awayOnFarmMapSince = 0;
  let settledAtFarm = false; let nearNotExactSince = 0; let areaStill = null;
  let deadSince = null; let lastPosition = null; let channelMoveAttempts = 0; let liveChannel = null;
  let readyMapKey = '';
  let nativeReviveManaged = false; let nativeMovementSince = null; let nativeMovementProgressAt = null; let nativeMovementLast = null; let nativeObserveUntil = 0;
  // Map names the page learned (Thai name -> area key, from farmState.mapAreaNames) and its current area key.
  let mapAreaNames = {}; let currentAreaKey = '';
  const mapMatchesPoint = (value) => {
    const normalized = String(value || '').trim().toLocaleLowerCase();
    if (!normalized) return false;
    if ([point?.mapKey, point?.mapName].some((target) => {
      const wanted = String(target || '').trim().toLocaleLowerCase();
      return wanted && (normalized === wanted || normalized.includes(wanted) || wanted.includes(normalized));
    })) return true;
    // One side is "lunar", the other "Shattered Moon PK" or the Thai tip: compare area keys.
    const wantedKeys = new Set([point?.mapKey, point?.mapName].map((target) => canonicalMapKey(target, mapAreaNames)).filter(Boolean));
    return wantedKeys.has(canonicalMapKey(value, mapAreaNames)) || Boolean(currentAreaKey && wantedKeys.has(currentAreaKey));
  };
  const snapshot = () => ({ status: enabled ? 'ON' : 'OFF', phase, error, enabled, stopping, channel: liveChannel?.channel ?? null, position: lastPosition, channelType: liveChannel?.channelType ?? null, updatedAt: now() });
  const emit = (next, reason = '') => { phase = next; error = reason; report(snapshot()); };
  const active = (token) => enabled && generation === token;
  const call = async (action, fields = {}, token = generation) => {
    if (!active(token)) return { success: false, reason: 'cancelled' };
    const result = await request({ requestId: randomUUID(), action, ...fields, isCurrent: () => active(token) });
    return active(token) ? result : { success: false, reason: 'cancelled' };
  };
  const state = async (token) => {
    const result = await call('farmState', {}, token);
    if (!result.success) throw new Error(result.reason || 'game-state-unavailable');
    return result.state;
  };
  const releaseMovement = async (token, keysHeld) => {
    if (keysHeld !== true) return;
    const result = await call('farmReleaseWalkKeys', {}, token);
    if (!result.success && result.reason !== 'cancelled') throw new Error(result.reason || 'farm-movement-cleanup-failed');
  };
  let traveling = false;
  // User choice 2026-12-17: on the farm map Auto stays on while walking to the spot (mobs there attack first;
  // walking with Auto off got characters killed). Auto is held off only while crossing maps.
  let walkAuto = false;
  const setWalkAuto = async (value) => {
    const next = value === true;
    if (walkAuto === next) return;
    walkAuto = next;
    try { await onWalkAuto(next); } catch {}
  };
  const setTraveling = async (value, token = null) => {
    if (traveling === (value === true)) return;
    const next = value === true;
    if (!next) {
      // Leaving travel must always end in "not traveling", even if cleanup (Save Mode restore etc.) fails,
      // otherwise every later stop/start keeps retrying it and the farm gets stuck.
      walkAuto = false;
      try { await onTraveling(false); } finally { traveling = false; }
      return;
    }
    await onTraveling(true);
    if (token !== null && !active(token)) {
      try { await onTraveling(false); } finally { traveling = false; }
      return;
    }
    traveling = true;
  };
  const setControl = async (name, desired, token) => {
    let current = await state(token);
    if (current[name] === String(desired)) return;
    let result = name === 'auto' ? await call('farmSetAuto', { enabled: desired }, token) : { success: false, reason: 'use-ui-control' };
    if (!result.success && (name !== 'auto' || result.reason === 'scene-auto-unavailable')) result = await call('farmToggleControl', { name: name === 'auto' ? 'auto-play' : 'auto-lock' }, token);
    if (!result.success) throw new Error(`${name}-control-unavailable`);
    const deadline = now() + 3000;
    while (active(token) && now() < deadline) {
      current = await state(token);
      if (current[name] === String(desired)) return;
      await new Promise((resolve) => setTimer(resolve, 100));
    }
    throw new Error(`${name}-readback-failed`);
  };
  const handleDeath = async (token) => {
    const current = await state(token);
    if (deadSince === null) deadSince = now();
    if (deadHandled && !nativeReviveManaged) {
      // Town revive was asked for but the character is still dead: ask again (the bridge tries the next method) every 10 s.
      if (now() - (lastReviveRequestAt || 0) >= 10_000) {
        lastReviveRequestAt = now();
        const again = await call('farmRevive', {}, token).catch((failure) => ({ success: false, reason: failure.message }));
        emit('WAITING_FOR_TOWN_REVIVE', again.success ? again.reason || 'town-revive-requested-again' : again.reason || 'town-revive-retry-failed');
        return;
      }
      emit('WAITING_FOR_TOWN_REVIVE'); return;
    }
    if (!deadHandled) {
      // First dead reading: stop app movement and lie dead; the game may still revive in place.
      await call('farmForgetMovementOwnership', {}, token);
      deadHandled = true; nativeReviveManaged = true; reviveWaitSince = now();
    }
    if (current.auto === 'true') await setTraveling(false, token);
    const waited = now() - deadSince;
    const townReviveShowing = current.deathEvidence?.reviveButtonVisible === true || current.reviveAvailable === true;
    if (waited < Number(config.deathWaitMs ?? DEATH_WAIT_MS) || !townReviveShowing) {
      const left = Math.max(0, Math.ceil((Number(config.deathWaitMs ?? DEATH_WAIT_MS) - waited) / 1000));
      emit('WAITING_DEAD', left > 0 ? `town-revive-in-${left}s` : 'waiting-for-town-revive-button');
      return;
    }
    // Dead for too long and the town revive button is still there: revive in town ourselves.
    await setTraveling(true, token);
    if (!active(token)) return;
    emit('DEATH_DETECTED', 'dead-too-long-reviving-in-town');
    if (current.lock === 'true') await setControl('lock', false, token);
    lastReviveRequestAt = now();
    const revive = await call('farmRevive', {}, token);
    if (!revive.success) throw new Error(revive.reason || 'revive-unavailable');
    deadHandled = true; nativeReviveManaged = false;
    reviveWaitSince = now();
    retries = 0;
    emit('RETURNING_TO_TOWN', revive.reason || 'town-revive-requested');
  };
  // Farm mode is a standing order from the player: a failed step never switches it off. Clean up, wait, start over.
  const pauseAndRetry = async (reason, token) => {
    emit('RECOVERING', reason);
    await request({ requestId: randomUUID(), action: 'farmStop' }).catch(() => {});
    // A failed cleanup here must not escape the tick: the loop would never be scheduled again.
    await setTraveling(false, token).catch(() => {});
    deadHandled = false; nativeReviveManaged = false; reviveWaitSince = 0; lifeUnknownSince = 0; retries = 0; // deadSince kept: still dead = no new 30 s wait
    travelAttempts = 0; mapTravelRequested = ''; mapTravelStartedAt = 0; lastProgress = null; missingLocationSince = 0;
    settledAtFarm = false; nearNotExactSince = 0; areaStill = null; nativeObserveUntil = 0;
    nextPollDelay = RECOVER_DELAY_MS;
  };
  const tick = async (token) => {
    if (!active(token) || running) return;
    running = true;
    try {
      let current = await state(token);
      if (current.mapAreaNames && typeof current.mapAreaNames === 'object') mapAreaNames = current.mapAreaNames;
      currentAreaKey = typeof current.areaKey === 'string' ? current.areaKey.toLocaleLowerCase() : '';
      nextPollDelay = 1000;
      lastPosition = current.x != null && current.y != null ? `${current.mapKey || '-'} ${current.x},${current.y}` : null;
      const lifeState = current.lifeState || (current.dead === true ? 'dead' : 'unknown');
      const coordsValid = current.x !== null && current.x !== undefined && current.x !== ''
        && current.y !== null && current.y !== undefined && current.y !== ''
        && Number.isFinite(Number(current.x)) && Number.isFinite(Number(current.y));
      const mapReadbackReady = coordsValid && typeof current.mapKey === 'string' && Boolean(current.mapKey)
        && (current.sceneAvailable !== true || current.sceneUiMapMatches === true);
      if (lifeState === 'unknown' && current.screenSaver === true) {
        await setTraveling(true, token);
        if (!active(token)) return;
        const fresh = await state(token);
        current = fresh;
        if (fresh.screenSaver === true) {
          const unlocked = await call('farmUnlockScreenSaver', {}, token);
          if (!unlocked.success) throw new Error(unlocked.reason || 'save-mode-unlock-unavailable');
          const deadline = now() + 3000;
          let verified = false;
          while (active(token) && now() < deadline) {
            current = await state(token);
            if (current.screenSaver === false) { verified = true; break; }
            await new Promise((resolve) => setTimer(resolve, 100));
          }
          if (!active(token)) return;
          if (!verified) throw new Error('save-mode-unlock-unconfirmed');
        }
        nextPollDelay = 200;
        emit('WAITING_FOR_LIFE_STATE', 'save-mode-unlocked-reading-life-state');
        return;
      }
      if (lifeState === 'alive' && !deadHandled) deadSince = null;
      if (lifeState === 'dead') {
        await setWalkAuto(false);
        lifeUnknownSince = 0;
        await releaseMovement(token, current.walkKeysHeld);
        if (current.auto !== 'true') await setTraveling(true, token);
        if (!active(token)) return;
        if (!nativeReviveManaged && deadHandled && reviveWaitSince && now() - reviveWaitSince >= 90_000) {
          await pauseAndRetry('town-revive-readback-timeout', token);
          return;
        }
        await handleDeath(token);
        nextPollDelay = 1000;
        return;
      }
      // Already on the farm map but away from the farm spot (e.g. standing or fighting at the warp): give the
      // game's own Auto movement a short grace period only, then walk to the farm coordinates ourselves.
      // Near the spot nothing changes, so normal Auto farming around the spot is left alone.
      const onFarmMap = coordsValid && [current.mapKey, current.location?.mapKey, current.location?.mapName].some(mapMatchesPoint);
      const nearFarmPoint = onFarmMap
        && Math.abs(Number(current.x) - Number(point.x)) <= Number(config.arrivalTolerance ?? ARRIVAL_TOLERANCE_CELLS)
        && Math.abs(Number(current.y) - Number(point.y)) <= Number(config.arrivalTolerance ?? ARRIVAL_TOLERANCE_CELLS);
      // Once the farm spot was reached, Auto may chase mobs around it: stay "at farm" (Auto on, no walk-back)
      // until the character leaves the farm range, instead of walking back for every step off the exact cell.
      const tolerance = Number(config.arrivalTolerance ?? ARRIVAL_TOLERANCE_CELLS);
      const leaveCells = Math.max(FARM_RANGE_MIN_CELLS, tolerance + 2, config.rangeEnabled === true && Number(config.rangeRadius) > 0 ? Number(config.rangeRadius) / 32 : 0);
      const withinFarmRange = onFarmMap && Math.abs(Number(current.x) - Number(point.x)) <= leaveCells
        && Math.abs(Number(current.y) - Number(point.y)) <= leaveCells;
      if (!withinFarmRange || lifeState === 'dead') settledAtFarm = false;
      // Not walking back and already near the spot (e.g. started there with Auto farming): settle right away.
      const staysAtFarm = settledAtFarm && withinFarmRange || nearFarmPoint && !traveling;
      if (!onFarmMap || nearFarmPoint) awayOnFarmMapSince = 0;
      else if (!awayOnFarmMapSince) awayOnFarmMapSince = now();
      const takeOverNativeMovement = () => onFarmMap && !nearFarmPoint && nativeMovementSince !== null
        && (now() - nativeMovementProgressAt >= ON_FARM_MAP_IDLE_MS || now() - awayOnFarmMapSince >= ON_FARM_MAP_NATIVE_MAX_MS);
      // While the app itself is driving the trip back (not the game's own death return), Auto being on is
      // leftover (e.g. the game resumes Auto after a town trip/warp). Do not hand control back to it on
      // arrival; go straight to the farm coordinates in this same tick.
      const appDrivenTrip = traveling && !deadHandled && !nativeReviveManaged && !(nativeObserveUntil && now() < nativeObserveUntil);
      const nativeMovement = !appDrivenTrip && !staysAtFarm && current.auto === 'true' && current.sceneMovementActive === true
        && current.sceneMovementStalled !== true && current.appMovementActive !== true;
      if (nativeMovement) {
        const position = { map: current.sceneMapKey || current.mapKey || '', x: current.sceneX, y: current.sceneY };
        if (nativeMovementSince === null) { nativeMovementSince = now(); nativeMovementProgressAt = now(); nativeMovementLast = position; }
        else if (position.map !== nativeMovementLast?.map || Number.isFinite(position.x) && Number.isFinite(position.y)
          && Number.isFinite(nativeMovementLast?.x) && Number.isFinite(nativeMovementLast?.y)
          && Math.hypot(position.x - nativeMovementLast.x, position.y - nativeMovementLast.y) >= 1) {
          nativeMovementLast = position; nativeMovementProgressAt = now();
        }
        if (!takeOverNativeMovement()) {
          nextPollDelay = 350;
          await setTraveling(false, token);
          if (!active(token)) return;
          lastProgress = null; travelAttempts = 0;
          emit('WAITING_FOR_GAME_RETURN', 'game-auto-movement-in-progress');
          return;
        }
      }
      const nativeCoordinateProgress = !appDrivenTrip && !staysAtFarm && current.auto === 'true' && current.sceneMovementActive !== true
        && current.sceneMovementStalled !== true && current.appMovementActive !== true
        && Number.isFinite(current.sceneX) && Number.isFinite(current.sceneY);
      if (nativeCoordinateProgress) {
        const position = { map: current.sceneMapKey || current.mapKey || '', x: current.sceneX, y: current.sceneY };
        if (nativeMovementSince === null) { nativeMovementSince = now(); nativeMovementProgressAt = now(); nativeMovementLast = position; }
        else if (position.map !== nativeMovementLast?.map || Math.hypot(position.x - nativeMovementLast.x, position.y - nativeMovementLast.y) >= 1) {
          nativeMovementLast = position; nativeMovementProgressAt = now();
        }
        if ((now() - nativeMovementSince < 3000 || now() - nativeMovementProgressAt < 10_000) && !takeOverNativeMovement()) {
          await setTraveling(false, token);
          if (!active(token)) return;
          lastProgress = null; travelAttempts = 0; nextPollDelay = 350;
          emit('WAITING_FOR_GAME_RETURN', 'observing-game-auto-movement');
          return;
        }
      } else { nativeMovementSince = null; nativeMovementProgressAt = null; nativeMovementLast = null; }
      if (deadHandled) {
        if (lifeState !== 'alive' || !mapReadbackReady) {
          if (reviveWaitSince && now() - reviveWaitSince >= 90_000) {
            await pauseAndRetry('town-revive-readback-timeout', token);
            return;
          }
          nextPollDelay = 350;
          emit(lifeState === 'unknown' ? 'WAITING_FOR_REVIVE_READBACK' : 'WAITING_FOR_TOWN_MAP', current.lifeStateReason || 'waiting-for-revive-and-map-readback');
          return;
        }
        if (nativeReviveManaged) nativeObserveUntil = now() + 3000;
        deadHandled = false; reviveWaitSince = 0; deadSince = null; mapTravelRequested = ''; mapTravelStartedAt = 0;
      }
      if (nativeObserveUntil && now() < nativeObserveUntil) {
        // The game switches Auto off on revive; let it back on now (the walk-back hold set while dead would keep it off).
        await setTraveling(false, token);
        if (!active(token)) return;
        lastProgress = null; travelAttempts = 0; nextPollDelay = 350;
        emit('WAITING_FOR_GAME_RETURN', 'observing-game-return-after-revive');
        return;
      }
      nativeObserveUntil = 0;
      nativeReviveManaged = false;
      if (lifeState === 'unknown') {
        if (!lifeUnknownSince) lifeUnknownSince = now();
        if (now() - lifeUnknownSince >= 30_000) {
          await pauseAndRetry('character-life-state-unavailable', token);
          return;
        }
        nextPollDelay = 350;
        emit('WAITING_FOR_LIFE_STATE', current.lifeStateReason || 'character-life-state-unconfirmed');
        return;
      }
      lifeUnknownSince = 0;
      const mapMatches = [current.mapKey, current.location?.mapKey, current.location?.mapName].some(mapMatchesPoint);
      const sceneUiReady = current.sceneAvailable !== true || Boolean(current.uiMapKey)
        && mapMatchesPoint(current.uiMapKey) && mapMatchesPoint(current.sceneMapKey || current.mapKey);
      if (!mapMatches) exactFarmCellArrival = false;
      if (!mapMatches || !sceneUiReady) {
        readyMapKey = '';
        exactFarmCellArrival = false;
      } else {
        const currentReadyMap = String(current.sceneMapKey || current.mapKey || current.uiMapKey);
        if (readyMapKey !== currentReadyMap) {
          lastProgress = null;
          travelAttempts = 0;
          exactFarmCellArrival = false;
        }
        readyMapKey = currentReadyMap;
      }
      if (mapMatches && !sceneUiReady) {
        await setTraveling(true, token);
        if (!active(token)) return;
        await releaseMovement(token, current.walkKeysHeld);
        nextPollDelay = 200;
        emit('WAITING_FOR_MAP', 'waiting-for-map-readback');
        return;
      }
      const exactCellRequired = mapMatches && (exactFarmCellArrival || current.minimapDirectReturn === true);
      const exactCell = Math.floor(Number(current.x)) === Math.floor(Number(point.x)) && Math.floor(Number(current.y)) === Math.floor(Number(point.y));
      // The minimap walk can stop one cell short; within tolerance for a few seconds counts as arrived.
      if (exactCellRequired && nearFarmPoint && !exactCell) { if (!nearNotExactSince) nearNotExactSince = now(); }
      else nearNotExactSince = 0;
      const areaCells = Math.max(Number(config.arrivalTolerance ?? ARRIVAL_TOLERANCE_CELLS), Number(config.arrivalArea ?? ARRIVAL_AREA_CELLS));
      const inArrivalArea = mapMatches && coordsValid && Math.abs(Number(current.x) - Number(point.x)) <= areaCells && Math.abs(Number(current.y) - Number(point.y)) <= areaCells;
      if (!inArrivalArea) areaStill = null;
      else if (!areaStill || Math.abs(areaStill.x - Number(current.x)) > 0.05 || Math.abs(areaStill.y - Number(current.y)) > 0.05) areaStill = { x: Number(current.x), y: Number(current.y), at: now() };
      const stoppedInArea = Boolean(areaStill) && now() - areaStill.at >= ARRIVAL_AREA_STILL_MS;
      const arrived = staysAtFarm || stoppedInArea || (exactCellRequired
        ? exactCell || (nearNotExactSince > 0 && now() - nearNotExactSince >= 4000)
        : nearFarmPoint);
      if (current.screenSaver === true && !(mapMatches && sceneUiReady && coordsValid && arrived)) {
        await setTraveling(true, token);
        if (!active(token)) return;
        current = await state(token);
        if (current.screenSaver === true) {
          const unlocked = await call('farmUnlockScreenSaver', {}, token);
          if (!unlocked.success) throw new Error(unlocked.reason || 'save-mode-unlock-unavailable');
          const deadline = now() + 3000;
          let verified = false;
          while (active(token) && now() < deadline) {
            const readback = await state(token);
            current = readback;
            if (readback.screenSaver === false) { verified = true; break; }
            await new Promise((resolve) => setTimer(resolve, 100));
          }
          if (!active(token)) return;
          if (!verified) throw new Error('save-mode-unlock-unconfirmed');
        }
      }
      if (mapMatches && sceneUiReady && coordsValid && arrived) {
        settledAtFarm = true; nearNotExactSince = 0; areaStill = null;
        await releaseMovement(token, current.walkKeysHeld);
        mapTravelRequested = '';
        await setTraveling(false, token);
        retries = 0; lastProgress = null;
        liveChannel = Number.isSafeInteger(Number(current.channel)) && Number(current.channel) > 0
          ? { channel: Number(current.channel), channelType: current.channelType || 'normal' } : null;
        // Several accounts may farm the same preset spot: on a normal channel, move away from a channel
        // another of them is already on (least crowded free channel first).
        const target = liveChannel ? await chooseChannel({ ...liveChannel, channelOnline: current.channelOnline || null, point }) : null;
        if (!active(token)) return;
        if (target && Number.isSafeInteger(target.channel) && target.channel !== liveChannel.channel && channelMoveAttempts < 3) {
          channelMoveAttempts += 1;
          emit('CHANGING_CHANNEL', `channel-${liveChannel.channel}-shared-moving-to-${target.channel}`);
          const moved = await call('farmMoveChannel', { channel: target.channel }, token).catch((failure) => ({ success: false, reason: failure.message }));
          if (!active(token)) return;
          if (moved.success) { liveChannel = { channel: target.channel, channelType: 'normal' }; channelMoveAttempts = 0; }
          else emit('CHANGING_CHANNEL', `${moved.reason || 'channel-move-failed'} (${channelMoveAttempts}/3)`);
          nextPollDelay = 1000;
          return;
        }
        if (!target) channelMoveAttempts = 0;
        emit('AT_FARM', ''); return;
      }
      await setTraveling(true, token);
      if (!active(token)) return;
      if (!mapMatches || !coordsValid) await releaseMovement(token, current.walkKeysHeld);
      // Only switch Lock off when it is actually on; an unreadable Lock right after a warp must not stall the walk.
      if (current.lock === 'true') await setControl('lock', false, token);
      if (!mapMatches) {
        await setWalkAuto(false);
        exactFarmCellArrival = false;
        nextPollDelay = 200;
        emit(mapTravelRequested ? 'WAITING_FOR_MAP' : 'RETURNING_TO_MAP');
        if (mapTravelRequested === point.mapKey && now() - mapTravelStartedAt < 60000) return;
        if (mapTravelRequested === point.mapKey) { travelAttempts += 1; if (travelAttempts > 3) { await pauseAndRetry('farm-map-travel-timeout', token); return; } }
        const result = await call('farmTravelStep', { anchor: { mapKey: point.mapKey, mapName: point.mapName, x: point.x, y: point.y, tolerance: config.arrivalTolerance ?? ARRIVAL_TOLERANCE_CELLS } }, token);
        if (!result.success) throw new Error(result.reason || 'farm-map-travel-unavailable');
        if (result.reason === 'waiting-for-map-readback') {
          emit('WAITING_FOR_MAP', result.reason);
          return;
        }
        if (result.reason === 'waiting-for-existing-game-movement') {
          lastProgress = null; travelAttempts = 0; nextPollDelay = 350;
          emit('WAITING_FOR_GAME_RETURN', 'game-movement-started-before-farm-command');
          return;
        }
        mapTravelRequested = point.mapKey;
        mapTravelStartedAt = now();
        emit(result.command === 'town-trip' ? 'TOWN_TRIP_REQUESTED' : 'WAITING_FOR_MAP', result.reason || '');
        return;
      }
      mapTravelRequested = '';
      if (!coordsValid) {
        if (!missingLocationSince) missingLocationSince = now();
        nextPollDelay = 200;
        if (now() - missingLocationSince >= 5000) { await pauseAndRetry('coordinates-unavailable', token); }
        else emit('WAITING_FOR_LOCATION', 'coordinates-unavailable');
        return;
      }
      missingLocationSince = 0;
      if (lastProgress && (lastProgress.mapKey !== current.mapKey || Math.abs(lastProgress.x - Number(current.x)) > 0.05 || Math.abs(lastProgress.y - Number(current.y)) > 0.05)) travelAttempts = 0;
      if (!lastProgress || lastProgress.mapKey !== current.mapKey || Math.abs(lastProgress.x - Number(current.x)) > 0.05 || Math.abs(lastProgress.y - Number(current.y)) > 0.05) lastProgress = { mapKey: current.mapKey, x: Number(current.x), y: Number(current.y), at: now() };
      else if (now() - lastProgress.at >= 2500) {
        travelAttempts += 1;
        // With Auto on the character stops to fight on the way; that is not a stalled walk.
        if (walkAuto) travelAttempts = 0;
        else if (travelAttempts > 3) { await pauseAndRetry('farm-movement-stalled', token); return; }
        lastProgress = { ...lastProgress, at: now() };
        emit('RETRYING', `movement-no-progress (${travelAttempts}/3)`);
      }
      if (traveling && !deadHandled && config.walkWithAuto !== false) await setWalkAuto(true);
      emit('RETURNING_TO_POINT');
      nextPollDelay = 350;
      const step = await call('farmTravelStep', { anchor: { mapKey: point.mapKey, mapName: point.mapName, x: point.x, y: point.y, tolerance: config.arrivalTolerance ?? ARRIVAL_TOLERANCE_CELLS, autoWhileWalking: walkAuto } }, token);
      if (!step.success) throw new Error(step.reason || 'farm-movement-unavailable');
      if (step.reason === 'waiting-for-existing-game-movement') {
        lastProgress = null; travelAttempts = 0; nextPollDelay = 350;
        emit('WAITING_FOR_GAME_RETURN', 'game-movement-started-before-farm-command');
        return;
      }
      if (step.command === 'minimap-click') exactFarmCellArrival = true;
      retries = 0;
      if (step.arrived) emit('VERIFYING_ARRIVAL');
      else emit('MOVING_TO_POINT', step.minimapReason ? `${step.reason || 'walking'} (walking by keys, minimap: ${step.minimapReason})` : step.reason || '');
    } catch (failure) {
      if (!active(token) || failure.message === 'cancelled') return;
      retries += 1;
      if (retries <= 3) emit('RETRYING', `${failure.message || 'farm-recovery-failed'} (${retries}/3)`);
      else { await pauseAndRetry(failure.message || 'farm-recovery-failed', token); }
    } finally { running = false; }
  };
  // Always schedule the next tick, even if this one threw, so the farm loop can never die silently.
  const schedule = (token) => { if (active(token)) timer = setTimer(async () => { try { await tick(token); } catch {} schedule(token); }, nextPollDelay); };
  const start = (farmPoint, farmConfig = {}) => {
    if (!farmPoint) return { success: false, reason: 'farm-point-not-saved' };
    if (stopping) return { success: false, reason: 'auto-farm-stopping' };
    if (enabled) return { success: true, reason: 'already-running' };
    generation += 1; enabled = true; point = { ...farmPoint }; config = { ...farmConfig }; deadHandled = false; nativeReviveManaged = false; nativeMovementSince = null; nativeObserveUntil = 0; retries = 0; mapTravelRequested = ''; mapTravelStartedAt = 0; travelAttempts = 0; lastProgress = null; missingLocationSince = 0; nextPollDelay = 1000; exactFarmCellArrival = false; readyMapKey = ''; awayOnFarmMapSince = 0; deadSince = null; settledAtFarm = false; nearNotExactSince = 0; areaStill = null; channelMoveAttempts = 0; liveChannel = null;
    const token = generation; emit('STARTING'); void tick(token).catch(() => {}).finally(() => schedule(token));
    return { success: true, reason: 'auto-farm-started' };
  };
  const stop = async () => {
    if (!enabled && !stopping) return { success: true, reason: 'auto-farm-already-stopped' };
    generation += 1; enabled = false; stopping = true; exactFarmCellArrival = false; if (timer !== null) clearTimer(timer); timer = null;
    emit('STOPPING');
    let result;
    try { result = await request({ requestId: randomUUID(), action: 'farmStop' }); }
    catch (failure) { result = { success: false, reason: failure.message || 'farm-stop-cleanup-failed' }; }
    // stopping must be cleared whatever happens, otherwise start() answers "auto-farm-stopping" forever.
    try { await setTraveling(false); }
    catch (failure) { if (result.success) result = { success: false, reason: failure.message || 'farm-stop-cleanup-failed' }; }
    finally { stopping = false; running = false; }
    emit('OFF', result.success ? '' : result.reason || 'farm-stop-cleanup-failed');
    return { success: result.success === true, reason: result.success ? 'auto-farm-stopped' : result.reason || 'farm-stop-cleanup-failed' };
  };
  const update = async (farmPoint, farmConfig = config) => {
    if (!enabled) return { success: true, reason: 'auto-farm-not-running' };
    if (!farmPoint) return { success: false, reason: 'farm-point-not-saved' };
    if (JSON.stringify(point) === JSON.stringify(farmPoint) && JSON.stringify(config) === JSON.stringify(farmConfig)) return { success: true, reason: 'auto-farm-configuration-unchanged' };
    const token = generation;
    if (timer !== null) clearTimer(timer);
    let liveState = null;
    try { const readback = await request({ requestId: randomUUID(), action: 'farmState' }); if (readback?.success) liveState = readback.state; } catch {}
    if (generation !== token || !enabled) return { success: false, reason: 'cancelled' };
    const nativeReturnInProgress = liveState?.auto === 'true' && (liveState.lifeState === 'dead'
      || liveState.sceneMovementActive === true && liveState.sceneMovementStalled !== true && liveState.appMovementActive !== true
      || nativeReviveManaged || nativeObserveUntil > now()
      || liveState.sceneMovementActive !== true && nativeMovementSince !== null && now() - nativeMovementProgressAt < 10_000);
    if (nativeReturnInProgress) {
      generation += 1; point = { ...farmPoint }; config = { ...farmConfig }; retries = 0; travelAttempts = 0; mapTravelRequested = ''; mapTravelStartedAt = 0; lastProgress = null;
      if (nativeMovementSince === null) { nativeMovementSince = now(); nativeMovementProgressAt = now(); nativeMovementLast = { map: liveState.sceneMapKey || liveState.mapKey || '', x: liveState.sceneX, y: liveState.sceneY }; }
      if (timer !== null) clearTimer(timer); timer = null; stopping = false; emit('WAITING_FOR_GAME_RETURN', 'settings-updated-during-game-auto-movement');
      const nextToken = generation; void tick(nextToken).finally(() => schedule(nextToken));
      return { success: true, reason: 'auto-farm-updated-during-game-return' };
    }
    stopping = true; emit('RECONFIGURING');
    let cleanup;
    try { cleanup = await request({ requestId: randomUUID(), action: 'farmStop' }); }
    catch (failure) { cleanup = { success: false, reason: failure.message || 'farm-update-cleanup-failed' }; }
    if (generation !== token || !enabled) { stopping = false; return { success: false, reason: 'cancelled' }; }
    if (!cleanup.success) { enabled = false; stopping = false; emit('ERROR', cleanup.reason || 'farm-update-cleanup-failed'); return { success: false, reason: cleanup.reason || 'farm-update-cleanup-failed' }; }
    generation += 1; point = { ...farmPoint }; config = { ...farmConfig }; stopping = false; retries = 0; travelAttempts = 0; mapTravelRequested = ''; mapTravelStartedAt = 0; lastProgress = null; missingLocationSince = 0; exactFarmCellArrival = false; readyMapKey = '';
    const nextToken = generation; emit('STARTING'); void tick(nextToken).finally(() => schedule(nextToken));
    return { success: true, reason: 'auto-farm-config-updated' };
  };
  const updateConfig = (farmConfig = {}) => {
    config = { ...config, ...farmConfig };
    return { success: true, reason: 'auto-farm-config-updated' };
  };
  const dispose = () => stop();
  return { start, stop, update, updateConfig, dispose, snapshot };
}

module.exports = { createAutoFarmController };
