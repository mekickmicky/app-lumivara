const test = require('node:test');
const assert = require('node:assert/strict');
const { createAutoFarmController } = require('../desktop/auto-farm-controller.cjs');

const point = { mapKey: 'prontera', mapName: 'Prontera', x: 25, y: 30, channel: 13, channelType: 'normal' };

test('Auto Farm rejects an absent point before requesting game state', () => {
  let requests = 0;
  const controller = createAutoFarmController({ request: async () => { requests += 1; } });
  assert.deepEqual(controller.start(null), { success: false, reason: 'farm-point-not-saved' });
  assert.equal(requests, 0);
});

test('Auto Farm keeps Lock off at arrival and leaves the dashboard Auto policy untouched', async () => {
  let scheduled; const actions = [];
  const current = { mapKey: 'prontera', x: point.x, y: point.y, channel: point.channel, channelType: point.channelType, auto: 'true', lock: 'false' };
  const controller = createAutoFarmController({
    request: async (request) => {
      actions.push(request.action);
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmToggleControl') { current[request.name === 'auto-play' ? 'auto' : 'lock'] = 'true'; return { success: true }; }
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  await scheduled();
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  assert.equal(current.auto, 'true');
  assert.equal(current.lock, 'false');
  assert.equal(actions.includes('farmSetAuto'), false);
  assert.equal(actions.includes('farmToggleControl'), false);
  await controller.stop();
});

test('Auto Farm uses town trip for a different map and exposes command-sent status', async () => {
  const actions = [];
  const statuses = [];
  const controller = createAutoFarmController({
    request: async (request) => {
      actions.push(request.action);
      if (request.action === 'farmState') return { success: true, state: { mapKey: 'geffen', x: 10, y: 10, channel: 13, auto: 'false', lock: 'false' } };
      if (request.action === 'farmTravelStep') return { success: true, command: 'town-trip', reason: 'town-trip-requested' };
      return { success: true };
    },
    report: (status) => statuses.push(status.phase),
    setTimer: () => 1,
    clearTimer: () => {},
  });
  assert.equal(controller.start(point).success, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(actions.includes('farmTravelStep'));
  assert.ok(statuses.includes('TOWN_TRIP_REQUESTED'));
  await controller.stop();
});

test('Auto Farm polls the map handoff promptly and starts movement on the first target-map readback', async () => {
  let scheduled; let delay = 0; let travelCalls = 0;
  let current = { mapKey: 'geffen', x: 10, y: 10, auto: 'false', lock: 'false' };
  const controller = createAutoFarmController({
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') { travelCalls += 1; return { success: true, command: 'scene-navigation-move' }; }
      return { success: true };
    },
    setTimer: (callback, ms) => { scheduled = callback; delay = ms; return 1; }, clearTimer: () => {},
  });
  controller.start({ ...point, mapKey: 'prontera' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(delay, 200);
  current = { ...current, mapKey: 'prontera', x: 12, y: 12 };
  await scheduled();
  assert.equal(travelCalls, 2); // One cross-map request, then same-tick travel after target-map readback.
  await controller.stop();
});

test('Auto Farm waits for matching scene and UI maps and never treats missing coordinates as arrival', async () => {
  let scheduled; let travelCalls = 0;
  const phases = [];
  const current = { mapKey: 'prontera', sceneMapKey: 'prontera', uiMapKey: 'geffen', sceneAvailable: true, x: 25, y: 30, channel: 13, channelType: 'normal', auto: 'false', lock: 'false' };
  const controller = createAutoFarmController({
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') { travelCalls += 1; return { success: true, command: 'scene-navigation-move' }; }
      if (request.action === 'farmToggleControl') { current[request.name === 'auto-play' ? 'auto' : 'lock'] = 'true'; return { success: true }; }
      return { success: true };
    },
    report: ({ phase }) => phases.push(phase),
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'WAITING_FOR_MAP');
  assert.equal(travelCalls, 0);
  current.uiMapKey = 'prontera'; current.x = null; current.y = null;
  await scheduled();
  assert.equal(controller.snapshot().phase, 'WAITING_FOR_LOCATION');
  assert.equal(phases.includes('AT_FARM'), false);
  current.x = point.x; current.y = point.y;
  await scheduled();
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  await controller.stop();
});

test('Stop during target-map readiness cancels the later movement step', async () => {
  let scheduled; let travelCalls = 0;
  const current = { mapKey: 'prontera', sceneMapKey: 'prontera', uiMapKey: 'geffen', sceneAvailable: true, x: 10, y: 10, auto: 'false', lock: 'false' };
  const controller = createAutoFarmController({
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') { travelCalls += 1; return { success: true, command: 'scene-navigation-move' }; }
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'WAITING_FOR_MAP');
  await controller.stop();
  current.uiMapKey = 'prontera';
  await scheduled();
  assert.equal(travelCalls, 0);
  assert.equal(controller.snapshot().enabled, false);
});

test('Auto Farm keeps slow continuous movement alive beyond the stationary retry window', async () => {
  let scheduled; let now = 0;
  const current = { mapKey: 'prontera', x: 10, y: 10, auto: 'false', lock: 'false' };
  const controller = createAutoFarmController({
    now: () => now,
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') { current.x += 0.06; return { success: true, command: 'scene-navigation-move' }; }
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  for (let index = 0; index < 40; index += 1) {
    now += 350;
    await scheduled();
  }
  assert.equal(controller.snapshot().enabled, true);
  assert.notEqual(controller.snapshot().phase, 'ERROR');
  await controller.stop();
});

test('Auto Farm handles death through town revive APIs and never calls a packet action', async () => {
  const actions = [];
  const controller = createAutoFarmController({
    request: async (request) => {
      actions.push(request.action);
      if (request.action === 'farmState') return { success: true, state: { dead: true, auto: 'false', lock: 'false' } };
      return { success: true, reason: 'revive-requested' };
    },
    setTimer: () => 1,
    clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(actions.slice(-2), ['farmSetReviveMode', 'farmRevive']);
  assert.equal(actions.some((action) => action.toLowerCase().includes('packet')), false);
  await controller.stop();
});

test('Stop waits for game cleanup before another controller can start', async () => {
  let finishCleanup;
  const controller = createAutoFarmController({
    request: async (request) => {
      if (request.action === 'farmStop') return new Promise((resolve) => { finishCleanup = resolve; });
      return new Promise(() => {});
    },
    setTimer: () => 1, clearTimer: () => {},
  });
  controller.start(point);
  const stopping = controller.stop();
  assert.equal(controller.snapshot().stopping, true);
  assert.deepEqual(controller.start(point), { success: false, reason: 'auto-farm-stopping' });
  finishCleanup({ success: true });
  assert.deepEqual(await stopping, { success: true, reason: 'auto-farm-stopped' });
  assert.equal(controller.snapshot().stopping, false);
});

test('Farm effects pause during travel while dashboard Auto remains on through arrival and stop', async () => {
  const travelStates = []; const phases = [];
  let scheduled; let current = { mapKey: 'geffen', x: 10, y: 10, channel: 13, channelType: 'normal', auto: 'true', lock: 'false' };
  const controller = createAutoFarmController({
    onTraveling: async (value) => travelStates.push(value),
    report: (status) => phases.push(status.phase),
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') return { success: true, command: 'town-trip' };
      if (request.action === 'farmToggleControl') { current.lock = 'true'; return { success: true }; }
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(travelStates, [true]);
  current = { ...current, mapKey: point.mapKey, x: point.x, y: point.y };
  await scheduled();
  assert.deepEqual(travelStates, [true, false]);
  assert.equal(phases.at(-1), 'AT_FARM');
  await controller.stop();
  assert.equal(current.auto, 'true');
});
