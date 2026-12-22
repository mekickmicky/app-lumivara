const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createDashboardMaintenanceController, dashboardMaintenanceScript } = require('../desktop/dashboard-maintenance-controller.cjs');

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('maintenance queue starts immediately and schedules the next storage read three hours after success', async () => {
  let now = 1_000;
  const accounts = [{ id: 'a' }];
  const calls = [];
  const controller = createDashboardMaintenanceController({
    getAccounts: () => accounts,
    isEligible: () => ({ eligible: true }),
    runAccount: async (_account, { reason }) => { calls.push({ at: now, reason }); return { success: true, storage: 12 }; },
    now: () => now,
    intervalMs: 3_600_000,
  });
  controller.start();
  await flush();
  assert.deepEqual(calls, [{ at: 1_000, reason: 'storage-refresh' }]);
  now += 2 * 60 * 60 * 1_000 - 1;
  await controller.tick();
  assert.equal(calls.length, 1);
  now += 1;
  await controller.tick();
  assert.equal(calls.length, 2);
  controller.stop();
});

test('queue defers a busy account and continues with another eligible account', async () => {
  const accounts = [{ id: 'busy' }, { id: 'ready' }];
  const calls = [];
  const statuses = [];
  const controller = createDashboardMaintenanceController({
    getAccounts: () => accounts,
    isEligible: (account) => account.id === 'busy' ? { eligible: false, reason: 'automation-active' } : { eligible: true },
    runAccount: async (account) => { calls.push(account.id); return { success: true }; },
    onStatus: (status) => statuses.push(status),
    intervalMs: 3_600_000,
  });
  controller.start();
  await flush();
  assert.deepEqual(calls, ['ready']);
  assert.ok(statuses.some((status) => status.accountId === 'busy' && status.status === 'deferred-automation'));
  controller.stop();
});

test('only one account operation runs at a time and mode requests share the queue', async () => {
  const accounts = [{ id: 'a' }, { id: 'b' }];
  let concurrent = 0;
  let maximum = 0;
  let release;
  const controller = createDashboardMaintenanceController({
    getAccounts: () => accounts,
    isEligible: () => ({ eligible: true }),
    runAccount: async (_account, { reason }) => {
      concurrent += 1; maximum = Math.max(maximum, concurrent);
      if (reason === 'storage-refresh') await new Promise((resolve) => { release = resolve; });
      concurrent -= 1;
      return { success: true };
    },
    intervalMs: 3_600_000,
  });
  controller.start();
  await flush();
  controller.request('b', 'mode-sync');
  await controller.tick();
  assert.equal(maximum, 1);
  release();
  await flush();
  await controller.tick();
  assert.equal(maximum, 1);
  controller.stop();
});

test('login storage read retries every 5 seconds until it succeeds, then waits for the normal schedule', async () => {
  let now = 1_000;
  let ready = false;
  const calls = [];
  const controller = createDashboardMaintenanceController({
    getAccounts: () => [{ id: 'a' }],
    isEligible: () => ({ eligible: true }),
    runAccount: async () => { calls.push(now); return ready ? { success: true, storage: 5 } : { success: false, reason: 'storage-open-control-unavailable' }; },
    now: () => now,
    intervalMs: 3_600_000,
  });
  controller.start();
  await flush();
  controller.refreshAtLogin('a');
  await flush();
  assert.deepEqual(calls, [1_000, 1_000]);
  now += 4_999; await controller.tick();
  assert.equal(calls.length, 2);
  ready = true;
  now += 1; await controller.tick();
  assert.equal(calls.length, 3);
  assert.equal(controller.isLoginPending('a'), false);
  now += 5_000; await controller.tick();
  assert.equal(calls.length, 3);
  now += 2 * 60 * 60 * 1_000; await controller.tick();
  assert.equal(calls.length, 4);
  controller.stop();
});

test('page operation uses verified storage/save selectors and emits parseable script', () => {
  const source = dashboardMaintenanceScript('storage-refresh', true, 42);
  assert.doesNotThrow(() => new Function(`return ${source}`));
  assert.match(source, /button\[data-toggle="storage-window"\]/);
  assert.match(source, /button\[data-close="storage-window"\]/);
  assert.match(source, /hud-battery-saver/);
  assert.match(source, /\.bs-unlock/);
});

test('cancellation during unlock releases the pointer and restores the selected account state', async () => {
  let saverVisible = true;
  let pointerReleased = false;
  const window = {};
  class Event { constructor(type, options) { this.type = type; Object.assign(this, options); } }
  const knob = {
    getBoundingClientRect: () => ({ left: 0, right: 20, width: 20 }),
    dispatchEvent(event) {
      if (event.type === 'pointermove' && window.__lumivaraMaintenanceToken === 42) {
        window.__lumivaraMaintenanceDesiredSave = false;
        window.__lumivaraMaintenanceToken = 43;
      }
      if (event.type === 'pointerup') { pointerReleased = true; saverVisible = false; }
    },
  };
  const slider = { getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, height: 20, width: 100 }), querySelector: () => knob };
  const saver = { get hidden() { return !saverVisible; }, hasAttribute: () => !saverVisible, getAttribute: () => null };
  const document = { getElementById: (id) => id === 'battery-saver' ? saver : null, querySelector: (selector) => selector === '.bs-unlock' ? slider : null };
  const context = { window, document, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), PointerEvent: Event, MouseEvent: Event, setTimeout, Date };
  const result = await vm.runInNewContext(dashboardMaintenanceScript('storage-refresh', false, 42), context);
  assert.equal(result.success, false);
  assert.equal(pointerReleased, true);
  assert.equal(saverVisible, false);
});

test('cancellation after opening storage closes only the queue-opened window and applies the latest Save Mode request', async () => {
  let storageOpen = false;
  let saverVisible = false;
  const window = {};
  class Event { constructor(type, options) { this.type = type; Object.assign(this, options); } }
  const storage = { get hidden() { return !storageOpen; }, hasAttribute: () => !storageOpen, getAttribute: () => null };
  const saver = { get hidden() { return !saverVisible; }, hasAttribute: () => !saverVisible, getAttribute: () => null };
  const button = { disabled: false, getAttribute: () => null, click: () => { storageOpen = true; } };
  const close = { click: () => { storageOpen = false; } };
  const count = { get textContent() {
    window.__lumivaraMaintenanceDesiredSave = true;
    window.__lumivaraMaintenanceToken = 43;
    return '8 / 10';
  } };
  const toggleSaver = { disabled: false, getAttribute: () => null, dispatchEvent(event) { if (event.type === 'click') saverVisible = true; } };
  const document = {
    getElementById: (id) => ({ 'storage-window': storage, 'storage-count': count, 'menu-premium-button': null,
      'battery-saver': saver, 'hud-battery-saver': toggleSaver })[id] || null,
    querySelector: (selector) => ({ 'button[data-toggle="storage-window"]': button,
      'button[data-close="storage-window"]': close, '[data-window="storage-window"]': storage }[selector] || null),
  };
  const context = { window, document, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), PointerEvent: Event, MouseEvent: Event, setTimeout, Date };
  await vm.runInNewContext(dashboardMaintenanceScript('storage-refresh', false, 42), context);
  assert.equal(storageOpen, false);
  assert.equal(saverVisible, true);
});
