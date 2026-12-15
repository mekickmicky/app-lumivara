const test = require('node:test');
const assert = require('node:assert/strict');
const { createDashboardGameAccess } = require('../desktop/dashboard-game-access.cjs');

test('dashboard access waits for maintenance cleanup, unlocks saver, verifies game readiness, and restores on release', async () => {
  const events = []; let screenSaver = true; let now = 0; let ready = false;
  const access = createDashboardGameAccess({
    waitForMaintenance: async () => { events.push('maintenance-cleanup'); return { success: true }; },
    readState: async () => { events.push(`read:${screenSaver}`); return { success: true, gameReady: ready, state: { sceneAvailable: ready, screenSaver } }; },
    unlock: async () => { events.push('unlock'); screenSaver = false; ready = true; return { success: true }; },
    restore: async (_id, wanted) => { events.push(`restore:${wanted}`); screenSaver = wanted; return { success: true }; },
    isWantedSave: () => true,
    now: () => now,
    sleep: async (ms) => { now += ms; },
  });
  const lease = await access.acquire('acct', 'dashboard-command');
  assert.equal(lease.success, true);
  assert.equal(access.isActive('acct'), true);
  assert.ok(events.indexOf('maintenance-cleanup') < events.indexOf('unlock'));
  assert.equal(screenSaver, false);
  assert.deepEqual(await lease.release(), { success: true, reason: 'save-mode-restored' });
  assert.equal(screenSaver, true);
  assert.equal(access.isActive('acct'), false);
});

test('dashboard command is blocked when saver unlock cannot be verified', async () => {
  let commands = 0; let clock = 0;
  const access = createDashboardGameAccess({
    waitForMaintenance: async () => ({ success: true }),
    readState: async () => ({ success: true, gameReady: false, state: { sceneAvailable: false, screenSaver: true } }),
    unlock: async () => ({ success: true }),
    restore: async () => ({ success: true }),
    isWantedSave: () => true,
    now: () => clock,
    sleep: async (ms) => { clock += ms; }, timeoutMs: 300,
  });
  const lease = await access.acquire('hidden', 'farm-command');
  if (lease.success) commands += 1;
  assert.equal(lease.success, false);
  assert.equal(lease.reason, 'save-mode-unlock-unconfirmed');
  assert.equal(commands, 0, 'the dashboard action must not run without verified readiness');
  assert.equal(access.isActive('hidden'), false);
});

test('shared access leases do not restore saver until the last concurrent operation finishes', async () => {
  const events = [];
  const access = createDashboardGameAccess({
    waitForMaintenance: async () => ({ success: true }),
    readState: async () => ({ success: true, gameReady: true, state: { sceneAvailable: true, screenSaver: false } }),
    unlock: async () => ({ success: true }),
    restore: async () => { events.push('restore'); return { success: true }; },
    isWantedSave: () => true,
  });
  const [farm, auto] = await Promise.all([access.acquire('acct', 'farm'), access.acquire('acct', 'auto')]);
  assert.equal(farm.success && auto.success, true);
  await farm.release();
  assert.deepEqual(events, []);
  assert.equal(access.isActive('acct'), true);
  await auto.release();
  assert.deepEqual(events, ['restore']);
  assert.equal(access.isActive('acct'), false);
});

test('a new action rechecks the saver even while a farm lease remains active', async () => {
  let screenSaver = false; let unlocks = 0;
  const access = createDashboardGameAccess({
    waitForMaintenance: async () => ({ success: true }),
    readState: async () => ({ success: true, gameReady: !screenSaver, state: { sceneAvailable: true, screenSaver } }),
    unlock: async () => { unlocks += 1; screenSaver = false; return { success: true }; },
    restore: async () => ({ success: true }),
    isWantedSave: () => false,
  });
  const farm = await access.acquire('acct', 'farm-travel');
  assert.equal(farm.success, true);
  screenSaver = true; // Game idle behavior re-entered Save Mode between operations.
  const auto = await access.acquire('acct', 'auto-toggle');
  assert.equal(auto.success, true);
  assert.equal(unlocks, 1);
  assert.equal(screenSaver, false);
  await auto.release(); await farm.release();
});


test('a swipe that stops short is retried until Save Mode turns off', async () => {
  let screenSaver = true; let unlocks = 0; let clock = 0;
  const access = createDashboardGameAccess({
    waitForMaintenance: async () => ({ success: true }),
    readState: async () => ({ success: true, gameReady: !screenSaver, state: { sceneAvailable: true, screenSaver } }),
    // The first two swipes do not reach the end of the slider.
    unlock: async () => { unlocks += 1; if (unlocks >= 3) screenSaver = false; return { success: true }; },
    restore: async () => ({ success: true }),
    isWantedSave: () => false,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
  });
  const lease = await access.acquire('acct', 'selected-tab');
  assert.equal(lease.success, true);
  assert.equal(unlocks, 3);
  await lease.release();
});
