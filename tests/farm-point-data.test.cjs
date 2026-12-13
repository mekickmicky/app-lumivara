const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { normalizeFarmPoint, storedFarmPoint } = require('../desktop/farm-point-data.cjs');
const { writeProfileStore, readProfileStore } = require('../desktop/profile-store.cjs');
const { normalizeBuffConfig } = require('../desktop/buff-controller.cjs');

test('normalizes game-read point with extension map/channel conventions', async () => {
  const point = await normalizeFarmPoint({
    mapKey: 'field', mapName: 'Verdant Forest', x: '12.5', y: '83',
    channel: 13, channelType: 'pk', observedAt: '2026-11-26T00:00:00.000Z',
  }, 'game-read');
  assert.deepEqual({ ...point, savedAt: undefined }, {
    mapKey: 'field', mapName: 'Verdant Forest', x: 12.5, y: 83,
    channel: 13, channelType: 'pk', source: 'game-read',
    observedAt: '2026-11-26T00:00:00.000Z', savedAt: undefined,
  });
  assert.ok(Number.isFinite(Date.parse(point.savedAt)));
});

test('rejects absent, out-of-range and malformed Farm Point fields', async () => {
  await assert.rejects(normalizeFarmPoint(null), /ตำแหน่ง/);
  await assert.rejects(normalizeFarmPoint({ mapKey: 'field', mapName: 'Verdant Forest', x: 101, y: 2 }), /0–100/);
  await assert.rejects(normalizeFarmPoint({ mapKey: 'field', mapName: 'Verdant Forest', x: 2, y: 2, channel: 0 }), /Channel/);
  await assert.rejects(normalizeFarmPoint({ mapKey: 'field', mapName: 'Verdant Forest', x: 2, y: 2, channelType: 'other' }), /ประเภท Channel/);
});

test('account Farm Points stay isolated and restore from the persistent profile store', async () => {
  const accountA = { id: 'A', automation: {} };
  const accountB = { id: 'B', automation: {} };
  accountA.automation.farmPoint = await normalizeFarmPoint({
    mapKey: 'field', mapName: 'Verdant Forest', x: 11, y: 12, channel: 3,
  }, 'game-read');
  accountA.automation.buffConfig = normalizeBuffConfig({ seconds: 45, characterRotationEnabled: true, characterIndex: 2 });
  accountB.automation.buffConfig = normalizeBuffConfig({ seconds: 75, screenSaverEnabled: true });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lumivara-profile-test-'));
  const filePath = path.join(directory, 'accounts.json');
  try {
    await writeProfileStore(filePath, [accountA, accountB]);
    const [restoredA, restoredB] = await readProfileStore(filePath);
    const storedAt = restoredA.automation.farmPoint.savedAt;
    restoredA.automation.farmPoint = await storedFarmPoint(restoredA);
    assert.equal(restoredA.id, 'A');
    assert.equal(restoredA.automation.farmPoint.x, 11);
    assert.equal(restoredA.automation.farmPoint.source, 'game-read');
    assert.equal(restoredA.automation.farmPoint.savedAt, storedAt);
    assert.equal(restoredB.automation.farmPoint, undefined);
    assert.equal(restoredA.automation.buffConfig.seconds, 45);
    assert.equal(restoredA.automation.buffConfig.characterIndex, 2);
    assert.equal(restoredB.automation.buffConfig.seconds, 75);
    restoredB.automation.farmPoint = await normalizeFarmPoint({
      mapKey: 'snow', mapName: 'Frostveil Pass', x: 80, y: 42,
    }, 'manual');
    await writeProfileStore(filePath, [restoredA, restoredB]);
    const [afterRestartA, afterRestartB] = await readProfileStore(filePath);
    assert.equal(afterRestartA.automation.farmPoint.mapKey, 'field');
    assert.equal(afterRestartB.automation.farmPoint.mapKey, 'snow');
    assert.equal(afterRestartB.automation.farmPoint.source, 'manual');
    assert.equal(afterRestartA.automation.buffConfig.seconds, 45);
    assert.equal(afterRestartB.automation.buffConfig.seconds, 75);
    assert.notEqual(afterRestartA.automation.buffConfig.characterIndex, afterRestartB.automation.buffConfig.characterIndex);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
