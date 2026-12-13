const test = require('node:test');
const assert = require('node:assert/strict');
const { createAutoControlController } = require('../desktop/auto-control-controller.cjs');
const { gameAutoDesired, setGameAutoDesired } = require('../desktop/game-auto-preferences.cjs');

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('per-account Auto reconciler exposes desired and actual state separately and converges only on mismatch', async () => {
  let actual = true; const commands = []; const timers = [];
  const controller = createAutoControlController({
    request: async ({ action, enabled }) => {
      commands.push(action);
      if (action === 'farmState') return { success: true, state: { auto: String(actual) } };
      actual = enabled;
      return { success: true };
    },
    setTimer: (callback, delay) => { timers.push({ callback, delay }); return timers.length; }, clearTimer: () => {},
  });
  controller.setDesired(false);
  controller.setReady(true);
  await flush();
  assert.equal(actual, false);
  assert.deepEqual({ desired: controller.snapshot().enabled, actual: controller.snapshot().actual, phase: controller.snapshot().phase }, { desired: false, actual: false, phase: 'SYNCED' });
  assert.equal(commands.filter((action) => action === 'farmSetAuto').length, 1);
  assert.equal(timers.at(-1).delay, 1200);
  await timers.at(-1).callback();
  await flush();
  assert.equal(commands.filter((action) => action === 'farmSetAuto').length, 1, 'steady state reads should not spam control writes');
  controller.dispose();
});

test('rapid toggle changes invalidate stale reconciliation and latest desired wins', async () => {
  let actual = false; let releaseFirst; const writes = [];
  const controller = createAutoControlController({
    request: async ({ action, enabled }) => {
      if (action === 'farmState') return { success: true, state: { auto: String(actual) } };
      writes.push(enabled);
      if (writes.length === 1) await new Promise((resolve) => { releaseFirst = resolve; });
      actual = enabled;
      return { success: true };
    }, setTimer: () => 1, clearTimer: () => {},
  });
  controller.setReady(true);
  controller.setDesired(true);
  await flush();
  controller.setDesired(false);
  releaseFirst();
  await flush(); await flush();
  assert.deepEqual(writes, [true, false]);
  assert.equal(actual, false);
  assert.equal(controller.snapshot().enabled, false);
  assert.equal(controller.snapshot().phase, 'SYNCED');
  controller.dispose();
});

test('separate account reconcilers do not share desired Auto state', async () => {
  const state = { first: false, second: true };
  const make = (id) => createAutoControlController({
    request: async ({ action, enabled }) => {
      if (action === 'farmState') return { success: true, state: { auto: String(state[id]) } };
      state[id] = enabled; return { success: true };
    }, setTimer: () => 1, clearTimer: () => {},
  });
  const first = make('first'); const second = make('second');
  first.setDesired(true); second.setDesired(false); first.setReady(true); second.setReady(true);
  await flush(); await flush();
  assert.deepEqual(state, { first: true, second: false });
  assert.equal(first.snapshot().enabled, true); assert.equal(second.snapshot().enabled, false);
  first.dispose(); second.dispose();
});

test('Auto waits until a ready game, reports a bad readback, and restores desired state after page reload', async () => {
  let actual = false; let writes = 0; const timers = [];
  const controller = createAutoControlController({
    request: async ({ action, enabled }) => {
      if (action === 'farmState') return { success: true, state: { auto: String(actual) } };
      writes += 1;
      return { success: true }; // Simulate UI command accepted without a matching game readback.
    },
    setTimer: (callback) => { timers.push(callback); return timers.length; }, clearTimer: () => {},
  });
  controller.setDesired(true);
  await flush();
  assert.equal(writes, 0, 'selector/not-ready pages must not receive Auto commands');
  controller.setReady(true);
  await flush();
  assert.equal(writes, 1);
  assert.equal(controller.snapshot().phase, 'ERROR');
  assert.equal(controller.snapshot().actual, false);
  controller.setReady(false);
  assert.equal(controller.snapshot().actual, null, 'reload clears the stale observed value');
  actual = true;
  controller.setReady(true);
  await flush();
  assert.equal(controller.snapshot().phase, 'SYNCED');
  assert.equal(controller.snapshot().enabled, true);
  assert.equal(writes, 1, 'after reload the desired setting is verified without a redundant toggle');
  controller.dispose();
});

test('game Auto desired preference defaults off and survives profile save/reload independently per account', () => {
  const first = { id: 'one' }; const second = { id: 'two' };
  assert.equal(gameAutoDesired(first), false);
  setGameAutoDesired(first, true);
  const saved = JSON.stringify([first, second]);
  const [reloadedFirst, reloadedSecond] = JSON.parse(saved);
  assert.equal(gameAutoDesired(reloadedFirst), true);
  assert.equal(gameAutoDesired(reloadedSecond), false);
  setGameAutoDesired(reloadedSecond, true);
  assert.equal(gameAutoDesired(reloadedFirst), true);
  assert.equal(gameAutoDesired(reloadedSecond), true);
});

