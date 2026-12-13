const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { DASHBOARD_POLL_SCRIPT, normalizeDashboardData, updateDeathRecord } = require('../desktop/dashboard-data.cjs');

test('dashboard poll script runs against a mocked game DOM and parses live HUD values', () => {
  const nodes = {
    'storage-window': { hidden: false, hasAttribute: () => false, getAttribute: () => null },
    'storage-count': { textContent: '1,234 / 2,000' },
    'menu-premium-weight': { textContent: 'น้ำหนัก 42.5%' },
    'bag-weight-badge': { textContent: '24%' },
    'mm-val-hp': { textContent: '0 / 1,000' },
    'bag-weight': { getAttribute: (name) => name === 'title' ? 'ช่องที่ใช้ 17 / 300' : null },
    'revive-here-button': { hidden: false, getAttribute: () => null, getBoundingClientRect: () => ({ width: 120, height: 40 }) },
  };
  const map = { textContent: 'ป่า', getAttribute: (name) => ({ 'data-tip': 'Forest', 'data-area': 'forest' })[name] || null };
  const coords = { textContent: '12.5, 33' };
  const channel = { textContent: 'CH 4', hidden: false, getAttribute: () => null, classList: { contains: () => false }, closest: () => null };
  const document = {
    getElementById: (id) => nodes[id] || null,
    querySelector: (selector) => ({ '.minimap-name': map, '.bs-map': null, '.minimap-coords': coords }[selector] || null),
    querySelectorAll: (selector) => selector === '#minimap-channel .channel-badge' ? [channel] : [],
  };
  const result = vm.runInNewContext(DASHBOARD_POLL_SCRIPT, { document, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), Date });
  assert.equal(result.storage, 1234);
  assert.equal(result.storageMax, 2000);
  assert.equal(result.weight, 24);
  assert.equal(result.bagCount, 17);
  assert.equal(result.bagMax, 300);
  assert.equal(result.hp, 0);
  assert.equal(result.dead, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.location)), { mapName: 'ป่า', mapTip: 'Forest', mapKey: 'forest', x: 12.5, y: 33, channel: 4, channelType: 'normal' });
  assert.equal(normalizeDashboardData(result).storage, 1234);
});

test('dashboard poll script only returns null for missing HUD fields without throwing', () => {
  const result = vm.runInNewContext(DASHBOARD_POLL_SCRIPT, { document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] }, getComputedStyle: () => ({}), Date });
  assert.equal(result.storage, null);
  assert.equal(result.weight, null);
  assert.equal(result.bagCount, null);
  assert.equal(result.location, null);
});

test('dashboard poll does not read warehouse count while storage window is closed', () => {
  const nodes = { 'storage-count': { textContent: '1,234 / 2,000' }, 'storage-window': { hidden: true, hasAttribute: () => true, getAttribute: () => null } };
  const result = vm.runInNewContext(DASHBOARD_POLL_SCRIPT, { document: {
    getElementById: (id) => nodes[id] || null, querySelector: () => null, querySelectorAll: () => [],
  }, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), Date });
  assert.equal(result.storage, null);
  assert.equal(result.storageMax, null);
});

test('dashboard weight falls back to the legacy selector when bag-weight-badge is absent', () => {
  const nodes = { 'menu-premium-weight': { textContent: 'น้ำหนัก 42.5%' } };
  const result = vm.runInNewContext(DASHBOARD_POLL_SCRIPT, { document: {
    getElementById: (id) => nodes[id] || null, querySelector: () => null, querySelectorAll: () => [],
  }, getComputedStyle: () => ({}), Date });
  assert.equal(result.weight, 42.5);
});

test('dashboard polling script uses expected source-backed HUD selectors', () => {
  assert.match(DASHBOARD_POLL_SCRIPT, /storage-count/);
  assert.match(DASHBOARD_POLL_SCRIPT, /menu-premium-weight/);
  assert.match(DASHBOARD_POLL_SCRIPT, /bag-weight/);
  assert.match(DASHBOARD_POLL_SCRIPT, /bag-summary/);
  assert.match(DASHBOARD_POLL_SCRIPT, /ช่อง\(\?:ที่ใช้\)\?/);
  assert.match(DASHBOARD_POLL_SCRIPT, /minimap-coords/);
  assert.match(DASHBOARD_POLL_SCRIPT, /minimap-channel/);
  assert.match(DASHBOARD_POLL_SCRIPT, /revive-here-button/);
  assert.match(DASHBOARD_POLL_SCRIPT, /revive-button/);
  assert.doesNotMatch(DASHBOARD_POLL_SCRIPT, /click\(|dispatchEvent|sendPacket|socket/);
});

test('normalization rejects absent, malformed, and future samples', () => {
  assert.equal(normalizeDashboardData(null), null);
  assert.equal(normalizeDashboardData({ sampledAt: 'invalid' }), null);
  assert.equal(normalizeDashboardData({ sampledAt: new Date(Date.now() + 120_000).toISOString() }), null);
  const value = normalizeDashboardData({ sampledAt: new Date().toISOString(), storage: -1, storageMax: 50, weight: 12.5, bagCount: 3,
    bagMax: 300, location: { mapName: 'Forest', mapKey: 'forest', x: 12.5, y: 33, channel: 4, channelType: 'pk' } });
  assert.equal(value.storage, null);
  assert.equal(value.storageMax, 50);
  assert.equal(value.weight, 12.5);
  assert.equal(value.bagCount, 3);
  assert.equal(value.bagMax, 300);
  assert.deepEqual(value.location, { mapName: 'Forest', mapKey: 'forest', x: 12.5, y: 33, channel: 4, channelType: 'pk' });
  assert.equal(normalizeDashboardData({ sampledAt: new Date().toISOString(), location: { mapName: 'Forest', x: 101, y: 10 } }).location, null);
});

test('death counter increments once per death, persists its latch across reload, and resets only after positive HP', () => {
  const firstDeath = updateDeathRecord(null, { dead: true, hp: 0 }, new Date('2026-12-12T01:00:00.000Z'));
  assert.equal(firstDeath.count, 1);
  assert.equal(firstDeath.latched, true);
  assert.equal(firstDeath.observed, true);
  const repeated = updateDeathRecord(JSON.parse(JSON.stringify(firstDeath)), { dead: true, hp: 0 });
  assert.equal(repeated.count, 1);
  const alive = updateDeathRecord(repeated, { dead: false, hp: 40 });
  assert.equal(alive.latched, false);
  const secondDeath = updateDeathRecord(alive, { dead: true, hp: 0 }, new Date('2026-12-12T02:00:00.000Z'));
  assert.equal(secondDeath.count, 2);
  assert.equal(secondDeath.log.length, 2);
});
