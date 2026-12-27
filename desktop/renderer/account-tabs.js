import { setIcon } from './icons.js';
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

export function createAccountTabs(tabs, onSelect, onToggleAuto) {
  const rows = new Map();
  let profiles = [];

  function updateInfo(accountId, info = {}) {
    const row = rows.get(accountId);
    const profile = profiles.find((item) => item.id === accountId);
    if (!row || !profile) return;
    row.querySelector('[data-field="level"]').textContent = info.level || 'Lv. —';
    const silver = row.querySelector('[data-field="silver"]');
    silver.textContent = profile.gameOff ? 'Offline' : `Silver ${info.silver || '—'}`;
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

  // Drag a row onto another to move it there (accounts mode). onReorder gets the new id order.
  let dragId = '';
  function clearDropMarks() {
    for (const item of rows.values()) delete item.dataset.drop;
  }
  function enableDrag(row, id, onReorder) {
    if (matchMedia('(pointer: coarse)').matches) return; // a long press opens the row's menu there, which has move up / down
    row.draggable = true;
    row.dataset.draggable = 'true';
    row.addEventListener('dragstart', (event) => {
      dragId = id;
      row.dataset.dragging = 'true';
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
    });
    row.addEventListener('dragend', () => { dragId = ''; delete row.dataset.dragging; clearDropMarks(); });
    row.addEventListener('dragover', (event) => {
      if (!dragId || dragId === id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const rect = row.getBoundingClientRect();
      const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      if (row.dataset.drop !== position) { clearDropMarks(); row.dataset.drop = position; }
    });
    row.addEventListener('dragleave', (event) => {
      if (!row.contains(event.relatedTarget)) delete row.dataset.drop;
    });
    row.addEventListener('drop', (event) => {
      event.preventDefault();
      const position = row.dataset.drop;
      clearDropMarks();
      const moving = dragId;
      dragId = '';
      if (!moving || moving === id || !position) return;
      const ids = profiles.map((item) => item.id).filter((item) => item !== moving);
      const at = ids.indexOf(id);
      ids.splice(position === 'before' ? at : at + 1, 0, moving);
      onReorder(ids);
    });
  }

  // options.mode 'party': the ปาร์ตี้ sync list — rows get a leader (👑) toggle and a "−" that
  // only takes the account out of the list. Deleting an account is in the row's right-click menu (open-set.js).
  function render(nextProfiles, activeAccountId, stateFor, infos, _buffOverlays, options = {}) {
    const partyMode = options.mode === 'party';
    profiles = nextProfiles;
    tabs.replaceChildren();
    rows.clear();
    if (partyMode && !profiles.length) {
      const empty = document.createElement('p');
      empty.className = 'party-empty';
      empty.textContent = 'ยังไม่มีบัญชีใน Sync · เลือกจาก "+ เพิ่มบัญชี" ด้านบน แล้วกด 👑 ที่ตัวที่จะบังคับ';
      tabs.append(empty);
    }
    for (const profile of profiles) {
      const state = stateFor(profile.id);
      const displayName = profile.characterName || profile.name;
      const row = document.createElement('div');
      row.className = 'account-row';
      row.dataset.gameOff = String(profile.gameOff === true);
      rows.set(profile.id, row);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'account-tab';
      button.dataset.active = String(profile.id === activeAccountId);
      button.dataset.state = state.state;
      if (profile.id === activeAccountId) button.setAttribute('aria-current', 'page');
      button.title = `${displayName} · ${state.label}`;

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
      setIcon(autoButton, 'swords'); autoButton.title = 'Auto ฟาร์ม (กดเพื่อเปิด/ปิด)';
      autoButton.setAttribute('aria-pressed', 'false');
      autoButton.addEventListener('click', (event) => {
        event.stopPropagation();
        onToggleAuto?.(profile.id);
      });

      if (partyMode) {
        const isLeader = options.leaderId === profile.id;
        row.dataset.synced = String(Boolean(options.activeIds?.has(profile.id)));
        const leaderButton = document.createElement('button');
        leaderButton.type = 'button';
        leaderButton.className = 'party-leader-toggle';
        setIcon(leaderButton, 'crown');
        leaderButton.setAttribute('aria-pressed', String(isLeader));
        leaderButton.setAttribute('aria-label', isLeader ? `${displayName} เป็นตัวบังคับหลัก` : `ตั้ง ${displayName} เป็นตัวบังคับหลัก`);
        leaderButton.title = isLeader ? 'ตัวบังคับหลัก (คลิกเพื่อยกเลิก)' : 'ตั้งเป็นตัวบังคับหลัก';
        leaderButton.addEventListener('click', (event) => { event.stopPropagation(); options.onSetLeader?.(isLeader ? '' : profile.id); });
        const minusButton = document.createElement('button');
        minusButton.type = 'button';
        minusButton.className = 'party-remove';
        setIcon(minusButton, 'minus');
        minusButton.setAttribute('aria-label', `เอา ${displayName} ออกจาก Sync`);
        minusButton.title = 'เอาออกจาก Sync (ไม่ลบบัญชี)';
        minusButton.addEventListener('click', (event) => { event.stopPropagation(); options.onRemoveFromParty?.(profile.id); });
        row.dataset.mode = 'party';
        const actions = document.createElement('div');
        actions.className = 'party-row-actions';
        actions.append(autoButton, leaderButton, minusButton);
        row.append(button, actions);
      } else {
        row.dataset.accountId = profile.id;
        if (options.isTicked?.(profile.id)) {
          const tick = setIcon(document.createElement('span'), 'check');
          tick.className = 'tab-tick';
          tick.setAttribute('role', 'img');
          tick.setAttribute('aria-label', 'อยู่ในชุดเริ่มฟาร์ม');
          tick.title = 'อยู่ในชุดเริ่มฟาร์ม';
          portrait.append(tick);
        }
        const actions = document.createElement('div');
        actions.className = 'account-row-actions';
        // Game on/off (user 2026-12-22): off closes this account's web view; login and settings stay.
        const gameOpen = profile.gameOff !== true;
        const gameSwitch = document.createElement('button');
        gameSwitch.type = 'button';
        gameSwitch.className = 'account-game-switch';
        setIcon(gameSwitch, 'power');
        gameSwitch.setAttribute('aria-pressed', String(gameOpen));
        gameSwitch.setAttribute('aria-label', `เกมของ ${displayName} ออนไลน์`);
        gameSwitch.disabled = options.gameSwitching?.has(profile.id) === true;
        gameSwitch.setAttribute('aria-busy', String(gameSwitch.disabled));
        gameSwitch.title = gameOpen ? 'Online · กดเพื่อปิดเกมของบัญชีนี้ (คืน RAM/CPU · login และการตั้งค่ายังอยู่)' : 'Offline · กดเพื่อเปิดเกมของบัญชีนี้';
        gameSwitch.addEventListener('click', (event) => { event.stopPropagation(); options.onToggleGame?.(profile.id, !gameOpen); });
        actions.append(gameSwitch, autoButton);
        row.append(button, actions);
        if (options.onReorder) enableDrag(row, profile.id, options.onReorder);
      }
      tabs.append(row);
      updateInfo(profile.id, infos.get(profile.id));
    }
  }

  return { render, updateInfo, updateGameAuto, updateBuffOverlay: () => {}, tickBuffOverlays: () => {} };
}
