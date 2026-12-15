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
  'show-target-frame': false,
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

module.exports = { LOW_RESOURCE_SETTINGS, lowResourceSettingsScript, batterySaverIdleScript };
