const LOW_RESOURCE_SETTINGS = Object.freeze({
  'music-enabled': false,
  'music-volume': '0',
  'audio-mix': false,
  'sound-enabled': false,
  'sound-volume': '0',
  'whisper-sound': false,
  'megaphone-sound': false,
  'mount-sound': false,
  'kill-voice-sound': false,
  'chat-peek-lines': '0',
  'whisper-popup': '0',
  'show-megaphone': false,
  'visual-quality': 'low',
  'fps-limit': '30',
  'battery-saver-idle': '1',
  'day-night': false,
  'effect-level': 'off',
  'screen-shake': false,
  'player-display': 'hidden',
  'other-frames': 'hidden',
  'always-names': false,
  'skill-callouts': 'off',
  'show-joystick': false,
  'show-profile-card': false,
  // Kept on (user 2026-12-16): World Boss reads #target-frame for the reward % and '✓ ได้รับรางวัล'.
  'show-target-frame': true,
  'show-farm-meter': false,
  'damage-numbers': 'off',
  'show-mob-marks': false,
  'show-loot-notices': false,
  'show-pk-feed': false,
  'show-exp-gain': false,
  'show-card-cheer': false,
});

function applyLowResourceSettingsInPage(settings) {
  const host = location.hostname.toLowerCase();
  if (location.protocol !== 'https:'
    || (host !== 'lumivaraonline.com' && !host.endsWith('.lumivaraonline.com'))) {
    return { error: 'หน้าเว็บปัจจุบันไม่ใช่เกม Lumivara' };
  }
  if (!document.querySelector('[data-settings-section="graphics"]')
    || !document.getElementById('visual-quality')
    || !document.getElementById('fps-limit')) {
    return { error: 'กรุณาเปิดหน้าตั้งค่าในเกมก่อน แล้วกดปุ่มอีกครั้ง' };
  }

  const missing = [];
  const unsupported = [];
  let changedCount = 0;
  let alreadySetCount = 0;
  for (const [id, target] of Object.entries(settings)) {
    const element = document.getElementById(id);
    if (!element) {
      missing.push(id);
      continue;
    }
    const isCheckbox = element.tagName === 'INPUT' && element.type === 'checkbox';
    const isRange = element.tagName === 'INPUT' && element.type === 'range';
    const isSelect = element.tagName === 'SELECT';
    if ((typeof target === 'boolean' && !isCheckbox)
      || (typeof target === 'string' && !isRange && !isSelect)
      || (isSelect && !Array.from(element.options).some((option) => option.value === target))) {
      unsupported.push(id);
      continue;
    }
    const current = isCheckbox ? element.checked : element.value;
    if (current === target) {
      alreadySetCount += 1;
      continue;
    }
    if (isCheckbox) element.checked = target;
    else element.value = target;
    if (!isCheckbox && element.value !== target) {
      unsupported.push(id);
      continue;
    }
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    changedCount += 1;
  }
  // Game language -> Thai. The control's id is not known for sure, so look for a language
  // select (id/name mentions lang/locale) that has a Thai option. Done last: it may re-render the UI.
  let language = 'not-found';
  const isThai = (option) => /^th([-_]|$)/i.test(String(option.value).trim()) || /ไทย|thai/i.test(option.textContent || '');
  const languageSelect = Array.from(document.querySelectorAll('select')).find((select) =>
    /lang|locale|ภาษา/i.test(`${select.id} ${select.name} ${select.getAttribute('aria-label') || ''}`) && Array.from(select.options).some(isThai));
  if (languageSelect) {
    const thai = Array.from(languageSelect.options).find(isThai);
    if (languageSelect.value === thai.value) { language = 'already'; alreadySetCount += 1; }
    else {
      languageSelect.value = thai.value;
      languageSelect.dispatchEvent(new Event('input', { bubbles: true }));
      languageSelect.dispatchEvent(new Event('change', { bubbles: true }));
      language = languageSelect.value === thai.value ? 'changed' : 'not-applied';
      if (language === 'changed') changedCount += 1; else unsupported.push('language');
    }
  } else {
    const thaiButton = Array.from(document.querySelectorAll('[data-lang], [data-locale], [data-language]')).find((element) =>
      /^th([-_]|$)/i.test(element.getAttribute('data-lang') || element.getAttribute('data-locale') || element.getAttribute('data-language') || ''));
    if (thaiButton) {
      const active = thaiButton.classList.contains('active') || thaiButton.getAttribute('aria-pressed') === 'true' || thaiButton.getAttribute('aria-selected') === 'true';
      if (active) { language = 'already'; alreadySetCount += 1; }
      else { thaiButton.click(); language = 'changed'; changedCount += 1; }
    } else missing.push('language');
  }
  return { changedCount, alreadySetCount, missing, unsupported, language };
}

function lowResourceSettingsScript() {
  return `(${applyLowResourceSettingsInPage.toString()})(${JSON.stringify(LOW_RESOURCE_SETTINGS)})`;
}

// First-entry auto apply: same settings as the ⚙ button, but opens the game's settings window
// itself when the controls are not there yet (they are built when it is first opened), then
// closes it again. Waits for the character to be in game (#mm-player-name).
async function autoApplyLowResourceSettingsInPage(settings, apply) {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (check, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) { if (check()) return true; await pause(150); }
    return false;
  };
  const inGame = () => { const name = document.getElementById('mm-player-name')?.textContent?.trim(); return Boolean(name && name !== '-'); };
  if (!(await waitFor(inGame, 15000))) return { error: 'ยังไม่ได้เข้าตัวละคร', retry: true };
  const ready = () => document.querySelector('[data-settings-section="graphics"]') && document.getElementById('visual-quality') && document.getElementById('fps-limit');
  const settingsWindow = document.getElementById('settings-window');
  const wasHidden = !settingsWindow || settingsWindow.hidden;
  let opened = false;
  if (!ready()) {
    const toggle = document.querySelector('[data-toggle="settings-window"]');
    if (!toggle) return { error: 'ไม่พบปุ่มตั้งค่าในเกม', retry: true };
    toggle.click();
    opened = true;
    if (!(await waitFor(ready, 5000))) {
      if (wasHidden && settingsWindow && !settingsWindow.hidden) settingsWindow.querySelector('[data-close="settings-window"]')?.click();
      return { error: 'เปิดหน้าตั้งค่าแล้วแต่ไม่พบตัวเลือก', retry: true };
    }
  }
  const result = apply(settings);
  await pause(300);
  if (opened && wasHidden && settingsWindow && !settingsWindow.hidden) settingsWindow.querySelector('[data-close="settings-window"]')?.click();
  return { ...result, openedSettings: opened };
}

function autoLowResourceSettingsScript() {
  return `(${autoApplyLowResourceSettingsInPage.toString()})(${JSON.stringify(LOW_RESOURCE_SETTINGS)}, ${applyLowResourceSettingsInPage.toString()})`;
}

// Game setting "auto Save Mode when idle" (#battery-saver-idle). mode 'never' picks the
// option that turns it off; otherwise the given minutes value (e.g. '1').
function setBatterySaverIdleInPage(mode) {
  const select = document.getElementById('battery-saver-idle');
  if (!select || select.tagName !== 'SELECT') return { success: false, reason: 'ไม่พบตัวเลือก Save Mode อัตโนมัติ (ลองเปิดหน้าตั้งค่าในเกมสักครั้ง)' };
  const options = Array.from(select.options);
  let target = null;
  if (mode === 'never') {
    target = options.find((option) => ['0', 'off', 'never', 'none', '-1', ''].includes(String(option.value).trim().toLowerCase()))
      || options.find((option) => /ไม่|ปิด|never|off|none/i.test(option.textContent || ''));
  } else target = options.find((option) => option.value === String(mode));
  if (!target) return { success: false, reason: 'ไม่พบค่า ' + mode + ' ในตัวเลือก (' + options.map((option) => option.value).join(',') + ')' };
  if (select.value === target.value) return { success: true, value: target.value, changed: false };
  select.value = target.value;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return { success: select.value === target.value, value: select.value, changed: true };
}

function batterySaverIdleScript(mode) {
  return `(${setBatterySaverIdleInPage.toString()})(${JSON.stringify(String(mode))})`;
}

// Other players on the game page (#player-display, built by the game at page start and remembered by it).
// Shown = 'minimal': the game's own cheap look, characters without names and skill effects. Off = 'hidden'.
function setPlayerDisplayInPage(target) {
  const select = document.getElementById('player-display');
  if (!select || select.tagName !== 'SELECT') return { success: false, reason: 'ไม่พบตัวเลือกผู้เล่นคนอื่นในหน้าเกม' };
  if (!Array.from(select.options).some((option) => option.value === target)) return { success: false, reason: 'เกมไม่มีโหมดแสดงผู้เล่นแบบนี้แล้ว' };
  if (select.value !== target) {
    select.value = target;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return { success: select.value === target, value: select.value, reason: select.value === target ? '' : 'เกมไม่รับค่าที่ตั้ง' };
}

function playerDisplayScript(shown) {
  return `(${setPlayerDisplayInPage.toString()})(${JSON.stringify(shown ? 'minimal' : 'hidden')})`;
}

module.exports = { playerDisplayScript, LOW_RESOURCE_SETTINGS, lowResourceSettingsScript, autoLowResourceSettingsScript, batterySaverIdleScript };
