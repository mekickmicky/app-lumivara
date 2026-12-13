const DASHBOARD_POLL_SCRIPT = `(() => {
  const text = (id) => document.getElementById(id)?.textContent?.trim() || '';
  const storageWindow = document.getElementById('storage-window') || document.querySelector('[data-window="storage-window"]');
  const storageStyle = storageWindow ? getComputedStyle(storageWindow) : null;
  const storageVisible = !!(storageWindow && !storageWindow.hidden && !storageWindow.hasAttribute('hidden')
    && storageWindow.getAttribute('aria-hidden') !== 'true' && storageStyle.display !== 'none' && storageStyle.visibility !== 'hidden');
  const storageText = storageVisible ? text('storage-count') : '';
  const storage = storageText.match(/([\\d,]+)\\s*\\/\\s*([\\d,]+)/);
  const storageSolo = storageText.match(/^\\s*([\\d,]+)/);
  const storageCurrent = storage ? Number(storage[1].replace(/,/g, ''))
    : (storageSolo ? Number(storageSolo[1].replace(/,/g, '')) : null);
  const weightBadge = document.getElementById('bag-weight-badge')?.textContent || '';
  const weight = (weightBadge.match(/(\\d+(?:\\.\\d+)?)\\s*%/)
    || text('menu-premium-weight').match(/(\\d+(?:\\.\\d+)?)\\s*%/));
  const hp = text('mm-val-hp').match(/^([\\d,]+(?:\\.\\d+)?)\\s*\\//);
  const hpValue = hp ? Number(hp[1].replace(/,/g, '')) : null;
  const revive = document.getElementById('revive-here-button') || document.getElementById('revive-button');
  const rect = revive?.getBoundingClientRect();
  const style = revive ? getComputedStyle(revive) : null;
  const reviveVisible = !!(revive && !revive.hidden && revive.getAttribute('aria-hidden') !== 'true'
    && rect && rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden');
  const bagSpaceText = document.getElementById('bag-weight')?.getAttribute('title')
    || document.getElementById('bag-summary')?.textContent || '';
  const bagSpace = bagSpaceText.match(/(?:ช่อง(?:ที่ใช้)?|slots?)\\s*:?\\s*([\\d,]+)\\s*\\/\\s*([\\d,]+)/i);
  const map = document.querySelector('.minimap-name');
  const saveMap = document.querySelector('.bs-map');
  const mapName = map?.textContent?.trim() || saveMap?.textContent?.trim() || null;
  const mapTip = map?.getAttribute('data-tip') || saveMap?.getAttribute('data-area') || null;
  const rawMapKey = map?.getAttribute('data-area') || saveMap?.getAttribute('data-area') || mapTip;
  const coordsText = document.querySelector('.minimap-coords')?.textContent?.trim() || '';
  const coords = coordsText.match(/^\\s*(-?\\d+(?:\\.\\d+)?)\\s*,\\s*(-?\\d+(?:\\.\\d+)?)\\s*$/);
  const x = coords ? Number(coords[1]) : null;
  const y = coords ? Number(coords[2]) : null;
  let channel = null; let channelType = 'normal';
  for (const selector of ['#minimap-channel .channel-badge', '#minimap-channel .ch-channel', '.ch-channel', '#minimap-channel']) {
    for (const element of document.querySelectorAll(selector)) {
      if (element.hidden || element.getAttribute('aria-hidden') === 'true') continue;
      const value = [element.textContent, element.getAttribute('aria-label'), element.getAttribute('title')].join(' ');
      const match = value.match(/(?:\\bPK(?:\\s*[·.-]?\\s*CH)?|\\b(?:CH|Channel)|ช่องที่|แชแนล)\\s*[:#-]?\\s*(\\d+)/i);
      if (!match) continue;
      const number = Number(match[1]);
      if (!Number.isSafeInteger(number) || number <= 0) continue;
      const contextText = element.closest('#minimap-channel')?.textContent || '';
      channel = number;
      channelType = /\\bPK\\b/i.test(value) || /\\bPK\\b/i.test(contextText)
        || element.classList.contains('channel-pk') || Boolean(element.closest('.channel-pk')) ? 'pk' : 'normal';
      break;
    }
    if (channel !== null) break;
  }
  return { storage: storageCurrent,
    storageMax: storage ? Number(storage[2].replace(/,/g, '')) : null,
    weight: weight ? Number(weight[1]) : null,
    bagCount: bagSpace ? Number(bagSpace[1].replace(/,/g, '')) : null,
    bagMax: bagSpace ? Number(bagSpace[2].replace(/,/g, '')) : null, hp: hpValue,
    dead: hpValue === 0 && reviveVisible,
    location: mapName && coords && [x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)
      ? { mapName, mapTip, mapKey: rawMapKey && rawMapKey !== '-' ? rawMapKey : mapName, x, y, channel, channelType } : null,
    sampledAt: new Date().toISOString() };
})()`;

function normalizeDashboardData(data, now = Date.now()) {
  if (!data || typeof data !== 'object') return null;
  const sampledAt = Date.parse(data.sampledAt);
  if (!Number.isFinite(sampledAt) || sampledAt > now + 60_000) return null;
  const numericOrNull = (value) => Number.isFinite(value) && value >= 0 ? value : null;
  return {
    storage: numericOrNull(data.storage), storageMax: numericOrNull(data.storageMax),
    weight: numericOrNull(data.weight), bagCount: numericOrNull(data.bagCount), bagMax: numericOrNull(data.bagMax),
    hp: numericOrNull(data.hp), dead: data.dead === true,
    location: data.location && typeof data.location.mapName === 'string'
      && Number.isFinite(data.location.x) && data.location.x >= 0 && data.location.x <= 100
      && Number.isFinite(data.location.y) && data.location.y >= 0 && data.location.y <= 100
      ? { mapName: data.location.mapName, mapKey: typeof data.location.mapKey === 'string' ? data.location.mapKey : data.location.mapName,
        x: data.location.x, y: data.location.y,
        channel: Number.isSafeInteger(data.location.channel) && data.location.channel > 0 ? data.location.channel : null,
        channelType: data.location.channelType === 'pk' ? 'pk' : 'normal' } : null,
    sampledAt: new Date(sampledAt).toISOString(),
  };
}

function updateDeathRecord(record, data, now = new Date()) {
  const current = record && typeof record === 'object' ? record : { count: 0, observed: false, latched: false, log: [] };
  const next = { count: Number.isInteger(current.count) && current.count >= 0 ? current.count : 0,
    observed: current.observed === true, latched: current.latched === true,
    log: Array.isArray(current.log) ? current.log.filter((row) => typeof row === 'string').slice(0, 50) : [] };
  if (!data) return next;
  if (data.dead || (Number.isFinite(data.hp) && data.hp > 0)) next.observed = true;
  if (data.dead && !next.latched) {
    next.count += 1;
    next.log.unshift(`${now.toISOString()} · ตาย ${next.count}`);
    next.log = next.log.slice(0, 50);
    next.latched = true;
  } else if (!data.dead && Number.isFinite(data.hp) && data.hp > 0) next.latched = false;
  return next;
}

module.exports = { DASHBOARD_POLL_SCRIPT, normalizeDashboardData, updateDeathRecord };
