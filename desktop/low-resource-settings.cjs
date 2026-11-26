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
  return { changedCount, alreadySetCount, missing, unsupported };
}

function lowResourceSettingsScript() {
  return `(${applyLowResourceSettingsInPage.toString()})(${JSON.stringify(LOW_RESOURCE_SETTINGS)})`;
}

module.exports = { LOW_RESOURCE_SETTINGS, lowResourceSettingsScript };
