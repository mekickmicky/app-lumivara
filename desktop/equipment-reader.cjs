// Reads what a character wears from the game's own equipment window (the one the E key opens).
// The window is only opened, read and closed. Nothing inside it is ever clicked: it also holds buttons that
// take gear off, repair for Silver, auto-equip and switch Presets.

function equipmentReadScript(token) {
  return `(${async function readEquipment(opToken) {
    window.__lumivaraEquipmentReadToken = opToken;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const canceled = () => window.__lumivaraEquipmentReadToken !== opToken;
    const visible = (element) => {
      if (!element || element.hidden || element.hasAttribute('hidden')) return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const panel = () => document.getElementById('equipment-window');
    const waitOpen = async (ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline && !canceled() && !visible(panel())) await pause(50);
      return visible(panel());
    };
    // The player may have moved the window to another key in the game's settings.
    const windowKey = () => {
      try {
        const saved = JSON.parse(localStorage.getItem('pixelrpg.keybinds.v1') || 'null')?.key?.['panel:equipment-window'];
        return typeof saved === 'string' ? saved : 'KeyE';
      } catch { return 'KeyE'; }
    };
    const read = () => {
      const root = panel();
      const presets = [...root.querySelectorAll('.eq-presets [data-preset]')];
      return {
        characterName: document.getElementById('mm-player-name')?.textContent?.trim() || '',
        classId: document.getElementById('eq-sprite')?.dataset.classId || '',
        classText: document.getElementById('eq-class')?.textContent || '',
        preset: presets.findIndex((button) => button.getAttribute('aria-selected') === 'true') + 1,
        items: [...root.querySelectorAll('.paper-slot[data-gear-slot]')].map((slot) => ({
          at: slot.dataset.gearSlot, id: slot.dataset.itemDetail || '', rarity: slot.dataset.rarity || '',
          shown: slot.querySelector('strong')?.dataset.shown || '', text: slot.querySelector('strong')?.textContent || '',
          label: slot.getAttribute('aria-label') || '', tip: slot.dataset.tip || '', icon: slot.querySelector('img')?.getAttribute('src') || '',
        })),
      };
    };
    let opened = false;
    try {
      if (visible(document.getElementById('battery-saver'))) return { success: false, reason: 'save-mode-on' };
      if (!panel()) return { success: false, reason: 'equipment-window-missing' };
      if (!visible(panel())) {
        opened = true;
        const code = windowKey();
        if (code) {
          // One event on document only: the key toggles the window, a second one would close it again.
          const options = { code, key: code.replace(/^Key/, '').toLowerCase(), bubbles: true, cancelable: true };
          document.dispatchEvent(new KeyboardEvent('keydown', options));
          await pause(60);
          document.dispatchEvent(new KeyboardEvent('keyup', options));
        }
        if (!await waitOpen(code ? 2000 : 0) && !canceled()) document.querySelector('.toolbar [data-toggle="equipment-window"]')?.click();
        if (!await waitOpen(3000)) return { success: false, reason: canceled() ? 'cancelled' : 'equipment-window-not-opened' };
      }
      // Two equal reads in a row, so a window that is still filling in is not taken as "nothing worn".
      let last = '';
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        await pause(300);
        if (canceled()) return { success: false, reason: 'cancelled' };
        const data = read();
        const now = JSON.stringify(data);
        if (data.items.length >= 10 && now === last) return { success: true, ...data };
        last = now;
      }
      return { success: false, reason: 'equipment-not-ready' };
    } finally {
      if (opened && visible(panel())) document.querySelector('#equipment-window [data-close="equipment-window"]')?.click();
    }
  }.toString()})(${JSON.stringify(token)})`;
}

const SLOTS = ['head', 'face', 'mouth', 'sword', 'shield', 'armor', 'garment', 'shoes', 'accessory1', 'accessory2'];
const GRADES = ['common', 'rare', 'epic', 'mythic', 'perfect'];
// The game puts invisible colour marks into its tooltips. Line breaks are kept.
const clean = (value) => String(value ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u2060-\u2064\ufeff]/g, '').trim();

// Splits on " · " but not inside brackets: a card's own bonuses can contain the same separator.
function splitParts(text) {
  const parts = []; let depth = 0; let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth = Math.max(0, depth - 1);
    else if (!depth && text.startsWith(' · ', i)) { parts.push(text.slice(start, i).trim()); start = i + 3; i += 2; }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

function statOf(text) {
  const match = /^(.+?) ([+-][\d,]+(?:\.\d+)?)(%?)$/.exec(text);
  if (!match) return null;
  const name = match[1].toLowerCase().replace(/\s+/g, '');
  return [`${name === 'คริดาเมจ' ? 'ดาเมจคริ' : name}${match[3]}`.slice(0, 40), Number(match[2].replaceAll(',', ''))];
}

function normalizeEquipped(raw) {
  const at = String(raw?.at || '');
  const serial = /^gear:(.{1,60})$/.exec(String(raw?.id || ''))?.[1];
  if (!SLOTS.includes(at) || !serial) return null;
  const shown = /^(\d)\|(.+)$/.exec(clean(raw.shown));
  const name = (shown?.[2] || clean(raw.text)).slice(0, 120);
  if (!name) return null;
  const label = clean(raw.label); const tip = clean(raw.tip);
  const [main, gainText = ''] = label.split(/ · ตีบวก \+\d+ → /);
  const stats = {}; const cards = []; const refineGain = {}; let setName = '';
  for (const part of splitParts(main).slice(2)) {
    if (part.startsWith('เซต ')) { setName = part.slice(4, 44); continue; }
    if (/ Card(?: \(|$)/.test(part)) { cards.push(part.slice(0, 200)); continue; }
    const stat = statOf(part);
    if (stat) stats[stat[0]] = (stats[stat[0]] || 0) + stat[1];
  }
  for (const part of splitParts(gainText.split(' (รวม')[0])) { const stat = statOf(part); if (stat) refineGain[stat[0]] = stat[1]; }
  const usable = /^ใช้ได้โดย · (.+)$/m.exec(tip)?.[1] || '';
  const quality = /^คุณภาพทั้งชิ้น · (\S+) · (\w+) (\d+)\/(\d+)/m.exec(tip);
  const tier = Number(shown?.[1]);
  return {
    serial, at, slot: at, name, part: /อาวุธสองมือ/.test(label) ? 'twohand' : '',
    refine: Number(/^\+(\d+) /.exec(name)?.[1]) || 0, tier: tier >= 0 && tier <= 6 ? tier : 0,
    grade: quality ? GRADES.indexOf(quality[1].toLowerCase()) : -1, gradeName: quality ? quality[1].slice(0, 16) : '',
    set: '', setName, setRarity: '', level: Number(/Lv\.(\d+)/.exec(usable)?.[1]) || 0, jobs: usable.replace(/\s*·?\s*Lv\.\d+\+?.*$/, '').slice(0, 80),
    icon: /\/items\/([a-z0-9_]{1,80})\.webp/.exec(String(raw.icon || ''))?.[1] || '', cards: cards.slice(0, 8), stats, refineGain,
    rollStat: quality ? quality[2].toLowerCase() : '', rollValue: quality ? Number(quality[3]) : 0, rollMax: quality ? Number(quality[4]) : 0,
    notes: tip.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('◆') || line.startsWith('โบนัสเมื่อสวม')).map((line) => line.slice(0, 240)).slice(0, 4),
    equipped: true, source: 'worn', worn: true, preset: false,
  };
}

function normalizeEquipment(raw, now = Date.now()) {
  const items = (Array.isArray(raw?.items) ? raw.items : []).map(normalizeEquipped).filter(Boolean);
  // A two-handed weapon is shown in both hands: keep the right hand only and mark it.
  const right = items.find((item) => item.at === 'sword');
  const left = items.find((item) => item.at === 'shield');
  if (right && left && right.serial === left.serial) { right.part = 'twohand'; items.splice(items.indexOf(left), 1); }
  return {
    readAt: now,
    classId: /^[a-z0-9_]{1,32}$/.test(String(raw?.classId)) ? raw.classId : '',
    classText: clean(raw?.classText).replace(/\s*\n\s*/g, ' · ').slice(0, 60),
    preset: Number.isInteger(raw?.preset) && raw.preset > 0 ? raw.preset : 0,
    items,
  };
}

module.exports = { equipmentReadScript, normalizeEquipment, splitParts };
