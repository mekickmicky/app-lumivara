const { randomUUID } = require('node:crypto');
const { createBuffCharacterRotationController } = require('./buff-character-rotation.cjs');

const DEFAULT_BUFF_CONFIG = Object.freeze({
  seconds: 50, farmAnchorEnabled: true, farmAnchorTolerance: 3, channelFixedEnabled: false,
  characterRotationEnabled: false, characterIndex: 0, sitAfterLogin: false,
  partyLeaderChannelFollowEnabled: false, returnToOriginalClass: true,
  assistMarkerEnabled: false, firstPartyMemberMapCheckEnabled: false, screenSaverEnabled: false,
});

function normalizeBuffConfig(raw = {}) {
  const seconds = Number(raw.seconds);
  const tolerance = Number(raw.farmAnchorTolerance);
  const characterIndex = Number(raw.characterIndex);
  return {
    ...DEFAULT_BUFF_CONFIG,
    ...raw,
    seconds: Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600 ? seconds : 50,
    farmAnchorTolerance: Number.isInteger(tolerance) && tolerance >= 0 && tolerance <= 20 ? tolerance : 3,
    characterIndex: Number.isInteger(characterIndex) && characterIndex >= 0 && characterIndex <= 2 ? characterIndex : 0,
  };
}

function createBuffController({ request, report = () => {}, log = () => {}, onFarmPointChange = async () => {}, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, rotationWaitFor }) {
  let generation = 0;
  let enabled = false;
  let config = normalizeBuffConfig();
  let phase = 'OFF';
  let phaseReason = '';
  let nextRunAt = null;
  let timer = null;
  let running = false;
  const active = (token) => enabled && token === generation;
  const emit = (nextPhase, reason = '') => {
    if (nextPhase !== phase && !reason) phaseReason = '';
    if (reason) phaseReason = reason;
    phase = nextPhase;
    report({ status: enabled ? 'ON' : 'OFF', phase, nextRunAt, reason: phaseReason });
  };
  const call = async (action, fields = {}, token = generation) => {
    if (!active(token)) return { success: false, reason: 'cancelled' };
    const result = await request({ requestId: randomUUID(), action, ...fields, isCurrent: () => active(token) });
    return active(token) ? result : { success: false, reason: 'cancelled' };
  };
  const waitFor = async (token, predicate, timeout = 15000, interval = 100) => {
    const until = now() + timeout;
    while (active(token) && now() < until) {
      const value = await predicate();
      if (value) return value;
      await sleep(interval);
    }
    return false;
  };
  const getState = async (token = generation) => {
    const result = await call('buffState', {}, token);
    if (!result.success) throw new Error(result.reason || 'game-state-unavailable');
    return result.state;
  };
  const click = async (name, index = 0, token = generation) => {
    const result = await call('buffClick', { name, index }, token);
    if (!result.success) throw new Error(`${name}:${result.reason || 'control-unavailable'}`);
  };
  const switchSlot = async (token, slot) => {
    if (!active(token)) return false;
    const before = await getState(token);
    await click('class-slot', slot, token);
    const switched = await waitFor(token, async () => {
      const state = await getState(token);
      return state.className !== before.className || state.classQuickSlots?.[slot]?.current;
    }, 15000, 50);
    if (!switched) throw new Error(`class-slot-F${[6, 7, 8, 9][slot]}-readback-failed`);
    await sleep(500);
    if (!active(token)) return false;
    if (!await waitFor(token, async () => (await getState(token)).buffDisabled === false, 15000, 50)) throw new Error('buff-button-not-ready-after-class-change');
  };
  const restoreClass = async (token, originalClass, slot = 0) => {
    while (active(token)) {
      const state = await getState(token);
      if (state.className === originalClass) return true;
      await click('class-slot', slot, token);
      await sleep(500);
      if (!active(token)) return false;
      if (await waitFor(token, async () => (await getState(token)).className === originalClass, 15000, 100)) return true;
      if (active(token)) log({ phase: 'RESTORE_CLASS', message: `class-readback-retry:${originalClass}` });
    }
    return false;
  };
  const sendPacket = async (payload, token = generation) => {
    const result = await call('buffPacket', { payload }, token);
    if (!result.success) throw new Error(result.reason || 'packet-send-failed');
  };
  const sendPacketWithRetry = async (payload, token, attempts = 3) => {
    let sent = false;
    for (let attempt = 0; attempt < attempts && active(token); attempt += 1) {
      const result = await call('buffPacket', { payload }, token);
      if (result.success) { sent = true; break; }
      await sleep(250);
    }
    if (!active(token)) return false;
    if (!sent) throw new Error('verified-packet-rejected-after-retries');
    return true;
  };
  const controls = async (desired, token = generation) => {
    let state = await getState(token);
    for (const key of ['auto', 'lock']) {
      if (desired[key] === null || state[key] === String(desired[key])) continue;
      const result = await call('buffToggleControl', { name: key === 'auto' ? 'auto-play' : 'auto-lock' }, token);
      if (!result.success) throw new Error(`control-${key}-unavailable`);
      if (!await waitFor(token, async () => (await getState(token))[key] === String(desired[key]), 3000, 50)) throw new Error(`control-${key}-readback-failed`);
      state = await getState(token);
    }
    return true;
  };
  let rotationController = null;
  let rotationToken = null;
  const rotation = () => {
    if (rotationController) return rotationController;
    rotationController = createBuffCharacterRotationController({
      sleep,
      ...(rotationWaitFor ? { waitFor: rotationWaitFor } : {}),
      readCurrentClass: async () => (await getState(rotationToken)).className,
      readSkillCooldown: async () => (await getState(rotationToken)).cooldown,
      sendSkillPacket: async (payload) => { try { await sendPacket(payload, rotationToken); return true; } catch { return false; } },
      sendClassPacket: async (payload) => { try { await sendPacket(payload, rotationToken); return true; } catch { return false; } },
      openCharacterSelector: async () => {
        const result = await call('buffClick', { name: 'character-selector', index: config.characterIndex }, rotationToken);
        if (!result.success) throw new Error(result.reason || 'character-selector-open-failed');
        return true;
      },
      hasCharacterSlots: async (index) => (await getState(rotationToken)).characterSlots > index,
      doubleClickCharacterSlot: async (index) => {
        const result = await call('buffDoubleClickCharacter', { index }, rotationToken);
        if (!result.success) throw new Error(result.reason || 'character-slot-click-failed');
        return true;
      },
      isGameReady: async () => (await getState(rotationToken)).gameReady === true,
      setAutomationControlsState: (desired) => controls(desired, rotationToken),
      readAutomationControlsState: async () => { const value = await getState(rotationToken); return { auto: value.auto === 'true', lock: value.lock === 'true' }; },
      waitForBuffArea: async () => verifyFarmPoint(await getState(rotationToken), rotationToken),
      ensureBuffChannel: async () => {
        if (config.partyLeaderChannelFollowEnabled && !config.channelFixedEnabled) return followPartyLeaderChannel(rotationToken);
        if (!config.channelFixedEnabled) return true;
        const value = await getState(rotationToken); const point = await fixedChannelPoint(value, rotationToken);
        if (!point || !Number.isInteger(Number(point.channel))) return false;
        if (value.location.channel === Number(point.channel) && value.location.channelType === (point.channelType || 'normal')) return true;
        return (await call('buffSelectChannel', { channel: Number(point.channel), channelType: point.channelType || 'normal' }, rotationToken)).success;
      },
      checkSpForRotation: async (required) => { const value = await getState(rotationToken); return Number.isFinite(value.spCurrent) && value.spCurrent >= required; },
      recoverSpForRotation: async (required) => recoverSp(required, rotationToken),
      standAfterSpRecovery: async () => standAfterSpRecovery(rotationToken),
      logAction: (action, result, attempts = 0) => log({ phase, message: `${action}: ${result}${attempts ? ` (${attempts})` : ''}` }),
      logError: (error) => log({ phase: error.phase, level: 'error', message: error.message }),
      persist: async (state) => { nextRunAt = state.nextActionAt; emit(state.phase, state.error || ''); },
      report: (state) => report({ status: enabled ? 'ON' : 'OFF', phase: state.phase, nextRunAt: state.nextActionAt, reason: state.error || '' }),
    });
    return rotationController;
  };
  const followPartyLeaderChannel = async (token = generation) => {
    const result = await call('buffFollowFirstPartyChannel', {}, token);
    return result.success;
  };
  const recoverSp = async (required, token = generation) => {
    const controlsResult = await controls({ auto: false, lock: false }, token);
    if (!controlsResult) return false;
    if (!(await call('buffPacket', { payload: { type: 'sit', sit: true } }, token)).success) return false;
    const sitting = await waitFor(token, async () => (await getState(token)).sitting, 5000, 500);
    if (!sitting) return false;
    return Boolean(await waitFor(token, async () => {
      const value = await getState(token); return Number.isFinite(value.spCurrent) && value.spCurrent >= required;
    }, 30000, 500));
  };
  const standAfterSpRecovery = async (token = generation) => {
    const state = await getState(token); if (!state.sitting) return true;
    if (!(await call('buffPacket', { payload: { type: 'sit', sit: false } }, token)).success) return false;
    return Boolean(await waitFor(token, async () => !(await getState(token)).sitting, 5000, 500));
  };
  const verifyFarmPoint = async (state, token = generation) => {
    if (!config.farmAnchorEnabled) return true;
    const anchor = config.farmPoint;
    if (!anchor) throw new Error('farm-point-not-saved');
    const atPoint = (current) => {
      if (!current || current.error) return false;
      const currentMap = [current.mapKey, current.mapTip, current.mapName].map((value) => String(value || '').trim().toLocaleLowerCase());
      const targetMap = [anchor.mapKey, anchor.mapName].map((value) => String(value || '').trim().toLocaleLowerCase());
      const mapMatches = targetMap.some((target) => {
        return Boolean(target && currentMap.some((value) => value && (value === target || value.includes(target) || target.includes(value))));
      });
      return mapMatches && Math.abs(current.x - Number(anchor.x)) <= config.farmAnchorTolerance
        && Math.abs(current.y - Number(anchor.y)) <= config.farmAnchorTolerance;
    };
    if (atPoint(state.location)) return true;
    await controls({ auto: false, lock: false }, token);
    const deadline = now() + 120000;
    const target = { ...anchor, tolerance: config.farmAnchorTolerance };
    let arrived = false;
    try {
      while (active(token) && now() < deadline) {
        emit('TRAVELING_TO_FARM_AREA');
        const step = await call('buffTravelStep', { anchor: target }, token);
        if (!step.success) throw new Error(step.reason || 'farm-area-travel-failed');
        const current = await getState(token);
        if (step.arrived === true || atPoint(current.location)) {
          arrived = atPoint(current.location);
          if (arrived) return true;
          throw new Error('farm-anchor-readback-failed');
        }
        if (step.stuckRestarted) log({ phase: 'TRAVELING_TO_FARM_AREA', message: 'movement-stuck-restarted' });
        await sleep(100);
      }
      if (!active(token)) return false;
      throw new Error('farm-area-travel-timeout');
    } finally {
      if (!arrived && active(token)) await call('buffReleaseWalkKeys', {}, token);
    }
  };
  const fixedChannelPoint = async (state, token = generation) => {
    let point = config.farmPoint;
    const party = state.firstPartyLocation;
    if (!point || !party || !Number.isSafeInteger(Number(party.channel)) || Number(party.channel) < 1 || !party.mapName) return point;
    const norm = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
    const partyMap = norm(party.mapName);
    const targetMap = [point.mapKey, point.mapName].map(norm);
    if (!targetMap.some((target) => target && (partyMap === target || partyMap.includes(target) || target.includes(partyMap)))) return point;
    if (Number(point.channel) === Number(party.channel) && (point.channelType || 'normal') === (party.channelType || 'normal')) return point;
    point = { ...point, channel: Number(party.channel), channelType: party.channelType || 'normal' };
    config.farmPoint = point;
    await onFarmPointChange(point, token);
    return point;
  };
  const waitCooldownClear = async (token) => waitFor(token, async () => {
    const state = await getState(token);
    const text = String(state.cooldown || '').replace(/\s+/g, '').toLowerCase();
    const activeCooldown = Boolean(text) && !/^(?:0+(?:\.0+)?s?|00:00)$/.test(text);
    return !activeCooldown && state.buffDisabled !== true;
  }, 30000, 100);
  const castBuff = async (token) => {
    if (!active(token)) return false;
    if (!await waitCooldownClear(token)) throw new Error('buff-cooldown-did-not-clear');
    let lastClick = 0;
    const deadline = now() + 15000;
    while (active(token) && now() < deadline) {
      const state = await getState(token);
      if (!active(token)) return false;
      const text = String(state.cooldown || '').replace(/\s+/g, '').toLowerCase();
      if (text && !/^(?:0+(?:\.0+)?s?|00:00)$/.test(text)) return true;
      if (state.buffDisabled !== true && now() - lastClick >= 350) {
        await click('buff', 0, token); lastClick = now();
      }
      await sleep(350);
    }
    if (!active(token)) return false;
    throw new Error('buff-cooldown-not-observed');
  };
  const setControls = async (token) => {
    let state = await getState(token);
    const desired = { auto: 'true', lock: config.characterRotationEnabled ? 'false' : 'true' };
    for (const [id, value] of [['auto-play', desired.auto], ['auto-lock', desired.lock]]) {
      if (state[id === 'auto-play' ? 'auto' : 'lock'] !== value) {
        const result = await call('buffToggleControl', { name: id }, token);
        if (!result.success) throw new Error(`control-${id}-unavailable`);
        if (!await waitFor(token, async () => (await getState(token))[id === 'auto-play' ? 'auto' : 'lock'] === value, 10000, 100)) throw new Error(`control-${id}-readback-failed`);
        state = await getState(token);
      }
    }
  };
  async function runCycle(token) {
    if (!active(token)) return;
    if (running) return schedule(token, 1000);
    running = true;
    const cycleStartedAt = now();
    let originalClass = '';
    try {
      emit('CHECK_AREA');
      let state = await getState(token);
      if (config.screenSaverEnabled && state.screenSaver) {
        emit('UNLOCK_SCREEN_SAVER');
        const unlocked = await call('buffUnlockScreenSaver', {}, token);
        if (!unlocked.success || !await waitFor(token, async () => !(await getState(token)).screenSaver, 15000, 100)) throw new Error(unlocked.reason || 'screen-saver-unlock-failed');
        state = await getState(token);
      }
      if (config.screenSaverEnabled && !state.buffButton) {
        if (!await waitFor(token, async () => (await getState(token)).buffButton, 30000, 100)) throw new Error('buff-button-unavailable-after-screen-saver');
        state = await getState(token);
      }
      await verifyFarmPoint(state, token);
      if (config.channelFixedEnabled) {
        const point = await fixedChannelPoint(state, token);
        if (!point || !Number.isSafeInteger(Number(point.channel)) || Number(point.channel) < 1) throw new Error('farm-channel-unavailable');
        emit('CHECK_CHANNEL');
        if (state.location.channel !== Number(point.channel) || state.location.channelType !== (point.channelType || 'normal')) {
          const result = await call('buffSelectChannel', { channel: Number(point.channel), channelType: point.channelType || 'normal' }, token);
          if (!result.success) throw new Error(result.reason || 'farm-channel-unavailable');
          state = await getState(token);
          if (state.location.channel !== Number(point.channel) || state.location.channelType !== (point.channelType || 'normal')) throw new Error('farm-channel-readback-failed');
        }
      }
      if (config.firstPartyMemberMapCheckEnabled && !state.firstPartyInMap) throw new Error('first-party-member-not-in-map');
      await setControls(token);
      state = await getState(token);
      originalClass = state.className;
      if (!originalClass) throw new Error('current-class-unavailable');
      emit('FIRST_CLASS'); await switchSlot(token, 1); await castBuff(token);
      state = await getState(token);
      if (/cleric|priest|พระ/i.test(state.className)) { await sendPacketWithRetry({ type: 'skill', skill: 'holyguard' }, token, 3); await sleep(250); }
      if (!/cleric|priest|พระ/i.test(originalClass)) await sleep(3200);
      emit('SECOND_CLASS'); await switchSlot(token, 2);
      if (!config.screenSaverEnabled) { nextRunAt = now() + config.seconds * 1000; schedule(token, config.seconds * 1000); }
      await castBuff(token);
      await sleep(3200);
      if (config.assistMarkerEnabled) {
        emit('ASSIST_MARKER'); await switchSlot(token, 3); await castBuff(token); await sleep(3200);
      }
      if (config.returnToOriginalClass && !config.assistMarkerEnabled) {
        emit('RESTORE_CLASS');
        if (!await restoreClass(token, originalClass, 0)) return;
      } else if (!config.assistMarkerEnabled) {
        await click('class-slot', 1, token);
        if (!await waitFor(token, async () => (await getState(token)).classQuickSlots?.[1]?.current === true, 10000, 100)) throw new Error('F7-return-readback-failed');
      }
      emit('CLEANUP'); await click('equipment-close', 0, token);
      if (config.screenSaverEnabled) {
        emit('SCREEN_SAVER'); await click('screen-saver', 0, token);
        if (!await waitFor(token, async () => (await getState(token)).screenSaver, 15000, 100)) throw new Error('screen-saver-not-enabled');
        const delay = Math.max(0, cycleStartedAt + config.seconds * 1000 - now());
        schedule(token, delay);
      }
      emit('WAITING');
    } catch (error) {
      if (!active(token)) return;
      log({ phase, level: 'error', message: error.message });
      if (originalClass) {
        try {
          await restoreClass(token, originalClass, 0);
        } catch (restoreError) {
          if (active(token)) log({ phase: 'RESTORE_CLASS', level: 'error', message: restoreError.message });
        }
      }
      emit('ERROR', error.message);
      schedule(token, 2000);
    } finally { running = false; }
  }
  function schedule(token, delay) {
    if (!active(token)) return;
    if (timer) clearTimeout(timer);
    nextRunAt = now() + delay;
    timer = setTimer(() => { timer = null; void runCycle(token); }, delay);
    emit(phase);
  }
  return {
    start(nextConfig = {}) {
      generation += 1; enabled = true; config = normalizeBuffConfig(nextConfig); config.farmPoint = nextConfig.farmPoint || null;
      if (config.farmAnchorEnabled && !config.farmPoint) {
        enabled = false;
        emit('ERROR', 'farm-point-not-saved');
        return { success: false, reason: 'farm-point-not-saved' };
      }
      if (config.characterRotationEnabled && !config.screenSaverEnabled) {
        const token = generation;
        rotationToken = token;
        emit('ROTATION_STARTING');
        void rotation().start({ enabled: true, characterIndex: config.characterIndex, sitAfterLogin: config.sitAfterLogin })
          .catch((error) => { if (active(token)) { log({ phase: 'ROTATION', level: 'error', message: error.message }); emit('ERROR', error.message); } });
        return { success: true };
      }
      if (config.screenSaverEnabled) {
        const token = generation; emit('SCHEDULE_SCREEN_SAVER');
        const delay = Math.max(0, config.seconds * 1000 - 10000);
        schedule(token, delay);
        return { success: true };
      }
      const token = generation; emit('STARTING'); void runCycle(token); return { success: true };
    },
    stop() {
      generation += 1; enabled = false;
      if (rotationController) void rotationController.stop();
      void request({ requestId: randomUUID(), action: 'buffStop' }).catch(() => {});
      if (timer) clearTimer(timer); timer = null; nextRunAt = null; emit('OFF');
    },
    snapshot() { return { enabled, phase, nextRunAt, error: phaseReason, generation, config: { ...config } }; },
  };
}

module.exports = { DEFAULT_BUFF_CONFIG, normalizeBuffConfig, createBuffController };
