const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorldBossController, REVIVE_RETRY_MS } = require('../desktop/world-boss-controller.cjs');

// A character already in the confirmed boss room, range off and job configured.
function setup({ reviveResults }) {
  let clock = 1_000_000;
  let life = 'dead';
  const revives = [];
  const timers = [];
  const roomState = () => ({ success: true, sceneReady: true, room: true, roomConfirmed: true, lifeState: life,
    statusAvailable: true, quotaAvailable: true, status: { on: true, current: { id: 7, area: 'breach' } }, mine: { count: 0, limit: 3 }, contributionPercent: 0 });
  const controller = createWorldBossController({
    request: async (request) => {
      if (request.action === 'worldBossState') return roomState();
      if (request.action === 'worldBossRevive') {
        revives.push(request.attempt);
        const result = reviveResults.shift() || { success: false, reason: 'world-boss-revive-unconfirmed' };
        if (result.success) life = 'alive';
        return result;
      }
      return { success: true };
    },
    now: () => clock,
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
    initialState: { enabled: true, transaction: { stage: 'FIGHTING', enteredRoom: true, roomSeenAt: clock, rangeChanged: true, roomConfigured: true, rangeRadius: 300 } },
  });
  const tick = async () => { const fn = timers.shift(); assert.ok(fn, 'a tick is scheduled'); fn(); for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
  const start = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
  return { controller, revives, tick, start, advance: (ms) => { clock += ms; }, setLife: (value) => { life = value; } };
}

test('World Boss keeps pressing revive in the room until the character is alive', async () => {
  const run = setup({ reviveResults: [{ success: false, reason: 'world-boss-revive-unavailable' }, { success: false, reason: 'world-boss-revive-unconfirmed' }, { success: true, reason: 'world-boss-revived' }] });
  await run.start();
  assert.deepEqual(run.revives, [0]);
  assert.equal(run.controller.snapshot().phase, 'REVIVING');
  // Not again before the retry interval.
  run.advance(REVIVE_RETRY_MS - 1000);
  await run.tick();
  assert.deepEqual(run.revives, [0]);
  run.advance(1000);
  await run.tick();
  assert.deepEqual(run.revives, [0, 1], 'second attempt uses the next press method');
  run.advance(REVIVE_RETRY_MS);
  await run.tick();
  assert.deepEqual(run.revives, [0, 1, 2]);
  run.advance(REVIVE_RETRY_MS);
  await run.tick();
  assert.deepEqual(run.revives, [0, 1, 2], 'alive: no more revive presses');
  assert.notEqual(run.controller.snapshot().phase, 'RECOVERING');
  run.controller.dispose();
});

test('World Boss retries revive after a press that looked successful but the character is still dead', async () => {
  const run = setup({ reviveResults: [{ success: true, reason: 'world-boss-revived' }] });
  await run.start();
  assert.deepEqual(run.revives, [0]);
  run.setLife('dead');
  run.advance(REVIVE_RETRY_MS);
  await run.tick();
  assert.deepEqual(run.revives, [0, 1]);
  run.controller.dispose();
});

test('World Boss restarts the revive count after the character came back to life', async () => {
  const run = setup({ reviveResults: [{ success: false, reason: 'x' }, { success: true, reason: 'world-boss-revived' }, { success: true, reason: 'world-boss-revived' }] });
  await run.start();
  run.advance(REVIVE_RETRY_MS);
  await run.tick();
  assert.deepEqual(run.revives, [0, 1]);
  await run.tick(); // alive tick resets
  run.setLife('dead');
  await run.tick();
  assert.deepEqual(run.revives, [0, 1, 0], 'a new death presses right away, starting with the first method');
  run.controller.dispose();
});
