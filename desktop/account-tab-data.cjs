const accountTabDataScript = `(() => {
  const card = document.getElementById('mm-profile-card');
  if (!card) return null;
  const text = (id) => card.querySelector('#' + id)?.textContent?.trim() || '';
  const silver = card.querySelector('#mm-player-silver');
  return {
    characterName: text('mm-player-name'),
    className: text('mm-player-class'),
    avatar: card.querySelector('#mm-avatar')?.getAttribute('src') || '',
    level: text('mm-player-level'),
    silver: silver?.textContent?.trim() || '',
    silverFull: silver?.parentElement?.getAttribute('data-tip') || '',
    hp: text('mm-val-hp'),
    sp: text('mm-val-sp')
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
  const match = String(value || '').match(/^\s*([\d,]+)\s*\/\s*([\d,]+)\s*$/);
  if (!match) return null;
  const current = Number(match[1].replace(/,/g, ''));
  const maximum = Number(match[2].replace(/,/g, ''));
  if (!Number.isFinite(current) || !Number.isFinite(maximum) || maximum <= 0) return null;
  return Math.max(0, Math.min(100, current / maximum * 100));
}

function liveAccountTabInfo(accountId, data) {
  if (!data.characterName || data.characterName === '-') return null;
  return {
    accountId,
    level: data.level,
    silver: data.silver,
    silverFull: data.silverFull,
    hpPercent: vitalPercent(data.hp),
    spPercent: vitalPercent(data.sp),
  };
}

module.exports = {
  accountTabDataScript,
  normalizeAccountTabData,
  updateSavedAccountTabData,
  vitalPercent,
  liveAccountTabInfo,
};
