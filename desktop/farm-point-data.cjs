let mapCatalog;

async function resolveMapKey(rawKey, mapName) {
  mapCatalog ||= import('../src/domain/map-catalog.mjs');
  return (await mapCatalog).resolveFarmMapKey(rawKey, mapName);
}

async function normalizeFarmPoint(raw, source = 'manual') {
  if (!raw || typeof raw !== 'object') throw new Error('ตำแหน่งจุดฟาร์มไม่ถูกต้อง');
  const mapName = typeof raw.mapName === 'string' ? raw.mapName.trim().slice(0, 80) : '';
  const rawMapKey = typeof raw.mapKey === 'string' ? raw.mapKey.trim().slice(0, 80) : '';
  const mapKey = await resolveMapKey(rawMapKey || mapName, mapName);
  if (!mapKey || !mapName) throw new Error('กรุณาระบุ Map ฟาร์ม');
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (![x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)) {
    throw new Error('พิกัด X และ Y ต้องอยู่ระหว่าง 0–100');
  }
  const channel = raw.channel === null || raw.channel === undefined || raw.channel === ''
    ? null : Number(raw.channel);
  if (channel !== null && (!Number.isSafeInteger(channel) || channel <= 0)) {
    throw new Error('Channel ต้องเป็นจำนวนเต็มบวก');
  }
  if (!['normal', 'pk'].includes(raw.channelType || 'normal')) throw new Error('ประเภท Channel ไม่ถูกต้อง');
  const observedAt = typeof raw.observedAt === 'string' ? raw.observedAt : null;
  return {
    mapKey, mapName, x, y, channel,
    channelType: raw.channelType === 'pk' ? 'pk' : 'normal',
    source: source === 'game-read' ? 'game-read' : 'manual',
    observedAt,
    savedAt: new Date().toISOString(),
  };
}

async function storedFarmPoint(profile) {
  const point = profile?.automation?.farmPoint;
  if (!point || typeof point !== 'object') return null;
  try {
    const normalized = await normalizeFarmPoint(point, point.source === 'game-read' ? 'game-read' : 'manual');
    normalized.savedAt = typeof point.savedAt === 'string' && Number.isFinite(Date.parse(point.savedAt))
      ? point.savedAt : normalized.savedAt;
    return normalized;
  } catch {
    return null;
  }
}

module.exports = { normalizeFarmPoint, storedFarmPoint };
