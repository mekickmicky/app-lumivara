const DASHBOARD_POLL_SCRIPT = `(() => {
  const text = (id) => document.getElementById(id)?.textContent?.trim() || '';
  const farmMeterSection = document.getElementById('farm-meter');
  const farmMeter = farmMeterSection ? (() => {
    const value = (key) => farmMeterSection.querySelector('[data-k="' + key + '"]')?.textContent?.trim() || null;
    return { running: farmMeterSection.classList.contains('running'), time: value('time'), silverTotal: value('silverTotal'),
      silverRate: value('silverRate'), expLabel: value('expLabel'), expTotal: value('expTotal'), expShare: value('expShare'),
      expRate: value('expRate'), dpsTotal: value('dpsTotal'), dpsRate: value('dpsRate'), killsTotal: value('killsTotal'),
      killsRate: value('killsRate'), job: value('job'), eta: value('eta'), recent: value('recent'), best: value('best'), crit: value('crit') };
  })() : null;
  const statusPanel = document.getElementById('status-derived');
  const statusDerived = statusPanel ? [...statusPanel.querySelectorAll('[data-stat]')].slice(0, 80).map((row) => ({
    key: row.getAttribute('data-stat') || '',
    label: row.querySelector('span')?.textContent?.trim() || null,
    value: row.querySelector('b')?.textContent?.trim() || null,
    tip: row.getAttribute('data-tip')?.trim() || null,
  })) : null;
  const storageWindow = document.getElementById('storage-window') || document.querySelector('[data-window="storage-window"]');
  const storageStyle = storageWindow ? getComputedStyle(storageWindow) : null;
  const storageVisible = !!(storageWindow && !storageWindow.hidden && !storageWindow.hasAttribute('hidden')
    && storageWindow.getAttribute('aria-hidden') !== 'true' && storageStyle.display !== 'none' && storageStyle.visibility !== 'hidden');
  const storageText = storageVisible ? text('storage-count') : '';
  const storage = storageText.match(/([\\d,]+)\\s*\\/\\s*([\\d,]+)/);
  const storageSolo = storageText.match(/^\\s*([\\d,]+)/);
  const storageCurrent = storage ? Number(storage[1].replace(/,/g, ''))
    : (storageSolo ? Number(storageSolo[1].replace(/,/g, '')) : null);
  const deathWindow = document.getElementById('death-window');
  const isVisible = (element) => { const rect = element?.getBoundingClientRect(); const style = element ? getComputedStyle(element) : null;
    return !!(element && !element.hidden && !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true'
      && rect?.width > 0 && rect?.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'); };
  const deathPkLog = document.getElementById('death-pk-log');
  const deathPkLogText = () => {
    if (!isVisible(deathPkLog) || deathPkLog.matches('button,[role="button"]')) return '';
    const clone = deathPkLog.cloneNode(true);
    clone.querySelectorAll('button,[role="button"]').forEach((button) => button.remove());
    return (clone.innerText || clone.textContent || '').replace(/\\s+/g, ' ').trim();
  };
  const playerName = text('mm-player-name');
  const className = text('mm-player-class');
  const deathCauseElement = document.getElementById('death-cause');
  const deathCause = deathCauseElement && isVisible(deathWindow) ? [deathCauseElement.querySelector('strong')?.textContent?.trim(), deathCauseElement.querySelector('b')?.textContent?.trim()]
    .filter(Boolean).join(' · ') || (deathCauseElement.innerText || deathCauseElement.textContent || '').replace(/\\s+/g, ' ').trim() : '';
  const deathKiller = isVisible(deathWindow) ? deathCauseElement?.querySelector('strong')?.textContent?.trim() || '' : '';
  // Save Mode may cover/hide the death window while its DOM is already filled in.
  // Read it without the visibility check as a fallback (used only while dead).
  const deathCauseHidden = deathCauseElement ? ([deathCauseElement.querySelector('strong')?.textContent?.trim(), deathCauseElement.querySelector('b')?.textContent?.trim()]
    .filter(Boolean).join(' · ') || (deathCauseElement.textContent || '').replace(/\\s+/g, ' ').trim()) : '';
  const deathKillerHidden = deathCauseElement?.querySelector('strong')?.textContent?.trim() || '';
  const playerInfo = window[Symbol.for('lumivara.controller.playerInfo')] || null;
  const foeHpPercent = (row) => {
    // HP of a nearby-player card. The card's background is its HP bar (user 2026-12-16); exact markup unconfirmed,
    // so try: data-hp, a --hp style variable, a child bar with an inline % width.
    const pct = (text) => { const m = String(text || '').match(/(-?\\d+(?:\\.\\d+)?)\\s*%/); return m ? Number(m[1]) : null; };
    const attr = row.getAttribute('data-hp') ?? row.getAttribute('data-hp-pct');
    if (attr !== null && attr !== '' && Number.isFinite(Number(attr))) { const v = Number(attr); return v <= 1 && String(attr).includes('.') ? v * 100 : v; }
    for (const name of ['--hp', '--hp-pct', '--pct', '--fill']) { const v = row.style.getPropertyValue(name); if (v) { const p = pct(v); if (p !== null) return p; const n = Number(v); if (Number.isFinite(n)) return n <= 1 ? n * 100 : n; } }
    // Confirmed markup (2026-12-16): <span class="foe-hp"><i style="width:0%"></i></span>
    const bar = row.querySelector('.foe-hp > i, [class*="hp"] [style*="width"], [class*="hp"][style*="width"], [class*="bar"][style*="width"], [class*="fill"][style*="width"]');
    if (bar) { const p = pct(bar.style.width); if (p !== null) return p; }
    // (Gradient backgrounds are not parsed yet: stop positions are ambiguous without the real markup.)
    return null;
  };
  const nearbyFoes = [...document.querySelectorAll('#foe-panel .foe-list .foe-row')].slice(0, 100).map((row) => {
    const id = row.getAttribute('data-id') || '';
    const name = row.querySelector('.foe-who b')?.textContent?.trim() || '';
    const info = playerInfo?.byId?.get(id) || playerInfo?.byName?.get(name.toLocaleLowerCase()) || null;
    const rowClasses = String(row.className || '');
    const domPk = /(^|[\s_-])(pk|outlaw|hostile|attacking|aggro|danger)([\s_-]|$)/i.test(rowClasses)
      || Boolean(row.querySelector('.pk, .outlaw, .foe-pk, [data-pk="true"], [data-pk="1"]'));
    return { id, name, job: info?.classId || row.getAttribute('data-class') || '',
      pk: domPk || (Number(info?.pkUntil) || 0) > Date.now(), hp: foeHpPercent(row) };
  }).filter((row) => row.id && row.name && !(row.hp !== null && row.hp <= 0)); // empty HP bar = not in range
  const foePanel = document.getElementById('foe-panel');
  const foeList = foePanel?.querySelector('.foe-list') || null;
  const foeSignature = JSON.stringify(nearbyFoes);
  const foeTracker = window.__lumivaraPkFoeSample || { signature: null, changedAt: null };
  if (foeTracker.signature !== foeSignature) { foeTracker.signature = foeSignature; foeTracker.changedAt = new Date().toISOString(); }
  window.__lumivaraPkFoeSample = foeTracker;
  const saverElement = document.getElementById('battery-saver');
  const shownByStyle = (element) => {
    if (!element) return false;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (node.hidden || node.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  };
  const foePanelVisible = shownByStyle(foePanel);
  const foeListVisible = shownByStyle(foeList);
  const characterSelector = document.querySelector('.char-slots[role="listbox"]');
  const characterSelectorVisible = shownByStyle(characterSelector)
    && [...characterSelector.querySelectorAll('button.char-slot[role="option"]')].some(isVisible);
  const pkClassControlsPresent = [...document.querySelectorAll('button.qc-slot')].some((row) => {
    const key = row.querySelector('kbd')?.textContent?.trim() || '';
    return /^F[6-9]$/.test(key) && row.isConnected && !row.disabled && row.getAttribute('aria-disabled') !== 'true';
  });
  const weightBadge = document.getElementById('bag-weight-badge')?.textContent || '';
  const weight = (weightBadge.match(/(\\d+(?:\\.\\d+)?)\\s*%/)
    || text('menu-premium-weight').match(/(\\d+(?:\\.\\d+)?)\\s*%/));
  const saverVisible = isVisible(document.getElementById('battery-saver'));
  const saverName = saverVisible ? document.querySelector('#battery-saver .bs-name')?.textContent?.trim().replace(/\\s*[·|].*$/, '') || '' : '';
  const saverHpText = saverVisible ? document.querySelector('#battery-saver .bs-bar.bs-hp')?.textContent || '' : '';
  const saverHp = saverHpText.match(/HP\\s*([\\d,]+(?:\\.\\d+)?)\\s*\\/\\s*([\\d,]+(?:\\.\\d+)?)/i);
  const hudHpText = text('mm-val-hp');
  const hpText = saverVisible && saverHp && Number(saverHp[2].replace(/,/g, '')) > 0
    ? saverHp[1] + ' / ' + saverHp[2] : hudHpText;
  const hp = hpText.match(/^([\\d,]+(?:\\.\\d+)?)\\s*\\//);
  const hpValue = hp ? Number(hp[1].replace(/,/g, '')) : null;
  const reviveState = (button) => {
    const rect = button?.getBoundingClientRect();
    const style = button ? getComputedStyle(button) : null;
    return !!(button && !button.hidden && !button.hasAttribute('hidden') && button.getAttribute('aria-hidden') !== 'true'
      && rect && rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden');
  };
  const townReviveVisible = reviveState(document.getElementById('revive-button'));
  const reviveHereVisible = reviveState(document.getElementById('revive-here-button'));
  const reviveVisible = townReviveVisible || reviveHereVisible;
  const saverHpCurrent = saverHp ? Number(saverHp[1].replace(/,/g, '')) : null;
  const saverHpMax = saverHp ? Number(saverHp[2].replace(/,/g, '')) : null;
  const saverHpValid = saverVisible && Number.isFinite(saverHpCurrent) && Number.isFinite(saverHpMax) && saverHpMax > 0;
  const lifeState = reviveVisible || saverHpValid && saverHpCurrent === 0 ? 'dead'
    : Number.isFinite(hpValue) && hpValue > 0 && !reviveVisible ? 'alive' : 'unknown';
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
  const channelNode = document.querySelector('#minimap-channel');
  const currentBadge = channelNode?.querySelector('.channel-badge.channel-current, .ch-channel.channel-current, .channel-badge:not(.channel-option), .ch-channel:not(.channel-option)') || null;
  const regionRows = [...document.querySelectorAll('.channel-col.channel-regions .channel-row')];
  const markedCurrentRegion = regionRows.find((row) => row.querySelector('em')?.textContent?.includes('อยู่ตอนนี้'));
  const disabledRegionRows = regionRows.filter((row) => row.disabled || row.getAttribute('aria-disabled') === 'true');
  const currentRegionRow = markedCurrentRegion || (disabledRegionRows.length === 1 ? disabledRegionRows[0] : null);
  const pickerRegionCode = currentRegionRow?.querySelector('.channel-num.channel-code')?.textContent?.trim() || '';
  const regionText = [currentBadge?.getAttribute('data-region'), currentBadge?.getAttribute('aria-label'), currentBadge?.getAttribute('title'), currentBadge?.textContent,
    channelNode?.getAttribute('data-region'), channelNode?.getAttribute('aria-label'), channelNode?.getAttribute('title'), pickerRegionCode].filter(Boolean).join(' ');
  // Game server codes: sea, ne, eur, nam, oc.
  const regionMatch = regionText.match(/\\b(SEA|NE|EUR|NAM|OC)\\b/i);
  // Fallback: the live game socket URL usually names the server (e.g. sea.<host>).
  const pageSocket = window[Symbol.for('app-lumivara.pageSocket')];
  let socketHost = '';
  try { const url = new URL(pageSocket?.url || ''); socketHost = (url.host + url.pathname).slice(0, 120); } catch { socketHost = ''; }
  const socketRegionMatch = socketHost.match(/(?:^|[^a-z])(sea|ne|eur|nam|oc)(?:[^a-z]|$)/i);
  // Primary: the region field of the game's own snapshot packet (seen by the page bridge).
  const packetRegion = String(window[Symbol.for('app-lumivara.serverRegion')]?.region || '');
  const region = packetRegion ? packetRegion.toUpperCase() : regionMatch ? regionMatch[1].toUpperCase() : socketRegionMatch ? socketRegionMatch[1].toUpperCase() : null;
  // Premium time left: the crown chip in #status-bar (e.g. "20 วัน"); its tooltip may carry hours too.
  const premiumChip = [...(document.getElementById('status-bar')?.querySelectorAll('.status-chip') || [])].find((chip) => {
    const img = chip.querySelector('img');
    const hint = [chip.textContent, chip.getAttribute('title'), chip.getAttribute('data-tip'), chip.getAttribute('aria-label'), chip.className,
      img?.getAttribute('alt'), img?.getAttribute('src')].filter(Boolean).join(' ');
    return /premium|พรีเมียม|👑/i.test(hint);
  }) || null;
  const premiumTexts = premiumChip ? [premiumChip.textContent, premiumChip.getAttribute('data-tip'), premiumChip.getAttribute('title'), premiumChip.getAttribute('aria-label')]
    .filter(Boolean).map((value) => String(value).replace(/\s+/g, ' ').trim().slice(0, 160)) : [];
  // Bag counts from the socket (item id -> quantity), kept by the page bridge. null until a full inventory has been seen.
  const inventoryState = window[Symbol.for('lumivara.controller.inventory')];
  const bagItems = inventoryState && inventoryState.ready ? { ...inventoryState.map } : null;
  const bagGains = inventoryState && inventoryState.gains ? inventoryState.gains.splice(0, 1000) : []; // increases since the last poll
  const bagTrace = inventoryState && inventoryState.trace ? inventoryState.trace.splice(0, 60) : []; // debug: inventory packets seen since the last poll
  // Own monster kills seen on the socket since the last poll (timestamps), kept by the page bridge.
  const silverNow = window[Symbol.for('lumivara.controller.silver')]?.live ?? null;
  const killState = window[Symbol.for('lumivara.controller.kills')];
  const killTimes = killState && Array.isArray(killState.kills) ? killState.kills.splice(0, 2000) : [];
  return { storage: storageCurrent, bagItems, bagGains, bagTrace, killTimes,
    storageMax: storage ? Number(storage[2].replace(/,/g, '')) : null,
    weight: weight ? Number(weight[1]) : null,
    bagCount: bagSpace ? Number(bagSpace[1].replace(/,/g, '')) : null,
    bagMax: bagSpace ? Number(bagSpace[2].replace(/,/g, '')) : null, hp: hpValue,
    dead: lifeState === 'dead' || isVisible(deathWindow), lifeState: lifeState === 'dead' || isVisible(deathWindow) ? 'dead' : lifeState,
    socketHost, deathCause, deathKiller, deathCauseHidden, deathKillerHidden, nearbyFoes, foePanelPresent: Boolean(foePanel), foeListPresent: Boolean(foeList),
    foePanelVisible, foeListVisible, foeDomChangedAt: foeTracker.changedAt,
    // Save Mode may make the HUD HP read unavailable while the nearby list
    // remains readable. Unknown HP is not evidence that the list is unknown.
    foesAvailable: Boolean(foePanel && foeList && (playerName || pkClassControlsPresent) && !characterSelectorVisible && lifeState !== 'dead' && !isVisible(deathWindow)),
    characterSelectorVisible,
    pkClassControlsPresent,
    screenSaver: saverElement ? isVisible(saverElement) : null,
    deathPk: isVisible(deathPkLog), deathPkLog: deathPkLogText(),
    characterName: playerName || saverName, className, region, channel, channelType, storageVisible, storageFull: Boolean(storageVisible && storage && Number(storage[2].replace(/,/g, '')) > 0 && storageCurrent >= Number(storage[2].replace(/,/g, ''))),
    townReviveVisible, reviveHereVisible,
    location: mapName && coords && [x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)
      ? { mapName, mapTip, mapKey: rawMapKey && rawMapKey !== '-' ? rawMapKey : mapName, x, y, channel, channelType } : null,
    playerDisplay: document.getElementById('player-display')?.value || '',
    premiumTexts, farmMeter, silverNow, statusDerived, sampledAt: new Date().toISOString() };
})()`;

// Hours of Premium left from the chip texts; the most detailed text wins (chip "20 วัน" vs tooltip "20 วัน 5 ชั่วโมง").
function parsePremiumRemaining(texts) {
  let best = null;
  for (const text of Array.isArray(texts) ? texts : []) {
    if (typeof text !== 'string') continue;
    const unit = (pattern) => { const match = text.match(pattern); return match ? Number(match[1]) : null; };
    let days = unit(/(\d+)\s*(?:วัน|days?\b|d\b)/i);
    let hours = unit(/(\d+)\s*(?:ชั่วโมง|ชม|hours?\b|hrs?\b|h\b)/i);
    let minutes = unit(/(\d+)\s*(?:นาที|minutes?\b|mins?\b|m\b)/i);
    const clock = text.match(/(\d{1,3}):(\d{2})(?::\d{2})?/);
    if (clock && hours === null && minutes === null) { hours = Number(clock[1]); minutes = Number(clock[2]); }
    const parts = [days, hours, minutes].filter((value) => value !== null).length;
    if (!parts || (best && best.parts >= parts)) continue;
    best = { parts, hours: (days || 0) * 24 + (hours || 0) + (minutes || 0) / 60 };
  }
  return best ? best.hours : null;
}

function normalizeDashboardData(data, now = Date.now()) {
  if (!data || typeof data !== 'object') return null;
  const sampledAt = Date.parse(data.sampledAt);
  if (!Number.isFinite(sampledAt) || sampledAt > now + 60_000) return null;
  const numericOrNull = (value) => Number.isFinite(value) && value >= 0 ? value : null;
  const farmMeter = data.farmMeter && typeof data.farmMeter === 'object' ? {
    running: data.farmMeter.running === true,
    ...Object.fromEntries(['time', 'silverTotal', 'silverRate', 'expLabel', 'expTotal', 'expShare', 'expRate', 'dpsTotal', 'dpsRate', 'killsTotal', 'killsRate', 'job', 'eta', 'recent', 'best', 'crit']
      .map((key) => [key, typeof data.farmMeter[key] === 'string' ? data.farmMeter[key].slice(0, 80) : null])),
  } : null;
  const statusDerived = Array.isArray(data.statusDerived) ? data.statusDerived.slice(0, 80).map((row) => ({
    key: typeof row?.key === 'string' ? row.key.slice(0, 48) : '',
    label: typeof row?.label === 'string' ? row.label.slice(0, 80) : null,
    value: typeof row?.value === 'string' ? row.value.slice(0, 80) : null,
    tip: typeof row?.tip === 'string' ? row.tip.slice(0, 160) : null,
  })) : null;
  const bagItems = data.bagItems && typeof data.bagItems === 'object' && !Array.isArray(data.bagItems)
    ? Object.fromEntries(Object.entries(data.bagItems).filter(([id, count]) => /^[a-z0-9_]{1,80}$/.test(id) && Number.isFinite(count) && count > 0).slice(0, 400)) : null;
  const bagGains = Array.isArray(data.bagGains)
    ? data.bagGains.filter((row) => row && /^[a-z0-9_]{1,80}$/.test(row.id) && Number.isFinite(row.n) && row.n > 0 && Number.isFinite(row.at)).slice(0, 1000).map((row) => ({ id: row.id, n: row.n, at: row.at, before: row.before, after: row.after, via: row.via })) : [];
  const bagTrace = Array.isArray(data.bagTrace) ? data.bagTrace.slice(0, 60) : [];
  const killTimes = Array.isArray(data.killTimes) ? data.killTimes.filter((at) => Number.isFinite(at) && at > 0 && at <= now + 60_000).slice(0, 2000) : [];
  return {
    bagItems, bagGains, bagTrace, killTimes,
    storage: numericOrNull(data.storage), storageMax: numericOrNull(data.storageMax),
    premiumText: Array.isArray(data.premiumTexts) && typeof data.premiumTexts[0] === 'string' ? data.premiumTexts[0].slice(0, 60) : '',
    premiumHours: numericOrNull(parsePremiumRemaining(data.premiumTexts)),
    weight: numericOrNull(data.weight), bagCount: numericOrNull(data.bagCount), bagMax: numericOrNull(data.bagMax),
    hp: numericOrNull(data.hp), dead: data.dead === true,
    deathCause: typeof data.deathCause === 'string' ? data.deathCause.slice(0, 160) : '',
    deathKiller: typeof data.deathKiller === 'string' ? data.deathKiller.trim().slice(0, 80) : '',
    socketHost: typeof data.socketHost === 'string' ? data.socketHost.slice(0, 120) : '',
    deathCauseHidden: typeof data.deathCauseHidden === 'string' ? data.deathCauseHidden.slice(0, 160) : '',
    deathKillerHidden: typeof data.deathKillerHidden === 'string' ? data.deathKillerHidden.trim().slice(0, 80) : '',
    nearbyFoes: Array.isArray(data.nearbyFoes) ? data.nearbyFoes.slice(0, 100).map((foe) => ({ id: String(foe?.id || '').slice(0, 100), name: String(foe?.name || '').trim().slice(0, 80), job: String(foe?.job || '').slice(0, 40), pk: foe?.pk === true })).filter((foe) => foe.id && foe.name) : [],
    foePanelPresent: data.foePanelPresent === true, foeListPresent: data.foeListPresent === true,
    foePanelVisible: data.foePanelVisible === true, foeListVisible: data.foeListVisible === true,
    characterSelectorVisible: data.characterSelectorVisible === true,
    pkClassControlsPresent: data.pkClassControlsPresent === true,
    foeDomChangedAt: typeof data.foeDomChangedAt === 'string' ? data.foeDomChangedAt : null,
    screenSaver: data.screenSaver === true ? true : data.screenSaver === false ? false : null,
    foesAvailable: data.foesAvailable === true,
    playerDisplay: ['all', 'minimal', 'hidden'].includes(data.playerDisplay) ? data.playerDisplay : '',
    deathPk: data.deathPk === true, deathPkLog: typeof data.deathPkLog === 'string' ? data.deathPkLog.slice(0, 300) : '',
    characterName: typeof data.characterName === 'string' ? data.characterName.trim().slice(0, 48) : '',
    className: typeof data.className === 'string' ? data.className.trim().slice(0, 48) : '',
    storageVisible: data.storageVisible === true, storageFull: data.storageFull === true,
    lifeState: data.lifeState === 'dead' || data.dead === true ? 'dead'
      : data.lifeState === 'alive' || Number.isFinite(data.hp) && data.hp > 0 ? 'alive' : 'unknown',
    location: data.location && typeof data.location.mapName === 'string'
      && Number.isFinite(data.location.x) && data.location.x >= 0 && data.location.x <= 100
      && Number.isFinite(data.location.y) && data.location.y >= 0 && data.location.y <= 100
      ? { mapName: data.location.mapName, mapKey: typeof data.location.mapKey === 'string' ? data.location.mapKey : data.location.mapName,
        x: data.location.x, y: data.location.y,
        channel: Number.isSafeInteger(data.location.channel) && data.location.channel > 0 ? data.location.channel : null,
        channelType: data.location.channelType === 'pk' ? 'pk' : 'normal' } : null,
    channel: Number.isSafeInteger(data.channel) && data.channel > 0 ? data.channel : null,
    channelType: data.channelType === 'pk' ? 'pk' : 'normal', region: ['SEA','NE','EUR','NAM','OC'].includes(data.region) ? data.region : null,
    farmMeter, silverNow: numericOrNull(data.silverNow), statusDerived, sampledAt: new Date(sampledAt).toISOString(),
  };
}

function updateDeathRecord(record, data, now = new Date()) {
  const current = record && typeof record === 'object' ? record : { count: 0, observed: false, latched: false, log: [] };
  const next = { count: Number.isInteger(current.count) && current.count >= 0 ? current.count : 0,
    observed: current.observed === true, latched: current.latched === true,
    log: Array.isArray(current.log) ? current.log.filter((row) => typeof row === 'string').slice(0, 50) : [] };
  if (!data) return next;
  if (data.lifeState === 'dead' || data.lifeState === 'alive' || data.dead || (Number.isFinite(data.hp) && data.hp > 0)) next.observed = true;
  if (data.dead && !next.latched) {
    next.count += 1;
    next.log.unshift(`${now.toISOString()} · ตาย ${next.count}`);
    next.log = next.log.slice(0, 50);
    next.latched = true;
  } else if (data.lifeState === 'alive' || !data.dead && Number.isFinite(data.hp) && data.hp > 0) next.latched = false;
  return next;
}

module.exports = { DASHBOARD_POLL_SCRIPT, normalizeDashboardData, updateDeathRecord };
