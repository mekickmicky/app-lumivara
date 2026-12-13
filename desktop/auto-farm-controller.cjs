const { randomUUID } = require('node:crypto');

function createAutoFarmController({ request, report = () => {}, onTraveling = async () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let generation = 0; let enabled = false; let stopping = false; let phase = 'OFF'; let error = ''; let timer = null; let running = false;
  let point = null; let config = {}; let deadHandled = false; let retries = 0; let mapTravelRequested = ''; let mapTravelStartedAt = 0; let travelAttempts = 0; let lastProgress = null; let missingLocationSince = 0; let nextPollDelay = 1000;
  let exactFarmCellArrival = false;
  let readyMapKey = '';
  const mapMatchesPoint = (value) => {
    const normalized = String(value || '').trim().toLocaleLowerCase();
    return Boolean(normalized && [point?.mapKey, point?.mapName].some((target) => {
      const wanted = String(target || '').trim().toLocaleLowerCase();
      return wanted && (normalized === wanted || normalized.includes(wanted) || wanted.includes(normalized));
    }));
  };
  const snapshot = () => ({ status: enabled ? 'ON' : 'OFF', phase, error, enabled, stopping, updatedAt: now() });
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
  const setTraveling = async (value, token = null) => {
    if (traveling === (value === true)) return;
    const next = value === true;
    await onTraveling(next);
    if (next && token !== null && !active(token)) {
      await onTraveling(false);
      return;
    }
    traveling = next;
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
    if (deadHandled) { emit('REVIVING'); return; }
    emit('DEATH_DETECTED');
    await setControl('lock', false, token);
    const mode = await call('farmSetReviveMode', {}, token);
    if (!mode.success) throw new Error(mode.reason || 'town-revive-mode-unavailable');
    const revive = await call('farmRevive', {}, token);
    if (!revive.success) throw new Error(revive.reason || 'revive-unavailable');
    deadHandled = true;
    retries = 0;
    emit('REVIVE_REQUESTED');
  };
  const tick = async (token) => {
    if (!active(token) || running) return;
    running = true;
    try {
      let current = await state(token);
      nextPollDelay = 1000;
      if (current.dead) { await releaseMovement(token, current.walkKeysHeld); await setTraveling(true, token); if (!active(token)) return; await handleDeath(token); return; }
      if (deadHandled) { deadHandled = false; mapTravelRequested = ''; }
      const mapMatches = [current.mapKey, current.location?.mapKey, current.location?.mapName].some(mapMatchesPoint);
      const sceneUiReady = current.sceneAvailable !== true || Boolean(current.uiMapKey)
        && mapMatchesPoint(current.uiMapKey) && mapMatchesPoint(current.sceneMapKey || current.mapKey);
      const coordsValid = current.x !== null && current.x !== undefined && current.x !== ''
        && current.y !== null && current.y !== undefined && current.y !== ''
        && Number.isFinite(Number(current.x)) && Number.isFinite(Number(current.y));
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
      const arrived = exactCellRequired
        ? Math.floor(Number(current.x)) === Math.floor(Number(point.x)) && Math.floor(Number(current.y)) === Math.floor(Number(point.y))
        : Math.abs(Number(current.x) - Number(point.x)) <= Number(config.arrivalTolerance ?? 3)
          && Math.abs(Number(current.y) - Number(point.y)) <= Number(config.arrivalTolerance ?? 3);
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
        await releaseMovement(token, current.walkKeysHeld);
        mapTravelRequested = '';
        await setTraveling(false, token);
        retries = 0; lastProgress = null;
        const channelMatches = !point.channel || (current.channel === Number(point.channel) && current.channelType === (point.channelType || 'normal'));
        emit(channelMatches ? 'AT_FARM' : 'AT_FARM_CHANNEL_MISMATCH', channelMatches ? '' : `expected-${point.channel}-${point.channelType || 'normal'}`); return;
      }
      await setTraveling(true, token);
      if (!active(token)) return;
      if (!mapMatches || !coordsValid) await releaseMovement(token, current.walkKeysHeld);
      if (current.lock !== 'false') await setControl('lock', false, token);
      if (!mapMatches) {
        exactFarmCellArrival = false;
        nextPollDelay = 200;
        emit(mapTravelRequested ? 'WAITING_FOR_MAP' : 'RETURNING_TO_MAP');
        if (mapTravelRequested === point.mapKey && now() - mapTravelStartedAt < 60000) return;
        if (mapTravelRequested === point.mapKey) { travelAttempts += 1; if (travelAttempts > 3) { enabled = false; emit('ERROR', 'farm-map-travel-timeout'); await request({ requestId: randomUUID(), action: 'farmStop' }).catch(() => {}); await setTraveling(false, token); return; } }
        const result = await call('farmTravelStep', { anchor: { mapKey: point.mapKey, mapName: point.mapName, x: point.x, y: point.y, tolerance: config.arrivalTolerance ?? 3 } }, token);
        if (!result.success) throw new Error(result.reason || 'farm-map-travel-unavailable');
        if (result.reason === 'waiting-for-map-readback') {
          emit('WAITING_FOR_MAP', result.reason);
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
        if (now() - missingLocationSince >= 5000) { enabled = false; emit('ERROR', 'coordinates-unavailable'); await request({ requestId: randomUUID(), action: 'farmStop' }).catch(() => {}); await setTraveling(false, token); }
        else emit('WAITING_FOR_LOCATION', 'coordinates-unavailable');
        return;
      }
      missingLocationSince = 0;
      if (lastProgress && (lastProgress.mapKey !== current.mapKey || Math.abs(lastProgress.x - Number(current.x)) > 0.05 || Math.abs(lastProgress.y - Number(current.y)) > 0.05)) travelAttempts = 0;
      if (!lastProgress || lastProgress.mapKey !== current.mapKey || Math.abs(lastProgress.x - Number(current.x)) > 0.05 || Math.abs(lastProgress.y - Number(current.y)) > 0.05) lastProgress = { mapKey: current.mapKey, x: Number(current.x), y: Number(current.y), at: now() };
      else if (now() - lastProgress.at >= 2500) {
        travelAttempts += 1;
        if (travelAttempts > 3) { enabled = false; emit('ERROR', 'farm-movement-stalled'); await request({ requestId: randomUUID(), action: 'farmStop' }).catch(() => {}); await setTraveling(false, token); return; }
        lastProgress = { ...lastProgress, at: now() };
        emit('RETRYING', `movement-no-progress (${travelAttempts}/3)`);
      }
      emit('RETURNING_TO_POINT');
      nextPollDelay = 350;
      const step = await call('farmTravelStep', { anchor: { mapKey: point.mapKey, mapName: point.mapName, x: point.x, y: point.y, tolerance: config.arrivalTolerance ?? 3 } }, token);
      if (!step.success) throw new Error(step.reason || 'farm-movement-unavailable');
      if (step.command === 'minimap-click') exactFarmCellArrival = true;
      retries = 0;
      if (step.arrived) emit('VERIFYING_ARRIVAL');
      else emit('MOVING_TO_POINT', step.reason || '');
    } catch (failure) {
      if (!active(token) || failure.message === 'cancelled') return;
      retries += 1;
      if (retries <= 3) emit('RETRYING', `${failure.message || 'farm-recovery-failed'} (${retries}/3)`);
      else { enabled = false; emit('ERROR', failure.message || 'farm-recovery-failed'); await request({ requestId: randomUUID(), action: 'farmStop' }).catch(() => {}); await setTraveling(false, token); }
    } finally { running = false; }
  };
  const schedule = (token) => { if (active(token)) timer = setTimer(async () => { await tick(token); schedule(token); }, nextPollDelay); };
  const start = (farmPoint, farmConfig = {}) => {
    if (!farmPoint) return { success: false, reason: 'farm-point-not-saved' };
    if (stopping) return { success: false, reason: 'auto-farm-stopping' };
    if (enabled) return { success: true, reason: 'already-running' };
    generation += 1; enabled = true; point = { ...farmPoint }; config = { ...farmConfig }; deadHandled = false; retries = 0; mapTravelRequested = ''; mapTravelStartedAt = 0; travelAttempts = 0; lastProgress = null; missingLocationSince = 0; nextPollDelay = 1000; exactFarmCellArrival = false; readyMapKey = '';
    const token = generation; emit('STARTING'); void tick(token).finally(() => schedule(token));
    return { success: true, reason: 'auto-farm-started' };
  };
  const stop = async () => {
    if (!enabled && !stopping) return { success: true, reason: 'auto-farm-already-stopped' };
    generation += 1; enabled = false; stopping = true; exactFarmCellArrival = false; if (timer !== null) clearTimer(timer); timer = null;
    emit('STOPPING');
    let result;
    try { result = await request({ requestId: randomUUID(), action: 'farmStop' }); }
    catch (failure) { result = { success: false, reason: failure.message || 'farm-stop-cleanup-failed' }; }
    await setTraveling(false);
    stopping = false; running = false; emit('OFF', result.success ? '' : result.reason || 'farm-stop-cleanup-failed');
    return { success: result.success === true, reason: result.success ? 'auto-farm-stopped' : result.reason || 'farm-stop-cleanup-failed' };
  };
  const update = async (farmPoint, farmConfig = config) => {
    if (!enabled) return { success: true, reason: 'auto-farm-not-running' };
    if (!farmPoint) return { success: false, reason: 'farm-point-not-saved' };
    const token = generation;
    if (timer !== null) clearTimer(timer);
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
