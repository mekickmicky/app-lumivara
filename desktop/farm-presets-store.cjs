const { randomUUID } = require('node:crypto');

// Dashboard selection value meaning "use this account's own saved farm point" instead of a shared preset.
const ACCOUNT_FARM_POINT_ID = '__account__';
const fs = require('node:fs/promises');
const path = require('node:path');

async function normalizeSharedFarmPresets(items, normalizePoint, { strict = false } = {}) {
  const normalized = [];
  const ids = new Map();
  const signatures = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object' || !item.point) {
      if (strict) throw new Error('farm-preset-invalid');
      continue;
    }
    try {
      const point = await normalizePoint(item.point, item.point?.source === 'game-read' ? 'game-read' : 'manual');
      const config = item.farmConfig || {};
      const radius = Number(config.rangeRadius ?? 300);
      if (!Number.isSafeInteger(radius) || radius < 50 || radius > 2000 || radius % 10 !== 0) throw new Error('farm-radius-invalid');
      const name = String(item.name || 'Preset').trim().slice(0, 40) || 'Preset';
      const farmConfig = { rangeEnabled: config.rangeEnabled === true, rangeRadius: radius };
      const signature = JSON.stringify({ name, point: { ...point, savedAt: undefined, observedAt: undefined }, farmConfig });
      if (signatures.has(signature)) continue;
      signatures.add(signature);
      let id = String(item.id || randomUUID()).slice(0, 100);
      if (ids.has(id) && ids.get(id) !== signature) id = `import-${randomUUID()}`;
      ids.set(id, signature);
      normalized.push({ id, name, point, farmConfig });
    } catch (error) { if (strict) throw error; /* Skip malformed legacy entries while retaining others. */ }
  }
  return normalized;
}

function applyFarmPreset(automation, presets, id) {
  const preset = presets.find((item) => item.id === id);
  if (!preset) throw new Error('farm-preset-not-found');
  return {
    ...(automation || {}),
    farmPoint: { ...preset.point },
    farmConfig: { ...(automation?.farmConfig || {}), ...preset.farmConfig },
  };
}

async function readSharedFarmPresets(filePath, fileSystem = fs) {
  const parsed = JSON.parse(await fileSystem.readFile(filePath, 'utf8'));
  if (!Array.isArray(parsed.presets)) throw new Error('farm-preset-store-invalid');
  return parsed.presets;
}

async function writeSharedFarmPresets(filePath, presets, fileSystem = fs) {
  const tempPath = `${filePath}.tmp`;
  await fileSystem.mkdir(path.dirname(filePath), { recursive: true });
  await fileSystem.writeFile(tempPath, JSON.stringify({ version: 1, presets }, null, 2), { mode: 0o600 });
  await fileSystem.rename(tempPath, filePath);
}

module.exports = { ACCOUNT_FARM_POINT_ID, normalizeSharedFarmPresets, applyFarmPreset, readSharedFarmPresets, writeSharedFarmPresets };
