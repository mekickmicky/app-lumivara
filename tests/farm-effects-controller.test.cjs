const test = require('node:test');
const assert = require('node:assert/strict');
const { createFarmEffectsController, DASH_INTERVAL_MS, DASH_RETRY_MS } = require('../desktop/farm-effects-controller.cjs');

function timerHarness() {
  let sequence = 0; const tasks = new Map();
  return {
    tasks,
    setTimer(callback, delay) { const id = ++sequence; tasks.set(id, { callback, delay }); return id; },
    clearTimer(id) { tasks.delete(id); },
    async fire(delay) {
      const entry = [...tasks.entries()].find(([, task]) => task.delay === delay);
      assert.ok(entry, `expected timer with delay ${delay}`);
      tasks.delete(entry[0]);
      await entry[1].callback();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test('Dash uses 2100 ms success cadence, retries unavailable capability, and cancels when disabled', async () => {
  const timers = timerHarness(); const delays = []; let attempts = 0;
  const controller = createFarmEffectsController({
    initialConfig: { dashEnabled: true },
    request: async ({ action }) => { if (action === 'farmDash') { attempts += 1; return { success: attempts > 1, reason: 'dash-scene-unavailable' }; } return { success: true }; },
    setTimer: (cb, ms) => { delays.push(ms); return timers.setTimer(cb, ms); }, clearTimer: timers.clearTimer,
  });
  await controller.pageAvailable();
  await timers.fire(0);
  assert.equal(delays.at(-1), DASH_RETRY_MS);
  await timers.fire(DASH_RETRY_MS);
  assert.equal(delays.at(-1), DASH_INTERVAL_MS);
  await controller.configure({ dashEnabled: false });
  assert.equal(controller.snapshot().dashStatus, 'OFF');
  assert.equal(timers.tasks.size, 0);
});

test('Dash backs off after repeated unavailable results and resumes after travel', async () => {
  const timers = timerHarness(); const delays = []; const requests = [];
  const controller = createFarmEffectsController({
    initialConfig: { dashEnabled: true, canvasDisabled: true },
    request: async ({ action, enabled }) => { requests.push([action, enabled]); return action === 'farmDash' ? { success: false, reason: 'dash-scene-unavailable' } : { success: true }; },
    setTimer: (cb, ms) => { delays.push(ms); return timers.setTimer(cb, ms); }, clearTimer: timers.clearTimer,
  });
  await controller.pageAvailable();
  await timers.fire(0);
  await timers.fire(200);
  await timers.fire(400);
  await timers.fire(800);
  assert.equal(delays.at(-1), 1600);
  const prior = timers.tasks.size;
  await controller.setTraveling(true);
  assert.equal(timers.tasks.size, 0);
  assert.deepEqual(requests.slice(-1)[0], ['farmSetCanvas', false]);
  await controller.setTraveling(false);
  assert.equal(requests.at(-1)[0], 'farmSetCanvas');
  assert.equal(requests.at(-1)[1], true);
  assert.equal(timers.tasks.size, 1);
  assert.ok(prior > 0);
  await controller.dispose();
});

test('persisted Dash and Canvas settings reapply after the page lifecycle reloads', async () => {
  const requests = [];
  const controller = createFarmEffectsController({
    initialConfig: { dashEnabled: true, canvasDisabled: true },
    request: async ({ action, enabled }) => { requests.push([action, enabled]); return { success: true }; },
    setTimer: () => 1, clearTimer: () => {},
  });
  await controller.pageAvailable();
  assert.deepEqual(requests[0], ['farmSetCanvas', true]);
  controller.pageUnavailable();
  await controller.pageAvailable();
  assert.deepEqual(requests.filter(([action]) => action === 'farmSetCanvas'), [['farmSetCanvas', true], ['farmSetCanvas', true]]);
  await controller.dispose();
});

test('saved Farm range waits for controls, retries, applies presets, and reapplies after reload', async () => {
  const timers = timerHarness(); const calls = []; let controlsReady = false;
  const controller = createFarmEffectsController({
    initialConfig: { rangeEnabled: true, rangeRadius: 750 },
    request: async ({ action, rangeEnabled, rangeRadius }) => {
      calls.push([action, rangeEnabled, rangeRadius]);
      if (action === 'farmSetRange' && !controlsReady) return { success: false, reason: 'farm-range-controls-unavailable' };
      return { success: true, state: { rangeEnabled, rangeRadius } };
    },
    setTimer: timers.setTimer, clearTimer: timers.clearTimer,
  });
  await controller.pageAvailable();
  assert.equal(controller.snapshot().rangeStatus, 'WAITING_FOR_CONTROLS');
  controlsReady = true;
  await timers.fire(500);
  assert.equal(controller.snapshot().rangeStatus, 'ACTIVE');
  assert.deepEqual(calls[1], ['farmSetRange', true, 750]);
  await controller.configure({ rangeEnabled: false, rangeRadius: 1200 });
  assert.deepEqual(calls.at(-1), ['farmSetRange', false, 1200]);
  controller.pageUnavailable();
  await controller.pageAvailable();
  assert.deepEqual(calls.at(-1), ['farmSetRange', false, 1200]);
  assert.equal(controller.snapshot().rangeStatus, 'ACTIVE');
  await controller.dispose();
});

test('an empty legacy range field does not activate range runtime by coercing null to zero', async () => {
  const actions = [];
  const controller = createFarmEffectsController({
    initialConfig: { rangeEnabled: undefined, rangeRadius: null },
    request: async ({ action }) => { actions.push(action); return { success: true }; },
    setTimer: () => 1, clearTimer: () => {},
  });
  await controller.pageAvailable();
  assert.equal(controller.snapshot().rangeStatus, 'OFF');
  assert.equal(actions.includes('farmSetRange'), false);
  await controller.dispose();
});
