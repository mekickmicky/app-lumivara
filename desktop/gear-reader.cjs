// Reads equipment from the game's own bag grid (presets + worn pieces) and normalizes it.

function gearReadScript(token) {
  return `(${async function readGear(opToken) {
    const visible = (element) => {
      if (!element || element.hidden || element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const saver = () => visible(document.getElementById('battery-saver'));
    const grid = () => document.querySelector('#inventory-window .bag-grid') || document.querySelector('.bag-grid');
    const gridWindow = () => grid()?.closest('[data-window], .window, [role="dialog"]') || grid();
    const canceled = () => window.__lumivaraGearReadToken !== opToken;
    window.__lumivaraGearReadToken = opToken;
    const wasSaved = saver();
    let openedBag = false;
    let bagToggle = '';
    const slide = async (cleanup) => {
      const slider = document.querySelector('.bs-unlock');
      if (!slider) return false;
      const knob = slider.querySelector('.bs-unlock-knob') || slider;
      const box = slider.getBoundingClientRect(), knobBox = knob.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return false;
      const y = box.top + box.height / 2;
      const startX = Math.max(box.left, knobBox.left + knobBox.width / 2);
      const endX = box.right - Math.max(knobBox.width / 2, 1);
      const dispatch = (type, x) => {
        const options = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: type.endsWith('up') ? 0 : 1, pointerId: 1, pointerType: 'mouse' };
        if (type.startsWith('pointer') && typeof PointerEvent === 'function') knob.dispatchEvent(new PointerEvent(type, options));
        else knob.dispatchEvent(new MouseEvent(type, options));
      };
      dispatch('pointerdown', startX); dispatch('mousedown', startX);
      await pause(150);
      for (let step = 1; step <= 8; step += 1) { const x = startX + (endX - startX) * step / 8; dispatch('pointermove', x); dispatch('mousemove', x); await pause(50); }
      await pause(200);
      dispatch('pointerup', endX); dispatch('mouseup', endX);
      return true;
    };
    const setSaver = async (target) => {
      if (saver() === target) return true;
      if (!target) { if (!await slide()) return false; }
      else {
        const button = document.getElementById('hud-battery-saver');
        if (!button || button.disabled) return false;
        const options = { bubbles: true, cancelable: true, view: window };
        button.dispatchEvent(new MouseEvent('mousedown', options)); button.dispatchEvent(new MouseEvent('mouseup', options)); button.dispatchEvent(new MouseEvent('click', options));
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) { if (saver() === target) return true; await pause(100); }
      return false;
    };
    const text = (element) => (element?.textContent || '').replace(/\\s+/g, ' ').trim();
    try {
      if (wasSaved && !await setSaver(false)) return { success: false, reason: 'unlock-not-confirmed' };
      if (!visible(grid())) {
        const premium = document.getElementById('menu-premium-button');
        const find = () => [...document.querySelectorAll('button[data-toggle]')].find((button) => /bag|inventory|item/i.test(button.getAttribute('data-toggle') || ''));
        let button = find();
        if (!button && premium && premium.getAttribute('aria-expanded') !== 'true') { premium.click(); await pause(250); button = find(); }
        if (!button || button.disabled) {
          return { success: false, reason: 'bag-open-control-unavailable', toggles: [...new Set([...document.querySelectorAll('[data-toggle]')].map((item) => item.getAttribute('data-toggle')))].slice(0, 40) };
        }
        bagToggle = button.getAttribute('data-toggle');
        button.click();
        openedBag = true;
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && !canceled() && !visible(grid())) await pause(100);
      }
      if (canceled()) return { success: false, reason: 'cancelled' };
      if (!visible(grid())) return { success: false, reason: 'bag-window-not-confirmed' };
      await pause(300);
      const items = [...grid().querySelectorAll('button.bag-slot.gear-slot')].map((slot) => ({
        id: slot.dataset.gearId || '', kind: slot.dataset.kind || '', slot: slot.dataset.slot || '', part: slot.dataset.part || '',
        name: slot.dataset.name || '', level: slot.dataset.level || '', tier: slot.dataset.tier || '', set: slot.dataset.set || '',
        rarity: slot.dataset.rarity || '', locked: slot.dataset.locked === 'true',
        main: Object.fromEntries(Object.entries(slot.dataset).filter(([key]) => /^stat[a-z]+$/.test(key))),
        refine: text(slot.querySelector('.gear-refine')), worn: text(slot.querySelector('.gear-worn')),
        grade: slot.querySelector('.gear-grade')?.dataset.grade || '', gradeName: text(slot.querySelector('.gear-grade-part')).replace(/\\s[A-Z]{3}$/, ''),
        style: text(slot.querySelector('.gear-style')), setName: text(slot.querySelector('.gear-set-word')),
        setRarity: slot.querySelector('.gear-grade')?.dataset.setRarity || '', icon: slot.querySelector('img')?.getAttribute('src') || '',
        label: slot.getAttribute('aria-label') || '', tip: slot.dataset.tip || '',
      }));
      return { success: true, characterName: text(document.getElementById('mm-player-name')), bagToggle, items };
    } catch (cause) {
      return { success: false, reason: cause?.message || 'gear-read-failed' };
    } finally {
      if (openedBag && visible(grid())) {
        const close = document.querySelector('button[data-close="' + bagToggle + '"]') || document.querySelector('button[data-close*="bag"], button[data-close*="inventory"]');
        if (close) close.click();
      }
      if (saver() !== wasSaved) await setSaver(wasSaved);
    }
  }.toString()})(${JSON.stringify(token)})`;
}

const ICON_FILE = /^\/items\/([a-z0-9_]{1,80})\.webp$/;
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);

function parseStats(label) {
  const stats = {}; const cards = [];
  for (const part of String(label || '').split(' · ').slice(1)) {
    const text = clean(part, 160);
    if (!text || text.startsWith('เซต ') || text.startsWith('ตีบวก')) continue;
    if (/ Card\b/.test(text)) { cards.push(text); continue; }
    const match = /^(.+?) ([+-]\d+(?:\.\d+)?)(%?)$/.exec(text);
    if (match) {
      const key = match[1].toLowerCase().replace(/\s+/g, '') + match[3];
      stats[key] = (stats[key] || 0) + Number(match[2]);
    }
  }
  return { stats, cards };
}

function parseRefineGain(label) {
  const gain = {};
  const match = /ตีบวก \+\d+ → ([^(]+)\(/.exec(String(label || ''));
  if (!match) return gain;
  for (const part of match[1].split(' · ')) {
    const item = /^(.+?) ([+-]\d+(?:\.\d+)?)(%?)\s*$/.exec(part.trim());
    if (item) gain[item[1].toLowerCase().replace(/\s+/g, '') + item[3]] = Number(item[2]);
  }
  return gain;
}

function normalizeWornGear(raw) {
  if (!raw || typeof raw !== 'object' || !clean(raw.name, 120)) return null;
  const { stats, cards } = parseStats(raw.label);
  const tip = clean(raw.tip.replace(/[\u0011-\u0015]/g, ''), 2000);
  const job = /ใช้ได้โดย · ([^·\n]+)/.exec(tip)?.[1]?.trim() || '';
  const quality = /คุณภาพทั้งชิ้น · \S+ · (\w+) (\d+)\/(\d+)/.exec(tip);
  const icon = ICON_FILE.exec(String(raw.icon || ''))?.[1] || '';
  const tier = Number(raw.tier);
  return {
    serial: clean(raw.id, 40), name: clean(raw.name, 120), slot: clean(raw.slot, 24), part: clean(raw.part, 24),
    refine: Number(String(raw.refine).replace(/\D/g, '')) || 0, tier: tier >= 0 && tier <= 6 ? tier : 0,
    grade: Number(raw.grade) >= 0 && Number(raw.grade) <= 4 ? Number(raw.grade) : 0, gradeName: clean(raw.gradeName, 16),
    set: clean(raw.set, 24), setName: clean(raw.setName, 40), setRarity: clean(raw.setRarity, 12),
    level: Number(raw.level) || 0, jobs: job.slice(0, 40), icon, cards: cards.slice(0, 8), stats,
    main: Object.fromEntries(Object.entries(raw.main && typeof raw.main === 'object' ? raw.main : {}).filter(([, value]) => Number.isFinite(Number(value))).map(([key, value]) => [key.replace(/^stat/, ''), Number(value)])),
    rollStat: quality ? quality[1].toLowerCase() : '', rollValue: quality ? Number(quality[2]) : 0, rollMax: quality ? Number(quality[3]) : 0,
    refineGain: parseRefineGain(raw.label),
    // The game marks equipped slots with an "E" badge and preset slots with data-kind="preset" plus a "P" badge; anything else is plain bag gear.
    equipped: String(raw.worn).trim() === 'E',
    source: String(raw.worn).trim() === 'E' ? 'worn' : (raw.kind === 'preset' || String(raw.worn).trim() === 'P') ? 'preset' : 'bag',
  };
}

module.exports = { gearReadScript, normalizeWornGear, parseStats, parseRefineGain };
