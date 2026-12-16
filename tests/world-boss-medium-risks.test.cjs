const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorldBossController, normalizeRangeRadius, READBACK_GIVE_UP_MS, INTERVAL_MS } = require('../desktop/world-boss-controller.cjs');

function setup({ state, transaction, restoreResult = { success: false, pending: true, reason: 'returning-to-origin' } }) {
  let clock = 1_000_000;
  const timers = [];
  const calls = [];
  const restores = [];
  let current = state;
  const controller = createWorldBossController({
    request: async (request) => {
      calls.push(request.action);
      if (request.action === 'worldBossState') return typeof current === 'function' ? current() : current;
      if (request.action === 'worldBossExit') { current = { ...current, room: false }; return { success: true, exited: true, room: false }; }
      return { success: true };
    },
    restore: async (txn) => { restores.push({ ...txn }); return restoreResult; },
    now: () => clock,
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
    initialState: { enabled: true, transaction },
  });
  const flush = async () => { for (let i = 0; i < 30; i += 1) await new Promise((r) => setImmediate(r)); };
  const tick = async () => { const fn = timers.shift(); assert.ok(fn, 'a tick is scheduled'); fn(); await flush(); };
  return { controller, calls, restores, flush, tick, advance: (ms) => { clock += ms; }, setState: (next) => { current = next; } };
}

const base = { success: true, statusAvailable: true, quotaAvailable: true, status: { on: true, current: { id: 9, area: 'breach' } }, mine: { count: 0, limit: 3 }, lifeState: 'alive' };

test('range radius is snapped to a value the game range input accepts', () => {
  assert.equal(normalizeRangeRadius(255), 260);
  assert.equal(normalizeRangeRadius(300), 300);
  assert.equal(normalizeRangeRadius(10), 50);
  assert.equal(normalizeRangeRadius(9999), 2000);
  assert.equal(normalizeRangeRadius(undefined), 300);
});

test('unreadable room state does not hold the account forever: it returns after the readback timeout', async () => {
  const run = setup({ state: { ...base, sceneReady: false, room: false }, transaction: { stage: 'FIGHTING', enteredRoom: true, rangeRadius: 300 } });
  await run.flush();
  assert.equal(run.controller.snapshot().phase, 'WAITING_FOR_ROOM_READBACK');
  assert.equal(run.restores.length, 0);
  for (let elapsed = 0; elapsed < READBACK_GIVE_UP_MS; elapsed += INTERVAL_MS) { run.advance(INTERVAL_MS); await run.tick(); }
  assert.equal(run.restores.length >= 1, true, 'return started after the timeout');
  assert.equal(run.controller.snapshot().transaction.stage, 'RETURNING');
  run.controller.dispose();
});

test('entry give-up waits while the game is loading a map', async () => {
  const run = setup({ state: { ...base, sceneReady: false, room: false, mapLoading: true },
    transaction: { stage: 'ENTRY', entryStartedAt: 1_000_000 - 151_000, entryRequestedAt: 1_000_000 - 5000, entryAttempts: 2, rangeRadius: 300 } });
  await run.flush();
  assert.equal(run.restores.length, 0, 'no return while loading');
  assert.equal(run.controller.snapshot().transaction.stage, 'ENTRY');
  assert.equal(run.calls.includes('worldBossEnter'), false, 'no new enter while loading');
  run.controller.dispose();
});

test('a return that finds the character in the boss room leaves the room first', async () => {
  const run = setup({ state: { ...base, sceneReady: true, room: true, roomConfirmed: true }, transaction: { stage: 'RETURNING', rangeRadius: 300 } });
  await run.flush();
  assert.ok(run.calls.includes('worldBossExit'));
  assert.equal(run.calls.includes('worldBossSetRange'), false, 'nothing was changed, so nothing is restored');
  assert.equal(run.restores.length, 1);
  run.controller.dispose();
});

test('an event whose entry failed is tried once more before it is latched as done', async () => {
  const run = setup({ state: { ...base, sceneReady: true, room: false, exitCapability: true },
    transaction: { stage: 'RETURNING', eventKey: 'id:9', rangeRadius: 300 }, restoreResult: { success: true, arrived: true } });
  await run.flush();
  assert.equal(run.controller.snapshot().transaction, null);
  assert.equal(run.controller.snapshot().completedEventKey, '', 'not latched after the first failed entry');
  run.controller.dispose();
});
