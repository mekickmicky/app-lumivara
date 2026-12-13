const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeBuffConfig, createBuffController } = require('../desktop/buff-controller.cjs');
const { createBuffCharacterRotationController } = require('../desktop/buff-character-rotation.cjs');

test('normalizes per-account Buff configuration bounds and defaults', () => {
  assert.deepEqual(normalizeBuffConfig({ seconds: 0, farmAnchorTolerance: 101, characterIndex: 8 }), {
    seconds: 50, farmAnchorEnabled: true, farmAnchorTolerance: 3, channelFixedEnabled: false,
    characterRotationEnabled: false, characterIndex: 0, sitAfterLogin: false,
    partyLeaderChannelFollowEnabled: false, returnToOriginalClass: true,
    assistMarkerEnabled: false, firstPartyMemberMapCheckEnabled: false, screenSaverEnabled: false,
  });
});

test('accepts rotation through the source-derived rotation controller and screen saver schedule', () => {
  const controller = createBuffController({
    request: async () => ({ success: true, state: { characterSlots: 0, gameReady: false } }),
    sleep: async () => {}, setTimer: () => 1, clearTimer: () => {},
    rotationWaitFor: async () => false,
  });
  const result = controller.start({ characterRotationEnabled: true, farmAnchorEnabled: false });
  assert.equal(result.success, true);
  assert.equal(controller.snapshot().enabled, true);
  controller.stop();
  const screenSaver = controller.start({ screenSaverEnabled: true, farmAnchorEnabled: false, seconds: 50 });
  assert.equal(screenSaver.success, true);
  assert.equal(controller.snapshot().enabled, true);
  controller.stop();
});

test('missing Farm Point is rejected before bridge work with an actionable preflight error', () => {
  let requests = 0;
  const controller = createBuffController({
    request: async () => { requests += 1; return { success: true }; },
  });
  assert.deepEqual(controller.start({ farmAnchorEnabled: true }), { success: false, reason: 'farm-point-not-saved' });
  assert.equal(requests, 0);
  assert.equal(controller.snapshot().enabled, false);
  assert.equal(controller.snapshot().phase, 'ERROR');
  assert.equal(controller.snapshot().error, 'farm-point-not-saved');
});

test('travel precondition failure is specific and scheduled retry is cancelled by Stop', async () => {
  let scheduled;
  let cleared = false;
  const reports = [];
  const logs = [];
  const controller = createBuffController({
    request: async (request) => request.action === 'buffState'
      ? { success: true, state: { auto: 'false', lock: 'false', location: { error: 'map-unavailable' } } }
      : request.action === 'buffTravelStep'
        ? { success: false, reason: 'target-map-unavailable' }
        : { success: true },
    report: (value) => reports.push(value),
    log: (value) => logs.push(value),
    sleep: async () => {},
    setTimer: (fn) => { scheduled = fn; return 23; },
    clearTimer: (timer) => { assert.equal(timer, 23); cleared = true; },
  });
  assert.deepEqual(controller.start({ farmAnchorEnabled: true, farmPoint: { mapName: 'Field', mapKey: 'field', x: 1, y: 1 } }), { success: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(logs.at(-1).message, 'target-map-unavailable');
  assert.equal(controller.snapshot().phase, 'ERROR');
  controller.stop();
  assert.equal(cleared, true);
  assert.equal(reports.at(-1).status, 'OFF');
  scheduled();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'OFF');
});

test('normal Buff sequence confirms class and cooldown, and Stop prevents actions after an in-flight read', async () => {
  let clock = 0; let timerCallback; let className = 'Ranger'; let cooldown = '';
  const actions = []; const state = { auto: 'false', lock: 'false', location: { mapName: 'Field', mapKey: 'field', x: 1, y: 1 }, buffDisabled: false, firstPartyInMap: true };
  const controller = createBuffController({
    now: () => clock, sleep: async (ms) => { clock += ms; }, setTimer: (fn) => { timerCallback = fn; return 7; }, clearTimer: () => {},
    request: async (request) => {
      actions.push(request.action + (request.name ? `:${request.name}` : request.payload?.skill ? `:${request.payload.skill}` : ''));
      if (request.action === 'buffState') return { success: true, state: { ...state, className, cooldown } };
      if (request.action === 'buffToggleControl') { state[request.name === 'auto-play' ? 'auto' : 'lock'] = state[request.name === 'auto-play' ? 'auto' : 'lock'] === 'true' ? 'false' : 'true'; return { success: true }; }
      if (request.action === 'buffClick' && request.name === 'class-slot') { className = ['Ranger', 'Priest', 'Merchant', 'Priest'][request.index]; cooldown = ''; return { success: true }; }
      if (request.action === 'buffClick' && request.name === 'buff') { cooldown = '30s'; return { success: true }; }
      return { success: true };
    },
  });
  controller.start({ farmAnchorEnabled: false, seconds: 50 });
  for (let i = 0; i < 100 && controller.snapshot().phase !== 'WAITING'; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'WAITING');
  assert.deepEqual(actions.filter((item) => item.startsWith('buffClick:class-slot')), ['buffClick:class-slot', 'buffClick:class-slot', 'buffClick:class-slot']);
  assert.equal(actions.filter((item) => item === 'buffClick:buff').length, 2);
  assert.ok(actions.includes('buffPacket:holyguard'));
  controller.stop();
  assert.equal(typeof timerCallback, 'function');

  let release; let pending = true; const mutationActions = [];
  const cancelled = createBuffController({
    request: async (request) => {
      if (request.action === 'buffReleaseWalkKeys') return { success: true };
      mutationActions.push(request.action);
      if (pending && request.action === 'buffState') return new Promise((resolve) => { release = () => { pending = false; resolve({ success: true, state: { location: { mapName: 'Field' } } }); }; });
      return { success: true, state: { location: { mapName: 'Field' } } };
    },
  });
  cancelled.start({ farmAnchorEnabled: false });
  await new Promise((resolve) => setImmediate(resolve));
  cancelled.stop(); release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(mutationActions, ['buffState', 'buffStop']);
});

test('rotation controller awaits async class, cooldown, and Auto/Lock readbacks', async () => {
  let clock = 0; let className = 'Priest'; let cooldown = ''; let auto = false; let lock = false; let slots = false; let recovered = 0; let stood = 0; let selectorOpenedAt = null;
  const packets = []; const phases = []; const persisted = []; let controller;
  const run = createBuffCharacterRotationController({
    now: () => clock, sleep: async (ms) => { clock += ms; },
    readCurrentClass: async () => className,
    readSkillCooldown: async () => cooldown,
    sendSkillPacket: async ({ skill }) => { packets.push(skill); cooldown = skill === 'holyguard' ? cooldown : '20s'; return true; },
    sendClassPacket: async ({ classId }) => { packets.push(classId); className = classId === 'merchant' ? 'Merchant' : 'Priest'; cooldown = ''; return true; },
    openCharacterSelector: async () => { packets.push('selector'); selectorOpenedAt = clock; slots = true; return true; },
    hasCharacterSlots: async () => slots,
    doubleClickCharacterSlot: async () => { packets.push('login-slot'); slots = false; controller.stop(); return true; },
    isGameReady: async () => !slots,
    setAutomationControlsState: async (next) => { auto = next.auto; lock = next.lock; },
    readAutomationControlsState: async () => ({ auto, lock }),
    recoverSpForRotation: async (required, forceSit) => { assert.equal(required, 143); assert.equal(forceSit, true); recovered += 1; return true; },
    standAfterSpRecovery: async () => { stood += 1; return true; },
    persist: async (state) => { phases.push(state.phase); persisted.push(state); },
  });
  controller = run;
  await run.start({ enabled: true, characterIndex: 0, sitAfterLogin: true, resumePostLogin: true, resumeImmunityDeadline: 1000, resumeCycleDeadlineAt: 1000 });
  assert.ok(packets.includes('blessing'));
  assert.ok(packets.includes('merchant'));
  assert.ok(packets.includes('overthrust'));
  assert.ok(packets.includes('selector'));
  assert.ok(packets.includes('login-slot'));
  assert.ok(phases.includes('WAIT_TARGET_CLASS'));
  assert.ok(phases.includes('CAST_SECOND_BUFF'));
  const selectorGate = persisted.find((state) => state.phase === 'WAIT_SELECTOR_COOLDOWN');
  assert.equal(selectorGate.nextActionAt, selectorOpenedAt + 25_000);
  assert.ok(recovered > 0);
  assert.ok(stood > 0);
  assert.equal(lock, false);
});

test('rotation preserves actionable selected-slot failures and retries within the extension cadence', async () => {
  let controller; let recoveryDelay = 0; const persisted = []; const errors = [];
  controller = createBuffCharacterRotationController({
    now: () => 1_000,
    sleep: async (ms) => { recoveryDelay += ms; if (ms === 2_000) await controller.stop(); },
    readCurrentClass: async () => 'Priest', readSkillCooldown: async () => '',
    sendSkillPacket: async () => true, sendClassPacket: async () => true,
    openCharacterSelector: async () => true, hasCharacterSlots: async () => true,
    doubleClickCharacterSlot: async () => { throw new Error('character-slot-1-unavailable'); },
    isGameReady: async () => false, setAutomationControlsState: async () => {},
    persist: async (state) => persisted.push(state),
    logError: async (error) => errors.push(error),
  });
  await controller.start({ enabled: true, characterIndex: 0, resumePhase: 'LOGIN_SLOT', resumeNextActionAt: 1_000 });
  assert.equal(errors[0].message, 'character-slot-1-unavailable');
  assert.equal(persisted.some((state) => state.phase === 'LOGIN_SLOT' && state.error === 'character-slot-1-unavailable'), true);
  assert.equal(recoveryDelay, 2_000);
});

test('selector reload recovery gets a full 25-second gate after slots return despite an old cycle deadline', async () => {
  let clock = 0; let slots = false; let openedAt = null; let clickedAt = null; let controller; const persisted = [];
  controller = createBuffCharacterRotationController({
    now: () => clock, sleep: async (ms) => { clock += ms; },
    readCurrentClass: async () => 'Priest', readSkillCooldown: async () => '',
    sendSkillPacket: async () => true, sendClassPacket: async () => true,
    openCharacterSelector: async () => { openedAt = clock; slots = true; return true; },
    hasCharacterSlots: async () => slots,
    doubleClickCharacterSlot: async () => { clickedAt = clock; await controller.stop(); return true; },
    isGameReady: async () => !slots, setAutomationControlsState: async () => {},
    persist: async (state) => persisted.push(state),
  });
  await controller.start({ enabled: true, characterIndex: 0, resumePhase: 'OPEN_SELECTOR', resumeCycleDeadlineAt: 1_000 });
  const gate = persisted.find((state) => state.phase === 'WAIT_SELECTOR_COOLDOWN');
  assert.equal(gate.nextActionAt, openedAt + 25_000);
  assert.equal(clickedAt, openedAt + 25_000);
});

test('selector reload preserves an existing WAIT_SELECTOR_COOLDOWN deadline instead of restarting it', async () => {
  let clock = 0; let clickedAt = null; let controller;
  controller = createBuffCharacterRotationController({
    now: () => clock, sleep: async (ms) => { clock += ms; },
    readCurrentClass: async () => 'Priest', readSkillCooldown: async () => '',
    sendSkillPacket: async () => true, sendClassPacket: async () => true,
    openCharacterSelector: async () => { assert.fail('persisted selector should not be reopened'); },
    hasCharacterSlots: async () => true,
    doubleClickCharacterSlot: async () => { clickedAt = clock; await controller.stop(); return true; },
    isGameReady: async () => false, setAutomationControlsState: async () => {},
  });
  await controller.start({ enabled: true, characterIndex: 0, resumePhase: 'WAIT_SELECTOR_COOLDOWN', resumeNextActionAt: 4_000, resumeCycleDeadlineAt: 1_000 });
  assert.equal(clickedAt, 4_000);
});

test('fixed-channel mode adopts and persists the first same-map party channel', async () => {
  let scheduled; let changedPoint;
  const controller = createBuffController({
    request: async (request) => {
      if (request.action === 'buffState') return { success: true, state: {
        location: { mapName: 'Verdant Forest', mapKey: 'field', x: 10, y: 10, channel: 3, channelType: 'normal' },
        firstPartyLocation: { mapName: 'Verdant Forest', channel: 9, channelType: 'pk' },
      } };
      if (request.action === 'buffSelectChannel') return { success: false, reason: 'test-channel-gate' };
      return { success: true };
    },
    onFarmPointChange: async (point) => { changedPoint = point; },
    setTimer: (fn) => { scheduled = fn; return 4; }, clearTimer: () => {}, sleep: async () => {},
  });
  controller.start({ channelFixedEnabled: true, farmAnchorEnabled: false,
    farmPoint: { mapKey: 'field', mapName: 'Verdant Forest', x: 10, y: 10, channel: 3, channelType: 'normal' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(changedPoint.channel, 9);
  assert.equal(changedPoint.channelType, 'pk');
  assert.equal(controller.snapshot().config.farmPoint.channel, 9);
  controller.stop();
  assert.equal(typeof scheduled, 'function');
});

test('screen saver mode unlocks, runs one Buff cycle, and re-enables saver at its interval', async () => {
  let clock = 1000; let nextTimer; let nextDelay; let className = 'Ranger'; let cooldown = '';
  const state = { auto: 'false', lock: 'false', screenSaver: true, buffButton: true, location: { mapName: 'Field', x: 1, y: 1 }, buffDisabled: false };
  const actions = []; const logs = [];
  const controller = createBuffController({
    now: () => clock, sleep: async (ms) => { clock += ms; },
    setTimer: (fn, delay) => { nextTimer = fn; nextDelay = delay; return { id: clock }; },
    clearTimer: () => {},
    log: (row) => logs.push(row),
    request: async (request) => {
      actions.push(request.action + (request.name ? `:${request.name}` : ''));
      if (request.action === 'buffState') return { success: true, state: { ...state, className, cooldown } };
      if (request.action === 'buffUnlockScreenSaver') { state.screenSaver = false; return { success: true }; }
      if (request.action === 'buffToggleControl') { const key = request.name === 'auto-play' ? 'auto' : 'lock'; state[key] = state[key] === 'true' ? 'false' : 'true'; return { success: true }; }
      if (request.action === 'buffClick' && request.name === 'class-slot') { className = ['Ranger', 'Priest', 'Merchant'][request.index] || className; cooldown = ''; return { success: true }; }
      if (request.action === 'buffClick' && request.name === 'buff') { cooldown = '30s'; return { success: true }; }
      if (request.action === 'buffClick' && request.name === 'screen-saver') { state.screenSaver = true; return { success: true }; }
      return { success: true };
    },
  });
  controller.start({ screenSaverEnabled: true, farmAnchorEnabled: false, seconds: 50 });
  assert.equal(nextDelay, 40000);
  nextTimer();
  for (let i = 0; i < 100 && controller.snapshot().phase !== 'WAITING'; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'WAITING', JSON.stringify(logs));
  assert.ok(actions.includes('buffUnlockScreenSaver'));
  assert.ok(actions.includes('buffClick:screen-saver'));
  assert.equal(state.screenSaver, true);
  assert.ok(nextDelay >= 0 && nextDelay <= 50000);
  controller.stop();
});
