const test = require('node:test');
const assert = require('node:assert/strict');

test('dashboard values mark 60 percent yellow and 80 percent red', async () => {
  const { dashboardWarning } = await import('../desktop/renderer/dashboard-warning.mjs');
  assert.equal(dashboardWarning(59.99), '');
  assert.equal(dashboardWarning(60), ' warning');
  assert.equal(dashboardWarning(79.99), ' warning');
  assert.equal(dashboardWarning(80), ' danger');
  assert.equal(dashboardWarning(null), '');
  assert.equal(dashboardWarning(Number.NaN), '');
});
