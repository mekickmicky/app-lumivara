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

test('Auto Farm lies dead for 30 seconds and revives in town only if the town revive button is still showing', async () => {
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
  clock = 29_000; await scheduled();
  assert.equal(actions.includes('farmRevive'), false);
  clock = 31_000; await scheduled();
  assert.equal(actions.includes('farmRevive'), true);
  assert.equal(controller.snapshot().phase, 'RETURNING_TO_TOWN');
  await controller.stop();
});

test('Auto Farm keeps lying dead after 30 seconds when the town revive button is gone', async () => {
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

test('Auto Farm does not walk back while Auto fights around the farm spot, only after leaving the farm range', async () => {
  let clock = 0; let scheduled; const steps = []; const travel = [];
  const current = { mapKey: 'prontera', x: point.x, y: point.y, sceneX: 800, sceneY: 960, channel: 1, channelType: 'pk', auto: 'true', lock: 'false',
    lifeState: 'alive', minimapDirectReturn: true, sceneMovementActive: true, appMovementActive: false };
  const controller = createAutoFarmController({
    now: () => clock,
    onTraveling: async (value) => travel.push(value),
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') { steps.push([current.x, current.y]); return { success: true, arrived: false, command: 'minimap-click', reason: 'minimap-move-requested' }; }
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  for (const [dx, dy] of [[2, 0], [4, -3], [-4, 4], [1, 1]]) {
    clock += 1000; current.x = point.x + dx; current.y = point.y + dy; await scheduled();
    assert.equal(controller.snapshot().phase, 'AT_FARM');
  }
  assert.deepEqual(steps, []);
  assert.equal(travel.includes(true), false);
  clock += 20_000; current.x = point.x + 20; current.sceneMovementActive = false; await scheduled();
  clock += 3000; await scheduled();
  assert.equal(steps.length > 0, true);
  await controller.stop();
});

test('Auto Farm accepts arrival one cell short of the exact minimap cell after a few seconds', async () => {
  let clock = 0; let scheduled; const steps = [];
  const current = { mapKey: 'prontera', x: point.x + 10, y: point.y, channel: 1, channelType: 'normal', auto: 'false', lock: 'false',
    lifeState: 'alive', minimapDirectReturn: true };
  const controller = createAutoFarmController({
    now: () => clock,
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') { steps.push(clock); return { success: true, arrived: false, command: 'minimap-click', reason: 'waiting-for-minimap-movement' }; }
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.notEqual(controller.snapshot().phase, 'AT_FARM');
  clock = 1000; current.x = point.x + 1; await scheduled();
  assert.notEqual(controller.snapshot().phase, 'AT_FARM');
  clock = 5500; await scheduled();
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  await controller.stop();
});

test('Auto Farm keeps walking (Auto held off) until within 1 cell of the farm spot', async () => {
  let scheduled; const travel = [];
  const current = { mapKey: 'prontera', x: point.x + 10, y: point.y, channel: 1, channelType: 'normal', auto: 'false', lock: 'false', lifeState: 'alive' };
  const controller = createAutoFarmController({
    onTraveling: async (value) => travel.push(value),
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') return { success: true, arrived: false, reason: 'walking-to-farm-anchor' };
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  current.x = point.x + 3; current.y = point.y - 2; await scheduled();
  assert.notEqual(controller.snapshot().phase, 'AT_FARM');
  assert.equal(travel.at(-1), true);
  current.x = point.x + 0.6; current.y = point.y; await scheduled();
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  assert.equal(travel.at(-1), false);
  await controller.stop();
});

test('Auto Farm never switches itself off when town revive keeps failing; it waits and starts over', async () => {
  let clock = 0; let scheduled; const actions = [];
  const current = { mapKey: 'prontera', x: point.x, y: point.y, auto: 'false', lock: 'false', lifeState: 'dead', dead: true,
    deathEvidence: { reviveButtonVisible: true }, reviveAvailable: true };
  const controller = createAutoFarmController({
    now: () => clock,
    request: async (request) => {
      actions.push(request.action);
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmRevive') return { success: false, reason: 'revive-button-unavailable' };
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  for (let step = 0; step < 6; step += 1) { clock += 31_000; await scheduled(); }
  assert.equal(actions.filter((action) => action === 'farmRevive').length >= 4, true);
  assert.equal(controller.snapshot().enabled, true);
  assert.notEqual(controller.snapshot().phase, 'ERROR');
  await controller.stop();
});

test('Auto Farm can start again after a stop whose Save Mode restore failed (page reloading mid-walk)', async () => {
  let scheduled; const travelCalls = [];
  const current = { mapKey: 'prontera', x: point.x + 40, y: point.y + 40, channel: point.channel, channelType: point.channelType, auto: 'false', lock: 'false', lifeState: 'alive' };
  const controller = createAutoFarmController({
    onTraveling: async (value) => { travelCalls.push(value); if (!value) throw new Error('game-page-not-ready'); },
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  for (let i = 0; i < 5 && !travelCalls.includes(true); i += 1) { await new Promise((resolve) => setImmediate(resolve)); if (!travelCalls.includes(true) && scheduled) await scheduled(); }
  assert.equal(travelCalls.includes(true), true);
  const stopped = await controller.stop();
  assert.equal(stopped.success, false);
  assert.equal(controller.snapshot().enabled, false);
  assert.notEqual(controller.start(point).reason, 'auto-farm-stopping');
  await controller.stop();
});

test('Auto Farm keeps polling after a recovery whose cleanup throws', async () => {
  let scheduled = null; let polls = 0;
  const controller = createAutoFarmController({
    onTraveling: async (value) => { if (!value) throw new Error('save-mode-restore-failed'); },
    request: async (request) => { if (request.action === 'farmState') { polls += 1; throw new Error('game-page-unavailable'); } return { success: true }; },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 6; i += 1) { const run = scheduled; scheduled = null; assert.ok(run, `tick ${i} was scheduled`); await run(); }
  assert.ok(polls >= 6);
  await controller.stop();
});

test('Auto Farm counts a character stopped within 4 cells of the farm spot as arrived and lets Auto on', async () => {
  let clock = 0; let scheduled; const travel = [];
  const current = { mapKey: 'prontera', x: point.x + 10, y: point.y, channel: 1, channelType: 'normal', auto: 'false', lock: 'false', lifeState: 'alive' };
  const controller = createAutoFarmController({
    now: () => clock,
    onTraveling: async (value) => travel.push(value),
    request: async (request) => {
      if (request.action === 'farmState') return { success: true, state: { ...current } };
      if (request.action === 'farmTravelStep') return { success: true, arrived: false, reason: 'walking-to-farm-anchor' };
      return { success: true };
    },
    setTimer: (callback) => { scheduled = callback; return 1; }, clearTimer: () => {},
  });
  controller.start(point);
  await new Promise((resolve) => setImmediate(resolve));
  clock = 1000; current.x = point.x + 3; current.y = point.y - 2; await scheduled();
  assert.notEqual(controller.snapshot().phase, 'AT_FARM');
  clock = 2700; await scheduled();
  assert.equal(controller.snapshot().phase, 'AT_FARM');
  assert.equal(travel.at(-1), false);
  await controller.stop();
});
