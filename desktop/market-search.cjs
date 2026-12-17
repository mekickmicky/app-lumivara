// Market search presets: fills the game's own market filter window (opened by the user's key Z)
// and reads the first page of results. Runs only when the user presses a button; never polls.

const SET_NAMES = Object.freeze({ all: 'ทุกเซต', breaker: 'Armor Breaker', spellbreaker: 'Spell Breaker', bastion: 'Iron Bastion', phantom: 'Phantom Dancer', hawkeye: 'Hawkeye', might: 'Warlord', arcana: 'Archmage', sage: 'Mystic Sage', executioner: 'Executioner', fortune: 'Lucky Star', bloodlord: 'Blood Lord' });

const SET_RARITY = Object.freeze({ might: 'common', arcana: 'common', phantom: 'common', hawkeye: 'common', sage: 'common', fortune: 'rare', bastion: 'rare', bloodlord: 'rare', executioner: 'legend', breaker: 'legend', spellbreaker: 'legend' });

const STAT_LABELS = Object.freeze({
  str: 'STR', agi: 'AGI', vit: 'VIT', int: 'INT', dex: 'DEX', luk: 'LUK',
  hit: 'HIT', flee: 'FLEE', hp: 'HP', def: 'DEF', mdef: 'MDEF',
  pierce: 'เจาะกาย', mpierce: 'เจาะเวท', atkPct: 'ATK %', matkPct: 'MATK %', critDmg: 'คริดาเมจ',
});

// stats: the two main stats the piece must have (both pinned).
const PRESETS = Object.freeze([
  { id: 'kensei-dodge', group: 'Kensei', label: 'สายหลบ STR/AGI', job: 'kensei', stats: ['str', 'agi'], sets: ['breaker', 'phantom', 'might', 'executioner'] },
  { id: 'kensei-dmg', group: 'Kensei', label: 'สายดาเมจ STR/VIT', job: 'kensei', stats: ['str', 'vit'], sets: ['breaker', 'might', 'executioner', 'bastion'] },
  { id: 'hk-dodge', group: 'HarvestKnight', label: 'สายหลบ STR/AGI', job: 'harvestknight', stats: ['str', 'agi'], sets: ['breaker', 'phantom', 'might', 'executioner'] },
  { id: 'hk-dmg', group: 'HarvestKnight', label: 'สายดาเมจ STR/VIT', job: 'harvestknight', stats: ['str', 'vit'], sets: ['breaker', 'might', 'executioner', 'bastion'] },
  { id: 'sword-dodge', group: 'Swordsman', label: 'สายหลบ STR/AGI', job: 'swordman', stats: ['str', 'agi'], sets: ['breaker', 'phantom', 'might', 'executioner'] },
  { id: 'sword-dmg', group: 'Swordsman', label: 'สายดาเมจ STR/VIT', job: 'swordman', stats: ['str', 'vit'], sets: ['breaker', 'might', 'executioner', 'bastion'] },
  { id: 'fist-dodge', group: 'Iron Fist', label: 'สายหลบ STR/AGI', job: 'ironfist', stats: ['str', 'agi'], sets: ['breaker', 'phantom', 'might', 'executioner'] },
  { id: 'fist-dmg', group: 'Iron Fist', label: 'สายดาเมจ STR/VIT', job: 'ironfist', stats: ['str', 'vit'], sets: ['breaker', 'might', 'executioner', 'bastion'] },
  { id: 'thief-dodge', group: 'Thief', label: 'สายหลบ STR/AGI', job: 'thief', stats: ['str', 'agi'], sets: ['breaker', 'phantom', 'might', 'executioner'] },
  { id: 'thief-dmg', group: 'Thief', label: 'สายดาเมจ STR/VIT', job: 'thief', stats: ['str', 'vit'], sets: ['breaker', 'might', 'executioner', 'bastion'] },
  { id: 'mage-dmg', group: 'Mage', label: 'INT/DEX', job: 'mage', stats: ['int', 'dex'], sets: ['spellbreaker', 'arcana', 'sage', 'executioner'] },
  { id: 'mage-luk', group: 'Mage', label: 'INT/LUK', job: 'mage', stats: ['int', 'luk'], sets: ['spellbreaker', 'arcana', 'sage', 'executioner'] },
  { id: 'necro-dodge', group: 'Wicked Necromancer', label: 'INT/AGI', job: 'necromancer', stats: ['int', 'agi'], sets: ['spellbreaker', 'phantom', 'arcana', 'sage'] },
  { id: 'necro-dex', group: 'Wicked Necromancer', label: 'INT/DEX', job: 'necromancer', stats: ['int', 'dex'], sets: ['spellbreaker', 'arcana', 'sage', 'executioner'] },
  { id: 'neko-agi', group: 'Nekobaku', label: 'INT/AGI', job: 'nekobaku', stats: ['int', 'agi'], sets: ['spellbreaker', 'phantom', 'arcana', 'sage'] },
  { id: 'neko-luk', group: 'Nekobaku', label: 'INT/LUK', job: 'nekobaku', stats: ['int', 'luk'], sets: ['spellbreaker', 'arcana', 'sage', 'executioner'] },
  { id: 'king', group: 'The King', label: 'STR/INT', job: 'king', stats: ['str', 'int'], sets: ['hawkeye', 'breaker', 'spellbreaker', 'might', 'arcana'] },
  { id: 'archer-agi', group: 'Archer', label: 'DEX/AGI', job: 'archer', stats: ['dex', 'agi'], sets: ['breaker', 'hawkeye', 'might', 'executioner'] },
  { id: 'archer-luk', group: 'Archer', label: 'DEX/LUK', job: 'archer', stats: ['dex', 'luk'], sets: ['breaker', 'hawkeye', 'might', 'executioner'] },
  { id: 'mamushi-agi', group: 'Mamushi', label: 'DEX/AGI', job: 'mamushi', stats: ['dex', 'agi'], sets: ['breaker', 'hawkeye', 'might', 'executioner'] },
  { id: 'mamushi-luk', group: 'Mamushi', label: 'DEX/LUK', job: 'mamushi', stats: ['dex', 'luk'], sets: ['breaker', 'hawkeye', 'might', 'executioner'] },
  { id: 'sinister-agi', group: 'Sinister', label: 'DEX/AGI', job: 'sinister', stats: ['dex', 'agi'], sets: ['breaker', 'hawkeye', 'might', 'executioner'] },
  { id: 'sinister-luk', group: 'Sinister', label: 'DEX/LUK', job: 'sinister', stats: ['dex', 'luk'], sets: ['breaker', 'hawkeye', 'might', 'executioner'] },
  { id: 'templar-tank', group: 'Templar', label: 'VIT/AGI', job: 'templar', stats: ['vit', 'agi'], sets: ['bastion', 'phantom'] },
  { id: 'cleric-tank', group: 'Cleric', label: 'VIT/AGI', job: 'acolyte', stats: ['vit', 'agi'], sets: ['bastion', 'phantom'] },
]);

const SETS = new Set(['all', 'might', 'arcana', 'phantom', 'hawkeye', 'sage', 'fortune', 'bastion', 'bloodlord', 'executioner', 'breaker', 'spellbreaker']);
const CATEGORIES = new Set(['all', 'weapon', 'armor', 'accessory', 'set']);
const SORTS = new Set(['priceAsc', 'statDesc']);
const EXTRA_STATS = new Set(['flee', 'hit', 'hp', 'pierce', 'mpierce', 'atkPct', 'matkPct']);

function normalizeSearch(input) {
  const preset = PRESETS.find((item) => item.id === input?.presetId);
  if (!preset) return null;
  const set = input.set === 'auto' ? (preset.sets?.[0] || 'all') : SETS.has(input.set) ? input.set : 'all';
  const category = CATEGORIES.has(input.category) ? input.category : 'all';
  const sort = SORTS.has(input.sort) ? input.sort : 'priceAsc';
  const lines = [0, 3, 4, 5, 6].includes(Number(input.lines)) ? Number(input.lines) : 0;
  // Magic always lands, so INT builds (not The King) never need HIT.
  const caster = preset.stats.includes('int') && !preset.stats.includes('str');
  const extras = Array.isArray(input.extras)
    ? [...new Set(input.extras.filter((stat) => EXTRA_STATS.has(stat) && !(caster && stat === 'hit')))].slice(0, 4) : [];
  // On/off switch from the drawer: tick the game's "มีออปชั่นพิเศษ" trait.
  const traits = input.special === true || input.special === 'on' ? ['special'] : [];
  const minLines = lines;
  return { presetId: preset.id, label: `${preset.group} ${preset.label} · ${SET_NAMES[set] || set}`, group: preset.group, build: preset.label, job: preset.job, stats: preset.stats, extras, set, category, sort, lines: minLines, traits, tier: '6' };
}

// ---- in-page (game) functions: serialized with toString(), must be self-contained ----

function marketWindowStateInPage() {
  const win = document.getElementById('market-window');
  const open = Boolean(win && !win.hidden && getComputedStyle(win).display !== 'none' && win.getBoundingClientRect().width > 0);
  const active = document.activeElement;
  // Z must reach the game, not a chat box.
  if (!open && active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) active.blur();
  return { open };
}

async function marketSearchInPage(config) {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms + Math.floor(Math.random() * ms * 0.6)));
  const waitFor = async (check, timeoutMs) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) { const value = check(); if (value) return value; await new Promise((r) => setTimeout(r, 100)); }
    return null;
  };
  const visible = (el) => Boolean(el && !el.hidden && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const win = await waitFor(() => { const el = document.getElementById('market-window'); return visible(el) ? el : null; }, 3000);
  if (!win) return { error: 'ไม่พบหน้าตลาด · กด Z ในเกมเพื่อเปิดตลาดแล้วลองใหม่' };
  const q = (selector, root = win) => root.querySelector(selector);
  const setValue = (el, value) => { el.value = String(value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const rowsSignature = () => Array.from(win.querySelectorAll('#market-rows .mk-row')).map((row) => row.dataset.key).join('|');

  // Optional: clear previous filters from the market page.
  const clear = q('.mk-rules-clear');
  if (config.action === 'reset') {
    if (visible(clear)) { clear.click(); await pause(300); }
    const opener = q('#market-options-open');
    if (opener) {
      opener.click();
      const reset = await waitFor(() => q('#market-options-reset'), 2000);
      if (reset && !reset.disabled) { reset.click(); await pause(250); }
      const ok = q('#market-options-ok'); if (ok) ok.click();
      await pause(300);
    }
    const sort = q('#market-sort'); if (sort && sort.value !== 'priceAsc') setValue(sort, 'priceAsc');
    return { ok: true };
  }

  // Category (left column)
  const cat = q(`.mk-cat[data-category="${config.category}"]`);
  if (cat && cat.getAttribute('aria-pressed') !== 'true') { cat.click(); await pause(300); }

  const opener = q('#market-options-open');
  if (!opener) return { error: 'ไม่พบปุ่ม "ตัวเลือกค้นหา" ในหน้าตลาด' };
  opener.click();
  const body = await waitFor(() => { const el = q('.mk-opts-body'); return visible(el) ? el : null; }, 2500);
  if (!body) return { error: 'เปิดหน้าตัวเลือกค้นหาไม่สำเร็จ' };
  await pause(200);
  const reset = q('#market-options-reset');
  if (reset && !reset.disabled) { reset.click(); await pause(250); }

  // The dialog may re-render after a click, so look the chip up again and check it stuck.
  const chip = (group, value) => q(`[data-pick="${group}"] button[data-value="${value}"]`)
    || Array.from(win.querySelectorAll(`[data-pick="${group}"] button`)).find((b) => (b.dataset.value || '') === value) || null;
  const pick = async (group, value) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const button = chip(group, value);
      if (!button) { await pause(200); continue; }
      if (button.getAttribute('aria-pressed') === 'true' || button.classList.contains('on')) return true;
      button.scrollIntoView({ block: 'nearest' });
      button.click();
      await pause(200);
    }
    const button = chip(group, value);
    return Boolean(button && (button.getAttribute('aria-pressed') === 'true' || button.classList.contains('on')));
  };
  const missing = [];
  if (!await pick('tier', config.tier)) missing.push('Tier');
  if (!await pick('job', config.job)) missing.push('อาชีพ');
  for (const trait of config.traits || []) if (!await pick('trait', trait)) missing.push('มีออปชั่นพิเศษ');
  const lines = q('#market-opt-lines'); if (lines && config.lines) setValue(lines, config.lines);

  const check = async (stat, pin) => {
    const box = q(`.mk-opts-stats input[type="checkbox"][data-stat="${stat}"]`);
    if (!box) { missing.push(stat); return; }
    if (!box.checked) { box.click(); await pause(150); }
    if (pin) {
      const pinButton = await waitFor(() => { const el = q(`.mk-opt-pin[data-pin="${stat}"]`); return el && !el.hidden ? el : null; }, 800);
      if (pinButton && pinButton.getAttribute('aria-pressed') !== 'true') { pinButton.click(); await pause(120); }
    }
  };
  for (const stat of config.stats) await check(stat, true);
  for (const stat of config.extras) await check(stat, true);
  let setPicked = config.set === 'all' || await pick('set', config.set);
  // Stat clicks can re-render the dialog: make sure the trait chips are still on.
  for (const trait of config.traits || []) if (!await pick('trait', trait) && !missing.includes('มีออปชั่นพิเศษ')) missing.push('มีออปชั่นพิเศษ');

  const before = rowsSignature();
  const ok = q('#market-options-ok');
  if (!ok) return { error: 'ไม่พบปุ่ม "ตกลง" ในตัวเลือกค้นหา' };
  ok.click();
  await pause(400);
  const sort = q('#market-sort');
  if (sort) {
    const option = Array.from(sort.options).find((item) => item.value === config.sort && !item.disabled);
    if (option && sort.value !== config.sort) setValue(sort, config.sort);
  }
  if (!setPicked) {
    // Fallback: the set select on the market page (shown for set gear).
    const select = q('#market-filter-set');
    if (select && Array.from(select.options).some((o) => o.value === config.set)) { setValue(select, config.set); setPicked = select.value === config.set; }
  }
  if (!setPicked) missing.push('เซต');
  await waitFor(() => rowsSignature() !== before, 4000);
  await pause(500);

  const text = (el) => (el ? (el.textContent || '').replace(/[\u2060\u200b]/g, '').replace(/\s+/g, ' ').trim() : '');
  const rows = Array.from(win.querySelectorAll('#market-rows .mk-row')).slice(0, 30).map((row) => ({
    key: String(row.dataset.key || '').slice(0, 80),
    name: text(row.querySelector('.mk-name')).slice(0, 80),
    stats: text(row.querySelector('.mk-stats')).slice(0, 400),
    price: Number(text(row.querySelector('.mk-price')).replace(/[^\d]/g, '')) || 0,
  })).filter((row) => row.key && row.price > 0);
  const total = text(win.querySelector('.mk-pager, .mk-foot')).match(/จาก\s*([\d,]+)/);
  const rules = Array.from(win.querySelectorAll('#market-stat-rules .mk-rule b')).map(text).slice(0, 20);
  return { ok: true, rows, total: total ? Number(total[1].replace(/,/g, '')) : null, missing, rules };
}

const stateScript = () => `(${marketWindowStateInPage.toString()})()`;
const searchScript = (config) => `(${marketSearchInPage.toString()})(${JSON.stringify(config)})`;
const resetScript = () => `(${marketSearchInPage.toString()})(${JSON.stringify({ action: 'reset' })})`;

// ---- observed prices (local file) ----
function createMarketObservations({ file, fs }) {
  let cache = null;
  const load = async () => {
    if (cache) return cache;
    try { const value = JSON.parse(await fs.readFile(file, 'utf8')); cache = value && typeof value.items === 'object' ? value : null; } catch { cache = null; }
    cache ||= { version: 1, items: {} };
    return cache;
  };
  const save = async () => {
    await fs.mkdir(require('node:path').dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify(cache));
    await fs.rename(`${file}.tmp`, file);
  };
  return {
    async record(config, rows, now = Date.now()) {
      const data = await load();
      for (const row of rows) {
        const prev = data.items[row.key];
        data.items[row.key] = { ...row, presetId: config.presetId, group: config.group, build: config.build, set: config.set, firstSeen: prev?.firstSeen || now, lastSeen: now };
      }
      const keys = Object.keys(data.items);
      if (keys.length > 5000) keys.sort((a, b) => data.items[a].lastSeen - data.items[b].lastSeen).slice(0, keys.length - 5000).forEach((key) => delete data.items[key]);
      await save();
    },
    async list() {
      const data = await load();
      return Object.values(data.items).sort((a, b) => b.lastSeen - a.lastSeen);
    },
    // Rough price guide for a preset (+ set): low / median of the prices seen in the last 7 days.
    async summary(presetId, set, now = Date.now()) {
      const data = await load();
      const prices = Object.values(data.items).filter((item) => item.presetId === presetId && item.set === set && now - item.lastSeen < 7 * 86400000)
        .map((item) => item.price).sort((a, b) => a - b);
      if (!prices.length) return null;
      return { count: prices.length, low: prices[0], median: prices[Math.floor(prices.length / 2)], high: prices[prices.length - 1] };
    },
  };
}

module.exports = { PRESETS, SET_NAMES, SET_RARITY, STAT_LABELS, normalizeSearch, stateScript, searchScript, resetScript, createMarketObservations, marketSearchInPage };
