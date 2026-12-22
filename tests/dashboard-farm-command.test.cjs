const test = require('node:test');
const assert = require('node:assert/strict');
const { executeDashboardFarmCommand } = require('../desktop/dashboard-farm-command.cjs');

const sharedPreset = {
  id: 'shared-a', name: 'North Field',
  point: { mapKey: 'field', mapName: 'Field', x: 70, y: 30, channel: 2, channelType: 'normal' },
  farmConfig: { rangeEnabled: true, rangeRadius: 650 },
};

function command(overrides = {}) {
  const profile = { id: 'account-a', automation: { farmPoint: { mapKey: 'old', x: 1, y: 1 }, farmConfig: { rangeEnabled: false, rangeRadius: 300, dashEnabled: true, canvasDisabled: true } } };
  const other = { id: 'account-b', automation: { farmPoint: { mapKey: 'safe', x: 3, y: 4 }, farmConfig: { rangeEnabled: false, rangeRadius: 400 } } };
  const records = { persisted: [], executions: [] };
  const options = {
    sender: 'main', mainWindowWebContents: 'main', profiles: [profile, other], presets: [sharedPreset], accountId: 'account-a', presetId: 'shared-a',
    inFlight: new Set(), gameReady: true, maintenanceActive: false, buffActive: false, farmStopping: false, farmRunning: false,
    persist: async (target, automation) => { target.automation = automation; records.persisted.push({ ...automation }); },
    execute: async (target, automation, wasRunning) => { records.executions.push({ target: target.id, automation, wasRunning }); return { success: true, autoFarm: { enabled: true, phase: 'STARTING' } }; },
    ...overrides,
  };
  return { options, profile, other, records };
}

test('dashboard command resolves trusted shared preset and changes only the addressed account', async () => {
  const { options, profile, other, records } = command();
  const result = await executeDashboardFarmCommand(options);

  assert.equal(result.success, true);
  assert.equal(result.reason, 'farm-return-started');
  assert.deepEqual(profile.automation.farmPoint, sharedPreset.point);
  assert.deepEqual(profile.automation.farmConfig, { rangeEnabled: true, rangeRadius: 650, dashEnabled: true, canvasDisabled: true });
  assert.deepEqual(other.automation.farmPoint, { mapKey: 'safe', x: 3, y: 4 });
  assert.equal(records.executions[0].target, 'account-a');
  assert.equal(records.executions[0].wasRunning, false);
  assert.equal(options.inFlight.size, 0);
});

test('dashboard command rejects non-window callers, unready accounts, maintenance, Buff, and missing presets without mutation', async () => {
  for (const [overrides, reason] of [
    [{ sender: 'drawer' }, 'unauthorized-dashboard-command'],
    [{ gameReady: false }, 'game-page-not-ready'],
    [{ maintenanceActive: true }, 'dashboard-maintenance-active'],
    [{ buffActive: true }, 'buff-controller-active'],
    [{ presetId: 'forged' }, 'farm-preset-not-found'],
  ]) {
    const { options, profile, records } = command(overrides);
    const before = JSON.stringify(profile.automation);
    const result = await executeDashboardFarmCommand(options);
    assert.equal(result.success, false);
    assert.equal(result.reason, reason);
    assert.equal(JSON.stringify(profile.automation), before);
    assert.equal(records.persisted.length, 0);
    assert.equal(records.executions.length, 0);
  }
});

test('dashboard command updates an active farm controller and rejects duplicate in-flight commands', async () => {
  const { options, records } = command({ farmRunning: true });
  let release;
  options.execute = async (target, automation, wasRunning) => {
    records.executions.push({ target: target.id, automation, wasRunning });
    await new Promise((resolve) => { release = resolve; });
    return { success: true };
  };
  const pending = executeDashboardFarmCommand(options);
  await new Promise((resolve) => setImmediate(resolve));
  const duplicate = await executeDashboardFarmCommand(options);
  assert.equal(duplicate.reason, 'dashboard-command-in-progress');
  release();
  const result = await pending;
  assert.equal(result.reason, 'farm-return-updated');
  assert.equal(records.executions[0].wasRunning, true);
});

test('dashboard command restores prior account settings when controller rejects the command', async () => {
  const { options, profile, records } = command({
    execute: async () => ({ success: false, reason: 'bridge-unavailable' }),
  });
  const before = { ...profile.automation, farmPoint: { ...profile.automation.farmPoint }, farmConfig: { ...profile.automation.farmConfig } };
  const result = await executeDashboardFarmCommand(options);
  assert.equal(result.success, false);
  assert.equal(result.reason, 'bridge-unavailable');
  assert.deepEqual(profile.automation, before);
  assert.deepEqual(records.persisted[1], before);
  assert.equal(options.inFlight.size, 0);
});

test('dashboard command with the account point walks to the saved point without overwriting it', async () => {
  const { ACCOUNT_FARM_POINT_ID } = require('../desktop/farm-presets-store.cjs');
  const { options, profile, records } = command({ presetId: ACCOUNT_FARM_POINT_ID });
  const before = JSON.parse(JSON.stringify(profile.automation));
  const result = await executeDashboardFarmCommand(options);
  assert.equal(result.success, true);
  assert.equal(result.presetName, 'จุดของบัญชี');
  assert.deepEqual(profile.automation, before);
  assert.deepEqual(records.executions[0].automation.farmPoint, { mapKey: 'old', x: 1, y: 1 });
});

test('dashboard command with the account point fails when the account has no saved point', async () => {
  const { ACCOUNT_FARM_POINT_ID } = require('../desktop/farm-presets-store.cjs');
  const { options, profile, records } = command({ presetId: ACCOUNT_FARM_POINT_ID });
  delete profile.automation.farmPoint;
  const result = await executeDashboardFarmCommand(options);
  assert.equal(result.success, false);
  assert.equal(result.reason, 'account-farm-point-missing');
  assert.equal(records.executions.length, 0);
});
