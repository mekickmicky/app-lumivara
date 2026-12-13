const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { normalizeSharedFarmPresets, applyFarmPreset, readSharedFarmPresets, writeSharedFarmPresets } = require('../desktop/farm-presets-store.cjs');

const point = { mapKey: 'prontera', mapName: 'Prontera', x: 12, y: 34, channel: 1, channelType: 'normal' };
const normalizePoint = async (value, source) => ({ ...value, source, savedAt: new Date().toISOString() });

test('shared farm presets preserve distinct ID collisions and dedupe identical legacy records', async () => {
  const result = await normalizeSharedFarmPresets([
    { id: 'same-id', name: 'Town', point, farmConfig: { rangeEnabled: true, rangeRadius: 500 } },
    { id: 'same-id', name: 'Town', point: { ...point, savedAt: 'earlier' }, farmConfig: { rangeEnabled: true, rangeRadius: 500 } },
    { id: 'same-id', name: 'Other', point: { ...point, x: 13 }, farmConfig: { rangeEnabled: false, rangeRadius: 300 } },
  ], normalizePoint);

  assert.equal(result.length, 2);
  assert.equal(result[0].id, 'same-id');
  assert.notEqual(result[1].id, 'same-id');
  assert.deepEqual(result[0].farmConfig, { rangeEnabled: true, rangeRadius: 500 });
});

test('shared farm preset normalization rejects invalid newly submitted presets in strict mode', async () => {
  await assert.rejects(
    normalizeSharedFarmPresets([{ id: 'bad', name: 'Broken', point, farmConfig: { rangeRadius: 55 } }], normalizePoint, { strict: true }),
    /invalid/,
  );
});

test('applying a shared farm preset changes only the selected account point and range settings', () => {
  const accountAutomation = { farmPoint: { ...point, x: 4 }, farmConfig: { rangeEnabled: false, rangeRadius: 300, dashEnabled: true, canvasDisabled: true } };
  const otherAccountAutomation = { farmPoint: { ...point, x: 20 }, farmConfig: { rangeEnabled: false, rangeRadius: 400 } };
  const preset = { id: 'shared', point: { ...point, x: 80 }, farmConfig: { rangeEnabled: true, rangeRadius: 650 } };
  const applied = applyFarmPreset(accountAutomation, [preset], 'shared');

  assert.equal(applied.farmPoint.x, 80);
  assert.deepEqual(applied.farmConfig, { rangeEnabled: true, rangeRadius: 650, dashEnabled: true, canvasDisabled: true });
  assert.equal(accountAutomation.farmPoint.x, 4);
  assert.equal(otherAccountAutomation.farmPoint.x, 20);
  assert.equal(otherAccountAutomation.farmConfig.rangeRadius, 400);
  assert.throws(() => applyFarmPreset({}, [preset], 'missing'), /not-found/);
});

test('shared farm presets persist across store reloads and retain legacy entries during migration', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lumivara-farm-presets-'));
  const filePath = path.join(directory, 'farm-presets.json');
  try {
    const legacy = [{ id: 'old', name: 'Legacy', point, farmConfig: { rangeEnabled: false, rangeRadius: 300 } }];
    const existing = [{ id: 'current', name: 'Current', point: { ...point, x: 10 }, farmConfig: { rangeEnabled: true, rangeRadius: 500 } }];
    const migration = await normalizeSharedFarmPresets([...existing, ...legacy], normalizePoint);
    await writeSharedFarmPresets(filePath, migration);
    const reloaded = await readSharedFarmPresets(filePath);
    assert.deepEqual(reloaded.map((item) => item.id), ['current', 'old']);
    assert.equal(reloaded[1].farmConfig.rangeEnabled, false);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
