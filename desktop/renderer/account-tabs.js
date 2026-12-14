const classIcons = {
  sword: '⚔️', mage: '🪄', archer: '🏹', cleric: '✨', merchant: '⚒️',
  thief: '🗡️', mamushi: '🥷', nekobaku: '🧪', kensei: '🗡️',
  ironfist: '🥊', wickednecromancer: '💀', theking: '👑',
};

export function classIconFor(className) {
  return classIcons[className?.toLowerCase().replace(/\s+/g, '')] || '◈';
}

function makeVitalMeter(label, field) {
  const meter = document.createElement('span');
  meter.className = 'tab-meter';
  meter.dataset.field = field;
  meter.setAttribute('role', 'progressbar');
  meter.setAttribute('aria-label', label);
  meter.setAttribute('aria-valuemin', '0');
  meter.setAttribute('aria-valuemax', '100');
  const caption = document.createElement('span');
  caption.className = 'tab-meter-label';
  caption.setAttribute('aria-hidden', 'true');
  caption.textContent = label;
  const track = document.createElement('span');
  track.className = 'tab-meter-track';
  track.setAttribute('aria-hidden', 'true');
  const fill = document.createElement('span');
  fill.className = 'tab-meter-fill';
  const value = document.createElement('span');
  value.className = 'tab-meter-value';
  value.setAttribute('aria-hidden', 'true');
  track.append(fill, value);
  meter.append(caption, track);
  return meter;
}

export function createAccountTabs(tabs, onSelect, onRemove, onToggleAuto) {
  const rows = new Map();
  let profiles = [];

  function updateInfo(accountId, info = {}) {
    const row = rows.get(accountId);
    const profile = profiles.find((item) => item.id === accountId);
    if (!row || !profile) return;
    row.querySelector('[data-field="level"]').textContent = info.level || 'Lv. —';
    const silver = row.querySelector('[data-field="silver"]');
    silver.textContent = `Silver ${info.silver || '—'}`;
    silver.title = info.silverFull || '';
    for (const [field, value] of [['hp', info.hpPercent], ['sp', info.spPercent]]) {
      const meter = row.querySelector(`[data-field="${field}"]`);
      const known = Number.isFinite(value);
      meter.dataset.known = String(known);
      meter.querySelector('.tab-meter-fill').style.width = `${known ? value : 0}%`;
      if (known) meter.setAttribute('aria-valuenow', String(Math.round(value)));
      else meter.removeAttribute('aria-valuenow');
    }
    for (const [field, display] of [['hp', info.hpDisplay], ['sp', info.spDisplay]]) {
      const meter = row.querySelector(`[data-field="${field}"]`);
      meter.querySelector('.tab-meter-value').textContent = display || '';
      meter.querySelector('.tab-meter-value').title = display || '';
      meter.setAttribute('aria-label', display ? `${field.toUpperCase()} ${display}` : field.toUpperCase());
      if (display) meter.setAttribute('aria-valuetext', display);
      else meter.removeAttribute('aria-valuetext');
    }
    const hpMeter = row.querySelector('[data-field="hp"]');
    const shield = hpMeter.querySelector('.tab-meter-shield');
    const track = hpMeter.querySelector('.tab-meter-track');
    if (shield) shield.remove();
    if (Number.isFinite(info.hpPercent) && info.hpShieldPercent > 0) {
      const segment = document.createElement('span');
      segment.className = 'tab-meter-shield';
      segment.setAttribute('aria-hidden', 'true');
      const hpPercent = Math.max(0, Math.min(100, info.hpPercent));
      segment.style.right = `${100 - hpPercent}%`;
      segment.style.width = `${Math.max(0, Math.min(hpPercent, info.hpShieldPercent))}%`;
      track.append(segment);
    }
    const button = row.querySelector('.account-tab');
    button.dataset.baseLabel = `เลือกบัญชี ${profile.characterName || profile.name}${profile.className ? ` อาชีพ ${profile.className}` : ''}, ${info.level || 'ไม่ทราบเลเวล'}, Silver ${info.silverFull || info.silver || 'ไม่ทราบ'}`;
  }

  function updateGameAuto(accountId, state = {}) {
    const button = rows.get(accountId)?.querySelector('.account-auto-toggle');
    const profile = profiles.find((item) => item.id === accountId);
    if (!button || !profile) return;
    const name = profile.characterName || profile.name;
    const desired = state.desired === true;
    const pending = state.pending === true;
    const error = state.error || '';
    button.dataset.active = String(desired);
    button.dataset.pending = String(pending);
    button.dataset.error = String(Boolean(error));
    button.setAttribute('aria-pressed', String(desired));
    button.setAttribute('aria-busy', String(pending));
    button.setAttribute('aria-label', `${desired ? 'ปิด' : 'เปิด'} Auto เกมของ ${name}`);
    button.title = error ? `Auto เกม ${desired ? 'เปิด' : 'ปิด'} · ${error}`
      : pending ? `กำลัง${desired ? 'เปิด' : 'ปิด'} Auto เกม`
        : `คลิกเพื่อ${desired ? 'ปิด' : 'เปิด'} Auto เกม`;
  }

  function render(nextProfiles, activeAccountId, stateFor, infos) {
    profiles = nextProfiles;
    tabs.replaceChildren();
    rows.clear();
    for (const profile of profiles) {
      const state = stateFor(profile.id);
      const displayName = profile.characterName || profile.name;
      const row = document.createElement('div');
      row.className = 'account-row';
      rows.set(profile.id, row);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'account-tab';
      button.dataset.active = String(profile.id === activeAccountId);
      button.dataset.state = state.state;
      if (profile.id === activeAccountId) button.setAttribute('aria-current', 'page');
      button.title = state.label;

      const portrait = document.createElement('span');
      portrait.className = 'tab-portrait';
      const avatar = document.createElement('img');
      avatar.className = 'tab-avatar';
      avatar.alt = '';
      if (profile.avatar) avatar.src = profile.avatar;
      avatar.hidden = !profile.avatar;
      const icon = document.createElement('span');
      icon.className = 'tab-class-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = classIconFor(profile.className);
      if (profile.className) icon.title = profile.className;
      const dot = document.createElement('span');
      dot.className = 'state-dot';
      dot.setAttribute('aria-hidden', 'true');
      portrait.append(avatar, icon, dot);

      const text = document.createElement('span');
      text.className = 'tab-text';
      const headline = document.createElement('span');
      headline.className = 'tab-headline';
      const name = document.createElement('span');
      name.className = 'tab-name';
      name.textContent = displayName;
      const level = document.createElement('span');
      level.className = 'tab-level';
      level.dataset.field = 'level';
      headline.append(name, level);
      const money = document.createElement('span');
      money.className = 'tab-money';
      money.dataset.field = 'silver';
      const hp = makeVitalMeter('HP', 'hp');
      const sp = makeVitalMeter('SP', 'sp');
      text.append(headline, money, hp, sp);
      button.append(portrait, text);
      button.addEventListener('click', () => onSelect(profile.id));

      const autoButton = document.createElement('button');
      autoButton.type = 'button';
      autoButton.className = 'account-auto-toggle';
      autoButton.textContent = '⚔';
      autoButton.setAttribute('aria-pressed', 'false');
      autoButton.addEventListener('click', (event) => {
        event.stopPropagation();
        onToggleAuto?.(profile.id);
      });

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'remove-account';
      removeButton.textContent = '×';
      removeButton.setAttribute('aria-label', `ลบบัญชี ${displayName}`);
      removeButton.title = `ลบบัญชี ${displayName}`;
      removeButton.addEventListener('click', () => onRemove(profile.id));
      row.append(button, autoButton, removeButton);
      tabs.append(row);
      updateInfo(profile.id, infos.get(profile.id));
    }
  }

  return { render, updateInfo, updateGameAuto, updateBuffOverlay: () => {}, tickBuffOverlays: () => {} };
}
