const accountTabDataScript = String.raw`(() => {
  const card = document.getElementById('mm-profile-card');
  const saver = document.getElementById('battery-saver');
  const saverVisible = !!saver && !saver.hidden && saver.getAttribute('aria-hidden') !== 'true' && (() => {
    if (typeof getComputedStyle !== 'function') return false;
    const style = getComputedStyle(saver);
    return style.display !== 'none' && style.visibility !== 'hidden'
      && (!saver.getClientRects || saver.getClientRects().length > 0);
  })();
  if (!card && !saverVisible) return null;
  const text = (id) => card?.querySelector('#' + id)?.textContent?.trim() || '';
  const silver = card?.querySelector('#mm-player-silver');
  const saverVital = (selector, prefix) => {
    if (!saverVisible || !saver.querySelector) return '';
    const raw = saver.querySelector('.bs-card ' + selector + ' span')?.textContent?.trim() || '';
    const stripped = raw.toUpperCase().startsWith(prefix) ? raw.slice(prefix.length).trim() : raw;
    return validVital(stripped) ? stripped : '';
  };
  const validVital = (value) => {
    const match = String(value || '').match(new RegExp('^\\s*([\\d,]+)\\s*/\\s*([\\d,]+)(?:\\s*\\+\\s*([\\d,]+))?\\s*$'));
    if (!match) return false;
    const numbers = match.slice(1).filter(Boolean).map((part) => Number(part.replace(/,/g, '')));
    return numbers.every(Number.isFinite) && numbers[1] > 0;
  };
  const primaryVital = (id) => {
    const value = text(id);
    return validVital(value) ? value : '';
  };
  return {
    characterName: text('mm-player-name'),
    className: text('mm-player-class'),
    avatar: card?.querySelector('#mm-avatar')?.getAttribute('src') || '',
    level: text('mm-player-level'),
    silver: silver?.textContent?.trim() || '',
    silverFull: silver?.parentElement?.getAttribute('data-tip') || '',
    // In Save Mode the main HUD stops updating, so prefer the live Save Mode card values.
    hp: saverVital('.bs-hp', 'HP') || primaryVital('mm-val-hp'),
    sp: saverVital('.bs-sp', 'SP') || primaryVital('mm-val-sp'),
    saveMode: saverVisible
  };
})()`;

function limitedText(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeAccountTabData(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const avatar = limitedText(raw.avatar, 150_001);
  return {
    characterName: limitedText(raw.characterName, 48),
    className: limitedText(raw.className, 48),
    avatar: avatar.length <= 150_000
      && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar) ? avatar : '',
    level: limitedText(raw.level, 24),
    silver: limitedText(raw.silver, 40),
    silverFull: limitedText(raw.silverFull, 60),
    hp: limitedText(raw.hp, 40),
    sp: limitedText(raw.sp, 40),
    ...(raw.saveMode === true ? { saveMode: true } : {}),
  };
}

function updateSavedAccountTabData(profile, data) {
  let changed = false;
  for (const key of ['characterName', 'className', 'avatar']) {
    if (data[key] && data[key] !== '-' && data[key] !== profile[key]) {
      profile[key] = data[key];
      changed = true;
    }
  }
  return changed;
}

function vitalPercent(value) {
  const match = String(value || '').match(/^\s*([\d,]+)\s*\/\s*([\d,]+)(?:\s*\+\s*([\d,]+))?\s*$/);
  if (!match) return null;
  const current = Number(match[1].replace(/,/g, ''));
  const maximum = Number(match[2].replace(/,/g, ''));
  if (!Number.isFinite(current) || !Number.isFinite(maximum) || maximum <= 0) return null;
  return Math.max(0, Math.min(100, current / maximum * 100));
}

function parseHp(value) {
  const match = String(value || '').match(/^\s*([\d,]+)\s*\/\s*([\d,]+)(?:\s*\+\s*([\d,]+))?\s*$/);
  if (!match) return null;
  const current = Number(match[1].replace(/,/g, ''));
  const maximum = Number(match[2].replace(/,/g, ''));
  const shield = Number((match[3] || '0').replace(/,/g, ''));
  if (![current, maximum, shield].every(Number.isFinite) || maximum <= 0) return null;
  const combinedMaximum = maximum + shield;
  return { current, maximum, shield, hpPercent: Math.max(0, Math.min(100, current / maximum * 100)),
    hpFillPercent: Math.max(0, Math.min(100, current / combinedMaximum * 100)),
    shieldPercent: Math.max(0, Math.min(100, shield / combinedMaximum * 100)),
    display: `${match[1]} / ${match[2]}${match[3] ? ` +${match[3]}` : ''}` };
}

function liveAccountTabInfo(accountId, data) {
  const hp = parseHp(data.hp);
  const spPercent = vitalPercent(data.sp);
  if ((!data.characterName || data.characterName === '-') && (!data.saveMode || (!hp && spPercent === null))) return null;
  return {
    accountId,
    level: data.level,
    silver: data.silver,
    silverFull: data.silverFull,
    hpPercent: hp?.hpPercent ?? null,
    hpFillPercent: hp?.hpFillPercent ?? null,
    hpShieldPercent: hp?.shieldPercent ?? 0,
    hpDisplay: hp?.display || '',
    spPercent,
    spDisplay: spPercent !== null ? String(data.sp || '').trim() : '',
  };
}

module.exports = {
  accountTabDataScript,
  normalizeAccountTabData,
  updateSavedAccountTabData,
  vitalPercent,
  parseHp,
  liveAccountTabInfo,
};
