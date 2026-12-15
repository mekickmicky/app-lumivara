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

test('Auto Farm stops waiting for game Auto at the warp and walks to the farm spot on the farm map', async () => {
  let clock = 0; let scheduled; const actions = []; const travelStates = [];
  const current = { mapKey: 'prontera', x: 2, y: 2, sceneX: 64, sceneY: 64, channel: point.channel, channelType: point.channelType,
    auto: 'true', lock: 'false', lifeState: 'alive', sceneMovementActive: false, appMovementActive: false };
  const controller = createAutoFarmController({
    now: () => clock,
    onTraveling: async (value) => { travelStates.push(value); if (value) current.auto = 'false'; },
    request: async (request) => {
      actions.push(request.action);
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') return { success: true, arrived: false, command: 'scene-navigation-move', reason: 'move-requested' };
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'WAITING_FOR_GAME_RETURN');
  clock = 1000; await scheduled();
  assert.equal(actions.includes('farmTravelStep'), false);
  clock = 2600; await scheduled();
  assert.equal(actions.includes('farmTravelStep'), true);
  assert.equal(travelStates.at(-1), true);
  assert.equal(controller.snapshot().phase, 'MOVING_TO_POINT');
  // Auto stays off while walking (traveling stays true) until the farm coordinates are reached.
  clock = 3000; current.x = 20; current.y = 25; await scheduled();
  assert.equal(travelStates.at(-1), true);
  clock = 3400; current.x = point.x; current.y = point.y; await scheduled();
  assert.equal(travelStates.at(-1), false);
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  await controller.stop();
});

test('Auto Farm leaves normal game Auto farming near the farm spot alone', async () => {
  let clock = 0; let scheduled; const actions = [];
  const current = { mapKey: 'prontera', x: point.x + 1, y: point.y, sceneX: 800, sceneY: 960, channel: point.channel, channelType: point.channelType,
    auto: 'true', lock: 'false', lifeState: 'alive', sceneMovementActive: true, appMovementActive: false };
  const controller = createAutoFarmController({
    now: () => clock,
    request: async (request) => {
      actions.push(request.action);
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  for (let step = 1; step <= 10; step += 1) { clock = step * 3000; await scheduled(); }
  assert.equal(actions.includes('farmTravelStep'), false);
  await controller.stop();
});

test('Auto Farm walks to the farm spot on the first target-map tick even if the game turned Auto back on after the warp', async () => {
  let clock = 0; let scheduled; const steps = [];
  const current = { mapKey: 'geffen', x: 50, y: 50, sceneX: 1600, sceneY: 1600, channel: point.channel, channelType: point.channelType,
    auto: 'false', lock: null, lifeState: 'alive', sceneMovementActive: false, appMovementActive: false };
  const controller = createAutoFarmController({
    now: () => clock,
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') { steps.push(current.mapKey); return { success: true, arrived: false, command: current.mapKey === 'geffen' ? 'town-trip' : 'scene-navigation-move', reason: 'move-requested' }; }
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(steps, ['geffen']);
  // Warp lands on the farm map next to the portal and the game resumes Auto by itself.
  Object.assign(current, { mapKey: 'prontera', x: 2, y: 2, auto: 'true' });
  clock = 500; await scheduled();
  assert.deepEqual(steps, ['geffen', 'prontera']);
  assert.equal(controller.snapshot().phase, 'MOVING_TO_POINT');
  await controller.stop();
});

test('Auto Farm lies dead for 2 minutes and revives in town only if the town revive button is still showing', async () => {
  let clock = 0; let scheduled; const actions = [];
  const current = { mapKey: 'prontera', x: point.x, y: point.y, channel: 7, channelType: 'pk', auto: 'true', lock: 'false',
    lifeState: 'dead', dead: true, deathEvidence: { reviveButtonVisible: true }, reviveAvailable: true };
  const controller = createAutoFarmController({
    now: () => clock,
    request: async (request) => {
      actions.push(request.action);
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      return { success: true, reason: 'town-revive-requested-by-button' };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'WAITING_DEAD');
  clock = 119_000; await scheduled();
  assert.equal(actions.includes('farmRevive'), false);
  clock = 121_000; await scheduled();
  assert.equal(actions.includes('farmRevive'), true);
  assert.equal(controller.snapshot().phase, 'RETURNING_TO_TOWN');
  await controller.stop();
});

test('Auto Farm keeps lying dead after 2 minutes when the town revive button is gone', async () => {
  let clock = 0; let scheduled; const actions = [];
  const current = { mapKey: 'prontera', x: point.x, y: point.y, auto: 'true', lock: 'false', lifeState: 'dead', dead: true,
    deathEvidence: { reviveButtonVisible: false, reviveHereVisible: true }, reviveAvailable: false };
  const controller = createAutoFarmController({
    now: () => clock,
    request: async (request) => { actions.push(request.action); return request.action === 'farmState' ? { success: true, state: { ...current } } : { success: true }; },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  clock = 200_000; await scheduled();
  assert.equal(actions.includes('farmRevive'), false);
  assert.equal(controller.snapshot().phase, 'WAITING_DEAD');
  await controller.stop();
});

test('Auto Farm moves to the channel picked for it when another account shares the farm spot channel', async () => {
  let scheduled; const moves = [];
  const current = { mapKey: 'prontera', x: point.x, y: point.y, channel: 3, channelType: 'normal', auto: 'true', lock: 'false', lifeState: 'alive', channelOnline: [40, 12, 30, 5] };
  const asked = [];
  const controller = createAutoFarmController({
    chooseChannel: async (info) => { asked.push(info); return info.channel === 3 ? { channel: 4, channelType: 'normal' } : null; },
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmMoveChannel') { moves.push(request.channel); current.channel = request.channel; return { success: true }; }
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(moves, [4]);
  assert.deepEqual(asked[0].channelOnline, [40, 12, 30, 5]);
  assert.equal(controller.snapshot().channel, 4);
  await scheduled();
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  await controller.stop();
});
