const { splitParts } = require('./equipment-reader.cjs');
const { gameWindowFilters } = require('./game-window-filters.cjs');

// Reads the gear in the game's own bag window: Preset pieces (data-kind="preset", "P" badge) and loose gear.
// Worn gear is not in the bag; equipment-reader.cjs reads that. The caller unlocks Save Mode first.
// The bag is only opened, scrolled, read and closed. No piece is ever clicked; the player's own filters are cleared for the read and put back.
// So is his tab: on the one for potions or materials there is no gear to see, and the bag would read as empty (2027-01-02).

function gearReadScript(token) {
  return `(${async function readGear(opToken, filters) {
    window.__lumivaraGearReadToken = opToken;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const canceled = () => window.__lumivaraGearReadToken !== opToken;
    const saverOn = () => { const saver = document.getElementById('battery-saver'); return Boolean(saver) && !saver.hidden && getComputedStyle(saver).display !== 'none' && getComputedStyle(saver).visibility !== 'hidden'; };
    const grid = () => document.querySelector('#inventory-window .bag-grid') || document.querySelector('.bag-grid');
    // The grid stays in the page while its window is closed, so every parent has to be checked, not only the grid itself.
    const isOpen = () => {
      const node = grid();
      if (!node || getComputedStyle(node).visibility === 'hidden') return false;
      for (let item = node; item && item !== document.documentElement; item = item.parentElement) if (item.hidden || getComputedStyle(item).display === 'none') return false;
      return true;
    };
    const text = (element) => (element?.textContent || '').replace(/\s+/g, ' ').trim();
    const waitFor = async (ready, ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline && !canceled() && !ready()) await pause(80);
      return ready();
    };
    const findToggle = () => {
      const buttons = [...document.querySelectorAll('button[data-toggle]')];
      const id = grid()?.closest('[id$="-window"]')?.id || '';
      return (id && buttons.find((button) => button.dataset.toggle === id)) || buttons.find((button) => /bag|inventory/i.test(button.dataset.toggle)) || null;
    };
    const readSlot = (slot) => ({
      id: slot.dataset.gearId || '', kind: slot.classList.contains('gear-preset') || slot.querySelector('.gear-preset') ? 'preset' : slot.dataset.kind || '',
      slot: slot.dataset.slot || '', part: slot.dataset.part || '', name: slot.dataset.name || '', level: slot.dataset.level || '', tier: slot.dataset.tier || '', set: slot.dataset.set || '',
      main: Object.fromEntries(Object.entries(slot.dataset).filter(([key]) => /^stat[a-z]+$/.test(key))),
      refine: text(slot.querySelector('.gear-refine')),
      grade: slot.querySelector('.gear-grade')?.dataset.grade || '', gradeName: text(slot.querySelector('.gear-grade-part')).replace(/\s*[A-Z]{3}$/, ''),
      setName: text(slot.querySelector('.gear-set-word')), setRarity: slot.querySelector('.gear-grade')?.dataset.setRarity || '',
      locked: slot.dataset.locked === 'true', icon: slot.querySelector('img')?.getAttribute('src') || '', label: slot.getAttribute('aria-label') || '', tip: slot.dataset.tip || '',
    });
    const root = () => grid()?.closest('[data-category][id$="-window"]');
    const tabButton = (name) => root()?.querySelector(`button[data-category="${CSS.escape(name)}"]`);
    const space = () => { const match = /(\d+)\s*\/\s*(\d+)\D+(\d+)\s*\/\s*(\d+)/.exec((document.getElementById('bag-weight')?.title || '').replace(/,/g, '')); return match ? { used: Number(match[3]), slots: Number(match[4]) } : null; };
    let toggle = ''; let scroller = null; let scrollBack = 0; let savedFilters = null; let tabBefore = '';
    try {
      if (saverOn()) return { success: false, reason: 'save-mode-on' };
      if (!isOpen()) {
        const premium = document.getElementById('menu-premium-button');
        let button = findToggle();
        if (!button && premium && premium.getAttribute('aria-expanded') !== 'true') { premium.click(); await pause(250); button = findToggle(); }
        if (!button || button.disabled) return { success: false, reason: 'bag-open-control-unavailable' };
        toggle = button.dataset.toggle;
        button.click();
        if (!await waitFor(isOpen, 8000)) return { success: false, reason: canceled() ? 'cancelled' : 'bag-window-not-opened' };
      }
      const tab = root()?.dataset.category || ''; let tabNow = tab;
      if (tab && !['all', 'equipment'].includes(tab)) {
        tabNow = ['all', 'equipment'].find((name) => tabButton(name) && !tabButton(name).disabled) || '';
        if (!tabNow) return { success: false, reason: 'bag-tab-not-switched' };
        tabBefore = tab; tabButton(tabNow).click();
        if (!await waitFor(() => root()?.dataset.category === tabNow, 2000)) return { success: false, reason: canceled() ? 'cancelled' : 'bag-tab-not-switched' };
        await pause(200);
      }
      savedFilters = filters.bag.clear(); await pause(150);
      await waitFor(() => grid()?.querySelector('.bag-slot'), 5000);
      // Only the rows on screen exist in the page (".bag-pad" stands for the others), so scroll through the whole bag.
      for (let node = grid(); node && node !== document.body; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY)) { scroller = node; break; }
      }
      scrollBack = scroller?.scrollTop || 0;
      const shown = () => [...(grid()?.querySelectorAll('.bag-slot') || [])].map((slot) => slot.dataset.itemDetail || slot.dataset.name || '').join('|');
      const scrollTo = async (top) => {
        const before = shown();
        if (Math.abs(scroller.scrollTop - top) < 1) return;
        scroller.scrollTo({ top, behavior: 'instant' });
        scroller.dispatchEvent(new Event('scroll')); // a page that is not on screen may not send its own
        await waitFor(() => shown() !== before, 500);
        await pause(60);
      };
      const found = new Map(); let complete = false; let slotsSeen = 0;
      const deadline = Date.now() + 20000;
      do {
        if (scroller) await scrollTo(0);
        complete = !grid()?.firstElementChild?.classList.contains('bag-pad');
        for (;;) {
          if (canceled()) return { success: false, reason: 'cancelled' };
          if (!isOpen()) return { success: false, reason: 'bag-window-closed' };
          slotsSeen = Math.max(slotsSeen, grid().querySelectorAll('.bag-slot').length);
          for (const slot of grid().querySelectorAll('button.bag-slot.gear-slot')) if (slot.dataset.gearId) found.set(slot.dataset.gearId, readSlot(slot));
          const end = scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
          if (!scroller || scroller.scrollTop >= end - 2 || Date.now() > deadline) break;
          await scrollTo(Math.min(end, scroller.scrollTop + Math.max(60, scroller.clientHeight * 0.6)));
        }
        complete = complete && Date.now() <= deadline && !grid()?.lastElementChild?.classList.contains('bag-pad');
        if (!found.size) await pause(500);
      } while (!found.size && Date.now() < deadline - 12000);
      // The tab must still be one that shows gear, or what was read is not the bag.
      if (tabNow && root()?.dataset.category !== tabNow) return { success: false, reason: 'bag-tab-not-switched' };
      return { success: true, complete, tab, tabNow, slotsSeen, space: space(), characterName: text(document.getElementById('mm-player-name')), items: [...found.values()] };
    } catch (cause) {
      return { success: false, reason: cause?.message || 'gear-read-failed' };
    } finally {
      if (savedFilters) filters.bag.restore(savedFilters);
      if (tabBefore && root()?.dataset.category !== tabBefore) tabButton(tabBefore)?.click();
      if (scroller) scroller.scrollTop = scrollBack;
      if (toggle && isOpen()) document.querySelector(`[data-close="${toggle}"]`)?.click();
    }
  }.toString()})(${JSON.stringify(token)}, (${gameWindowFilters.toString()})())`;
}

const ICON_FILE = /^\/items\/([a-z0-9_]{1,80})\.webp$/;
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u200b-\u200f\u2060-\u2064\ufeff]/g, '').trim().slice(0, max);

function parseStats(label) {
  const stats = {}; const cards = [];
  // Not inside brackets: a card's own bonuses must not be counted as the item's.
  for (const part of splitParts(String(label || '')).slice(1)) {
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

function normalizeBagGear(raw) {
  if (!raw || typeof raw !== 'object' || !clean(raw.name, 120) || !['preset', 'equipment'].includes(raw.kind)) return null; // costumes (kind "cash") are not gear
  const { stats, cards } = parseStats(raw.label);
  const tip = clean(raw.tip, 2000);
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
    equipped: false, source: raw.kind === 'preset' ? 'preset' : 'bag', worn: false, preset: raw.kind === 'preset', locked: raw.locked === true, // the game's own mark on the slot
  };
}

// Why a reading that calls itself complete is not believed, '' when nothing speaks against it. saved: the character's snapshot before this reading;
// bagVerified there says that its bag was read after these checks existed. leaving: how many pieces the app itself has just sold or stored.
const MANY = 5;
function bagDoubt(bag, saved, leaving = 0) {
  const items = Array.isArray(bag?.items) ? bag.items : []; const gear = items.filter((item) => ['preset', 'equipment'].includes(item?.kind)).length; const loose = items.filter((item) => item?.kind === 'equipment').length;
  const used = bag?.space ? bag.space.used : null;
  if (used !== null && loose > used) return `อ่านได้ ${loose} ชิ้น แต่เกมบอกว่าใช้ไป ${used} ช่อง`;
  if (gear) return '';
  // No gear at all. What was last known: an in-game reading newer than the sync, when it passed these checks itself, else whichever shows more.
  const synced = (saved?.gear || []).filter((item) => item.source === 'bag').length; const newer = !(saved?.syncedAt > (saved?.bagReadAt || 0)); const read = newer ? (saved?.bagGear || []).length : 0;
  const before = newer && saved?.bagVerified === true ? read : Math.max(synced, read);
  if (before - leaving >= MANY) return `อ่านได้ 0 ชิ้น แต่ก่อนหน้านี้มี ${before} ชิ้น ถ้ากระเป๋าไม่มีอุปกรณ์แล้วจริง ให้กดซิงก์ของตัวนี้ก่อน`;
  if (used > 0 && bag.slotsSeen === 0 && bag.tabNow !== 'equipment') return `กระเป๋ายังไม่แสดงของ เกมบอกว่าใช้ไป ${used} ช่อง`;
  return '';
}

module.exports = { bagDoubt, gearReadScript, normalizeBagGear, parseStats, parseRefineGain };
