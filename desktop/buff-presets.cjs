async function normalizeBuffPresets(rawPresets, normalizePoint) {
  if (!Array.isArray(rawPresets)) throw new Error('buff-presets-invalid');
  if (rawPresets.length > 50) throw new Error('too-many-buff-presets');
  if (typeof normalizePoint !== 'function') throw new TypeError('normalizePoint is required');
  const ids = new Set();
  const names = new Set();
  const result = [];
  for (const raw of rawPresets) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('buff-preset-invalid');
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!id || id.length > 100 || ids.has(id)) throw new Error('buff-preset-id-invalid');
    if (!name || name.length > 40) throw new Error('buff-preset-name-invalid');
    const normalizedName = name.toLocaleLowerCase();
    if (names.has(normalizedName)) throw new Error('buff-preset-name-duplicate');
    const anchorTolerance = Number(raw.anchorTolerance);
    if (!Number.isInteger(anchorTolerance) || anchorTolerance < 0 || anchorTolerance > 20) throw new Error('buff-preset-tolerance-invalid');
    const point = await normalizePoint(raw.point, raw.point?.source === 'game-read' ? 'game-read' : 'manual');
    ids.add(id);
    names.add(normalizedName);
    result.push({ id, name, point, anchorTolerance });
  }
  return result;
}

async function applyBuffPreset(automation, id, normalizePoint) {
  const presets = await normalizeBuffPresets(Array.isArray(automation?.buffPresets) ? automation.buffPresets : [], normalizePoint);
  const preset = presets.find((item) => item.id === id);
  if (!preset) throw new Error('buff-preset-not-found');
  return {
    buffPoint: preset.point,
    buffConfig: {
      ...(automation?.buffConfig || {}),
      farmAnchorTolerance: preset.anchorTolerance,
    },
    preset,
  };
}

module.exports = { normalizeBuffPresets, applyBuffPreset };
