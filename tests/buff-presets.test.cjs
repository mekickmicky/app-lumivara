const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { normalizeBuffPresets, applyBuffPreset } = require('../desktop/buff-presets.cjs');
const { normalizeFarmPoint } = require('../desktop/farm-point-data.cjs');
const { writeProfileStore, readProfileStore } = require('../desktop/profile-store.cjs');

const point = (x = 12, y = 30) => ({ mapKey: 'field', mapName: 'Verdant Forest', x, y, channel: 4, channelType: 'pk', source: 'game-read' });
const preset = (overrides = {}) => ({ id: 'buff-id-1', name: 'Town Buff', point: point(), anchorTolerance: 5, ...overrides });

test('normalizes per-account Buff presets with a point and bounded point-scoped tolerance', async () => {
  const result = await normalizeBuffPresets([preset()], normalizeFarmPoint);
  assert.equal(result.length, 1);
  assert.deepEqual({ ...result[0].point, savedAt: undefined }, {
    mapKey: 'field', mapName: 'Verdant Forest', x: 12, y: 30, channel: 4, channelType: 'pk',
    source: 'game-read', observedAt: null, savedAt: undefined,
  });
  assert.equal(result[0].anchorTolerance, 5);
  await assert.rejects(normalizeBuffPresets(Array.from({ length: 51 }, (_, index) => preset({ id: `id-${index}` })), normalizeFarmPoint), /too-many-buff-presets/);
  await assert.rejects(normalizeBuffPresets([preset({ id: '' })], normalizeFarmPoint), /buff-preset-id-invalid/);
  await assert.rejects(normalizeBuffPresets([preset(), preset({ name: 'other' })].map((item) => ({ ...item, id: 'same-id' })), normalizeFarmPoint), /buff-preset-id-invalid/);
  await assert.rejects(normalizeBuffPresets([preset({ name: ' ' })], normalizeFarmPoint), /buff-preset-name-invalid/);
  await assert.rejects(normalizeBuffPresets([preset({ name: 'n'.repeat(41) })], normalizeFarmPoint), /buff-preset-name-invalid/);
  await assert.rejects(normalizeBuffPresets([preset(), preset({ id: 'other', name: 'town buff' })], normalizeFarmPoint), /buff-preset-name-duplicate/);
  await assert.rejects(normalizeBuffPresets([preset({ anchorTolerance: 21 })], normalizeFarmPoint), /buff-preset-tolerance-invalid/);
  await assert.rejects(normalizeBuffPresets([preset({ point: point(101) })], normalizeFarmPoint), /0–100/);
  await assert.rejects(normalizeBuffPresets({}, normalizeFarmPoint), /buff-presets-invalid/);
});

test('applying a Buff preset changes only buffPoint and Buff anchor tolerance', async () => {
  const automationA = {
    farmPoint: { mapKey: 'snow', mapName: 'Frostveil Pass', x: 80, y: 42 },
    farmConfig: { rangeEnabled: true, rangeRadius: 400 },
    farmPresets: [{ id: 'farm-1' }],
    buffPoint: point(1, 2),
    buffConfig: { farmAnchorTolerance: 2, characterRotationEnabled: true, seconds: 75 },
    buffPresets: [preset()],
  };
  const automationB = { buffPresets: [preset({ id: 'b-preset', point: point(40, 50) })], buffPoint: point(9, 9) };
  const applied = await applyBuffPreset(automationA, 'buff-id-1', normalizeFarmPoint);
  automationA.buffPoint = applied.buffPoint;
  automationA.buffConfig = applied.buffConfig;
  assert.equal(automationA.buffPoint.x, 12);
  assert.equal(automationA.buffPoint.channelType, 'pk');
  assert.equal(automationA.buffConfig.farmAnchorTolerance, 5);
  assert.equal(automationA.buffConfig.characterRotationEnabled, true);
  assert.equal(automationA.buffConfig.seconds, 75);
  assert.equal(automationA.farmPoint.x, 80);
  assert.equal(automationA.farmConfig.rangeRadius, 400);
  assert.deepEqual(automationA.farmPresets, [{ id: 'farm-1' }]);
  assert.equal(automationB.buffPoint.x, 9);
  assert.equal(automationB.buffPresets[0].point.x, 40);
  await assert.rejects(applyBuffPreset(automationA, 'missing', normalizeFarmPoint), /buff-preset-not-found/);
});

test('Buff presets persist per account without changing legacy Farm-only profiles', async () => {
  const accountA = { id: 'A', name: 'account-1', automation: { farmPoint: { mapKey: 'snow' }, buffPoint: point(), buffPresets: [preset()] } };
  const accountB = { id: 'B', name: 'account-2', automation: { farmPoint: { mapKey: 'field' } } };
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lumivara-buff-preset-test-'));
  const filePath = path.join(directory, 'accounts.json');
  try {
    await writeProfileStore(filePath, [accountA, accountB]);
    const [restoredA, restoredB] = await readProfileStore(filePath);
    assert.equal(restoredA.automation.buffPresets[0].name, 'Town Buff');
    assert.equal(restoredA.automation.buffPoint.x, 12);
    assert.equal(restoredA.automation.farmPoint.mapKey, 'snow');
    assert.equal(restoredB.automation.buffPresets, undefined);
    assert.equal(restoredB.automation.farmPoint.mapKey, 'field');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
