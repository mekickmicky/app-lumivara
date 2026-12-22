import cardBonuses from './card-bonuses.json';
import { setIcon } from './icons.js';
import cardIds from './card-ids.json';
import weaponJobs from './weapon-jobs.json';
const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
const MAIN_STATS = ['str', 'agi', 'vit', 'int', 'dex', 'luk'];
const SLOT_LABEL = { sword: 'อาวุธ', shield: 'มือซ้าย/ธนู', ammo: 'กระสุน', head: 'หัวบน', face: 'หัวกลาง', mouth: 'หัวล่าง', armor: 'ลำตัว', garment: 'ผ้าคลุม', shoes: 'รองเท้า', accessory1: 'เครื่องประดับ', accessory2: 'เครื่องประดับ' };
const SOURCE_LABEL = { storage: 'คลัง', bag: 'กระเป๋า', preset: 'Preset', worn: 'สวมอยู่' };
const PRESET_KEY = 'lumivara-inventory-filter-presets';
const READ_GEAR_REASON = { 'no-gear-found': 'เปิดกระเป๋าได้แต่ไม่พบอุปกรณ์สักชิ้น (หน้าเกมอาจเปลี่ยน) ข้อมูลเดิมยังอยู่' };
const iconCache = new Map();
const GRADE_NAME = ['Common', 'Rare', 'Epic', 'Mythic', 'Perfect'];
const SET_INFO = {};
const SET_GROUPS = [
  ['common', 'พบบ่อย', [['might', 'Warlord'], ['arcana', 'Archmage'], ['phantom', 'Phantom Dancer'], ['hawkeye', 'Hawkeye'], ['sage', 'Mystic Sage']]],
  ['rare', 'หายาก', [['fortune', 'Lucky Star'], ['bastion', 'Iron Bastion'], ['bloodlord', 'Blood Lord']]],
  ['legend', 'หายากที่สุด', [['executioner', 'Executioner'], ['breaker', 'Armor Breaker'], ['spellbreaker', 'Spell Breaker']]],
];
for (const [rarity, , list] of SET_GROUPS) for (const [id, label] of list) SET_INFO[id] = { name: label, rarity };
const JOB_LIST = ['Novice', 'Swordsman', 'Mage', 'Archer', 'Cleric', 'Merchant', 'Thief', 'Mamushi', 'Nekobaku', 'Kensei', 'Iron Fist', 'Wicked Necromancer', 'The King', 'Sinister', 'Templar', 'HarvestKnight'];
const COMBAT_STATS = ['atk', 'matk', 'def', 'mdef', 'hit', 'flee', 'crit', 'mcrit', 'aspd', 'hp', 'sp', 'maxhp', 'maxsp', 'hpregen', 'spregen', 'movespeed'];
const GROUPS = [['main', 'สเตตัสหลัก'], ['combat', 'สเตตัสต่อสู้'], ['special', 'พิเศษ / %']];
const groupOf = (key) => MAIN_STATS.includes(key) ? 'main' : COMBAT_STATS.includes(key) ? 'combat' : 'special';
const CANON = { atkPct: 'atk%', matkPct: 'matk%', pierce: 'เจาะกาย%', mpierce: 'เจาะเวท%', critDmg: 'ดาเมจคริ%', moveSpeed: 'ความเร็ววิ่ง%', resStun: 'กันสตัน%', resFreeze: 'กันแข็ง%', resBleed: 'กันเลือดไหล%', stunHit: 'โอกาสสตัน%', bleedHit: 'โอกาสเลือดไหล%', freezeHit: 'โอกาสแช่แข็ง%', crushHit: 'โอกาสทุบ%', lifesteal: 'ดูดเลือด%', spRegen: 'spregen', hpRegen: 'hpregen' };
const canonKey = (key) => CANON[key] || String(key).toLowerCase();
const LABEL = { spregen: 'ฟื้น SP', hpregen: 'ฟื้น HP', maxhp: 'Max HP', maxsp: 'Max SP', 'ดาเมจคริ%': 'ดาเมจคริ' };
const statLabel = (key, withPct = true) => {
  const pct = key.endsWith('%'); const base = pct ? key.slice(0, -1) : key;
  const name = LABEL[key] || LABEL[base] || (/^[a-z]+$/.test(base) ? base.toUpperCase() : base);
  return pct && withPct ? `${name} %` : name;
};
const CARD_KEY = { pierce: ['เจาะกาย', '%'], mpierce: ['เจาะเวท', '%'], atkPct: ['ATK', '%'], matkPct: ['MATK', '%'], critDmg: ['CritDmg', '%'], moveSpeed: ['ความเร็ววิ่ง', '%'], resStun: ['กันสตัน', '%'], resFreeze: ['กันแข็ง', '%'], resBurn: ['กันไฟ', '%'], freezeHit: ['โอกาสแช่แข็ง', '%'], lifesteal: ['ดูดเลือด', '%'], castReduce: ['ลดเวลาร่าย', '%'], reflect: ['สะท้อนดาเมจ', '%'], spRegen: ['SP regen', ''] };
function cardLines(card) {
  const [name, rest] = card.split(/\s*\((.*)\)\s*$/);
  if (rest) return { name, lines: rest.split(', ') };
  const data = cardBonuses[name];
  if (!data) return { name, lines: [] };
  const lines = [];
  for (const [key, value] of Object.entries(data)) {
    if (/^m[A-Z]/.test(key)) { lines.push('เอฟเฟกต์พิเศษของการ์ด'); continue; }
    const [label, unit] = CARD_KEY[key] || [key.toUpperCase(), ''];
    lines.push(`${label} +${value}${unit}`);
  }
  return { name, lines: [...new Set(lines)] };
}
const STAT_COLOR = { main: '#5aa0ff', combat: '#ff6b5e', special: '#f2b84b' };
// Top (max) roll of each stat per tier I..VI, checked against the Explorer's own "top" flags (about 99% match); 2-handed weapons double it.
const tierTable = (f) => [1, 2, 3, 4, 5, 6].map(f);
const TOP_TABLE = {
  str: tierTable((t) => 3 * t), agi: tierTable((t) => 3 * t), vit: tierTable((t) => 3 * t), int: tierTable((t) => 3 * t), dex: tierTable((t) => 3 * t), luk: tierTable((t) => 3 * t),
  flee: tierTable((t) => 4 * t), hit: tierTable((t) => 4 * t), def: tierTable((t) => 3 * t), mdef: tierTable((t) => 3 * t), crit: tierTable((t) => 2 * t), mcrit: tierTable((t) => 2 * t),
  'เจาะกาย%': [1, 2, 3, 4, 5, 6], 'เจาะเวท%': [1, 2, 3, 4, 5, 6], 'atk%': [2, 4, 6, 8, 10, 12], 'matk%': [2, 4, 6, 8, 10, 12], 'ดาเมจคริ%': [2, 4, 6, 8, 10, 12],
  'โอกาสแช่แข็ง%': [2, 2, 3, 4, 5, 6], 'โอกาสสตัน%': [2, 2, 3, 4, 5, 6], 'โอกาสเลือดไหล%': [2, 3, 4, 5, 6, 7], 'โอกาสทุบ%': [2, 2, 3, 4, 5, 6],
  'กันสตัน%': [1, 2, 3, 4, 5, 6], 'กันแข็ง%': [1, 2, 3, 4, 5, 6], 'กันเลือดไหล%': [1, 2, 3, 4, 5, 6], 'ความเร็ววิ่ง%': [2, 3, 4, 5, 6, 7], hp: [30, 60, 90, 120, 150, 180],
};
const TWO_HAND = ['Staff', 'Quarterstaff', 'Dagger Pair', 'Hammer', 'Sword', 'Royal Tablet', 'Twin Pistols', 'Lionheart Aegis', 'Fishing Rod', 'Sickle', 'Dual Axes', 'Yanagiba & Furaigaeshi', 'Mech Wrench', 'Twin Spellblades', 'Cestus'];
const NEVER_TOP = new Set(['spregen', 'hpregen', 'sp']);
// Flat ATK/MATK top depends on the item type (checked against the Explorer's data): rings 3t(t+1), one-handed weapons 6t,
// off-hand/ammo 3t, two-handed weapons double the one-handed value (Royal Tablet MATK is not doubled).
function topValue(item, key) {
  const t = item.tier;
  if (key === 'atk' || key === 'matk') {
    if (item.slot.startsWith('accessory')) return 3 * t * (t + 1);
    if (item.slot === 'shield' || item.slot === 'ammo') return 3 * t;
    if (item.slot === 'sword') return 6 * t * (item.twoHand && !(key === 'matk' && /Royal Tablet$/.test(item.base)) ? 2 : 1);
    return undefined;
  }
  return TOP_TABLE[key] ? TOP_TABLE[key][t - 1] * (item.twoHand ? 2 : 1) : undefined;
}
const OPEN_KEY = 'lumivara-inventory-open';
const COLOR_KEY = 'lumivara-inventory-account-colors';
const PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#0fb9c9', '#d4b106', '#f032e6', '#9a6324', '#2e8b57', '#808000', '#e8739b', '#5c6bc0', '#00897b'];
const accountColors = (() => { try { return JSON.parse(localStorage.getItem(COLOR_KEY) || '{}'); } catch { return {}; } })();
function colorFor(name) {
  if (accountColors[name]) return accountColors[name];
  const used = new Set(Object.values(accountColors));
  let color = PALETTE.find((value) => !used.has(value));
  for (let i = 0; !color; i += 1) { const candidate = `hsl(${Math.round((Object.keys(accountColors).length + i) * 137.508) % 360} 70% 52%)`; if (!used.has(candidate)) color = candidate; }
  accountColors[name] = color;
  try { localStorage.setItem(COLOR_KEY, JSON.stringify(accountColors)); } catch { /* storage unavailable */ }
  return color;
}

const blankFilter = () => ({ refineMin: 0, refineMax: 10, traits: [], tiers: [], jobs: [], sets: [], slots: [], sources: [], text: '', stats: {}, needs: { main: 1, combat: 1, special: 1 } });

function fromMcp(gear, character) {
  const match = /^(?:\+(\d+) )?(?:(I|II|III|IV|V|VI) )?(.*)$/.exec(gear.name);
  const base = match[3].replace(/\s*\[.*\]$/, '');
  const stats = {};
  for (const [key, value] of Object.entries(gear.bonuses || {})) stats[canonKey(key)] = value;
  const gain = {};
  for (const [key, value] of Object.entries(gear.refineGain || {})) gain[canonKey(key)] = value;
  const weapon = ['sword', 'shield'].includes(gear.slot);
  const setInfo = SET_INFO[gear.set];
  const style = (gear.style || '').toUpperCase();
  return {
    key: `${character}:mcp:${gear.serial || gear.name}`, character, name: gear.name, base, refine: Number(match[1] || gear.refine || 0),
    tier: gear.tier || ROMAN[match[2]] || 0, grade: gear.grade ?? -1, gradeName: GRADE_NAME[gear.grade] || '', style,
    set: gear.set || '', setName: setInfo?.name || gear.set || '', setRarity: setInfo?.rarity || '', jobs: weapon ? '' : 'ทุกอาชีพ', slot: gear.slot,
    cards: (gear.cards || []).map((card) => cardIds[card] || card), stats, source: gear.source, weapon, level: 0,
    twoHand: gear.slot === 'sword' && TWO_HAND.some((name) => base === name || base.endsWith(` ${name}`)),
    gain, topKeys: new Set((gear.top || []).map(canonKey)), hasTop: Array.isArray(gear.top) && gear.top.length > 0 || gear.grade >= 0,
    roll: gear.max ? `${style} ${gear.score}/${gear.max}` : '',
    icons: weapon ? [base.split(' ').pop().toLowerCase(), gear.slot] : [gear.slot],
  };
}

function fromWorn(gear, character) {
  return {
    key: `${character}:dom:${gear.serial || gear.name}`, character, name: gear.name, base: gear.name.replace(/^\+\d+ /, '').replace(/^(?:I|II|III|IV|V|VI) /, '').replace(/\s*\[.*\]$/, ''),
    refine: gear.refine, tier: gear.tier, grade: gear.grade, gradeName: gear.gradeName, set: gear.set, setName: gear.setName, setRarity: gear.setRarity,
    jobs: gear.jobs, slot: gear.slot, cards: gear.cards, stats: gear.stats, source: gear.source, icons: [gear.icon, gear.slot].filter(Boolean), level: gear.level, gain: gear.refineGain || {}, topKeys: new Set(), hasTop: false, twoHand: gear.part === 'twohand',
    style: gear.rollStat ? gear.rollStat.toUpperCase() : '', roll: gear.rollMax ? `${gear.rollStat.toUpperCase()} ${gear.rollValue}/${gear.rollMax}` : '',
  };
}

export function buildItems(snapshots) {
  const items = [];
  for (const snapshot of snapshots) {
    const explorer = (snapshot.gear || []).map((gear) => fromMcp(gear, snapshot.characterName));
    items.push(...explorer);
    // The Explorer's bag list also holds pieces that are worn or in a preset; the in-game read knows which. Show each piece once,
    // under its real place: match by serial first, then by base name + refine + tier.
    const sameBase = (a, b) => a.base.toLowerCase() === b.base.toLowerCase() && a.refine === b.refine && (a.tier || 0) === (b.tier || 0);
    const used = new Set();
    for (const gear of snapshot.worn || []) {
      const dom = fromWorn(gear, snapshot.characterName);
      const free = (item) => (item.source === 'bag' || item.source === 'worn') && !used.has(item);
      const match = (gear.serial && explorer.find((item) => free(item) && item.key.endsWith(`:mcp:${gear.serial}`))) || explorer.find((item) => free(item) && sameBase(item, dom));
      if (!match) { items.push(dom); continue; }
      used.add(match); match.source = dom.source;
      if (!match.level) match.level = dom.level;
    }
  }
  // Top rolls: the value in the table for the item's tier (2-handed weapons x2) decides; the Explorer's own top flag is only the
  // fallback for stats the table does not cover. Refine bonuses are subtracted first.
  for (const item of items) {
    if (item.tier < 1) continue;
    for (const [key, value] of Object.entries(item.stats)) {
      if (NEVER_TOP.has(key)) { item.topKeys.delete(key); continue; }
      const limit = topValue(item, key);
      if (limit === undefined) continue;
      if (value - (item.gain?.[key] ?? 0) >= limit) item.topKeys.add(key); else item.topKeys.delete(key);
    }
  }
  // Weapon base names are listed with their classes on the wiki; match by the end of the item name (e.g. "Piercing Viper Kunai").
  const weaponNames = Object.keys(weaponJobs).sort((a, b) => b.length - a.length);
  for (const item of items) {
    if (!item.weapon || item.jobs) continue;
    const found = weaponNames.find((name) => item.base === name || item.base.endsWith(` ${name}`));
    if (found) item.jobs = weaponJobs[found].join(', ');
  }
  // Weapons carry their class only in the game's bag; learn base-weapon -> class from those and apply it to storage weapons.
  const learned = new Map();
  for (const item of items) if (item.weapon === undefined && ['sword', 'shield'].includes(item.slot) && item.jobs && item.jobs !== 'ทุกอาชีพ') learned.set(item.base.split(' ').pop().toLowerCase(), item.jobs);
  for (const item of items) if (item.weapon && !item.jobs) item.jobs = learned.get(item.base.split(' ').pop().toLowerCase()) || '';
  return items;
}

export function matchesFilter(item, filter) {
  if (item.refine < filter.refineMin || item.refine > filter.refineMax) return false;
  if (filter.traits.includes('refined') && item.refine <= 0) return false;
  if (filter.traits.includes('carded') && !item.cards.length) return false;
  if (filter.traits.includes('topRoll') && item.topKeys.size === 0) return false;
  if (filter.traits.includes('twoMain') && MAIN_STATS.filter((key) => (item.stats[key] || 0) > 0).length < 2) return false;
  if (filter.traits.includes('special') && !Object.entries(item.stats).some(([key, value]) => groupOf(key) === 'special' && value > 0)) return false;
  if (filter.tiers.length && !filter.tiers.includes(String(item.tier))) return false;
  if (filter.sets.length && !filter.sets.includes(item.set)) return false;
  if (filter.slots.length && !filter.slots.includes(item.slot)) return false;
  if (filter.sources.length && !filter.sources.includes(item.source)) return false;
  if (filter.jobs.length && !filter.jobs.some((job) => item.jobs === 'ทุกอาชีพ' || item.jobs.toLowerCase().includes(job.toLowerCase()))) return false;
  const text = filter.text.trim().toLowerCase();
  if (text && !`${item.name} ${item.setName} ${item.cards.join(' ')}`.toLowerCase().includes(text)) return false;
  const satisfied = (key, rule) => (item.stats[key] || 0) >= Math.max(Number(rule.min) || 0, 0.0001);
  for (const [group] of GROUPS) {
    const selected = Object.entries(filter.stats).filter(([key, rule]) => rule.on && groupOf(key) === group);
    if (!selected.length) continue;
    for (const [key, rule] of selected) if (rule.pin && !satisfied(key, rule)) return false;
    const need = Math.min(Number(filter.needs?.[group] ?? 1), selected.length);
    if (selected.filter(([key, rule]) => satisfied(key, rule)).length < need) return false;
  }
  return true;
}

async function loadIcons(api, items) {
  const wanted = [...new Set(items.flatMap((item) => item.icons))].filter((id) => /^[a-z0-9_]+$/.test(id) && !iconCache.has(id));
  for (let i = 0; i < wanted.length; i += 100) {
    const chunk = wanted.slice(i, i + 100);
    const found = await api.getItemIcons(chunk);
    for (const id of chunk) iconCache.set(id, found[id] || '');
  }
}

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };

export function createInventoryView({ api, root, getProfiles, setStatus }) {
  const tabsEl = root.querySelector('#inventory-tabs');
  const filtersEl = root.querySelector('#inventory-filters');
  const gridEl = root.querySelector('#inventory-grid');
  const detailEl = root.querySelector('#inventory-detail');
  const presetSelect = root.querySelector('#inventory-preset-select');
  const openState = new Map((() => { try { return Object.entries(JSON.parse(localStorage.getItem(OPEN_KEY) || '{}')); } catch { return []; } })());
  const saveOpen = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify(Object.fromEntries(openState))); } catch { /* ignore */ } };
  const summary = (title, chosen) => { const node = el('summary'); node.appendChild(el('span', 'inv-sum-title', title)); if (chosen.length) node.appendChild(el('span', 'inv-sum-sel', chosen.join(', '))); return node; };
  let snapshots = []; let items = []; let activeTab = 'all'; let filter = blankFilter(); let selectedKey = '';

  const loadPresets = () => { try { return JSON.parse(localStorage.getItem(PRESET_KEY) || '{}'); } catch { return {}; } };
  const savePresets = (value) => localStorage.setItem(PRESET_KEY, JSON.stringify(value));
  const refreshPresetSelect = () => {
    const names = Object.keys(loadPresets());
    presetSelect.replaceChildren(new Option('— ตัวกรองที่บันทึกไว้ —', ''), ...names.map((name) => new Option(name, name)));
  };

  const chips = (title, values, labelOf, key, open) => {
    const section = el('details', 'inv-section'); section.open = open !== false; section.dataset.key = key;
    section.appendChild(summary(title, filter[key].map(labelOf)));
    const row = el('div', 'inv-chips');
    for (const value of values) {
      const button = el('button', 'inv-chip', labelOf(value)); button.type = 'button';
      button.setAttribute('aria-pressed', String(filter[key].includes(value)));
      button.addEventListener('click', () => { filter[key] = filter[key].includes(value) ? filter[key].filter((v) => v !== value) : [...filter[key], value]; renderAll(); });
      row.appendChild(button);
    }
    section.appendChild(row); return section;
  };

  function renderFilters() {
    const scoped = activeTab === 'all' ? items : items.filter((item) => item.character === activeTab);
    const slots = [...new Set(scoped.map((item) => item.slot).filter(Boolean))];
    const statCount = new Map();
    for (const item of scoped) for (const key of Object.keys(item.stats)) statCount.set(key, (statCount.get(key) || 0) + 1);
        const nodes = [];
    const text = el('input', 'inv-text'); text.type = 'search'; text.placeholder = 'ค้นหาชื่อ / เซต / การ์ด'; text.value = filter.text;
    text.addEventListener('input', () => { filter.text = text.value; renderGrid(); }); nodes.push(text);
    const refine = el('details', 'inv-section'); refine.open = true; refine.dataset.key = 'refine'; refine.appendChild(summary('ระดับตีบวก', [`+${filter.refineMin} ถึง +${filter.refineMax}`]));
    const range = el('div', 'inv-range');
    for (const [prop, label] of [['refineMin', 'ต่ำสุด'], ['refineMax', 'สูงสุด']]) {
      const input = el('input'); input.type = 'range'; input.min = '0'; input.max = '10'; input.step = '1'; input.value = String(filter[prop]); input.setAttribute('aria-label', label);
      input.addEventListener('input', () => { filter[prop] = Number(input.value); if (filter.refineMin > filter.refineMax) filter[prop === 'refineMin' ? 'refineMax' : 'refineMin'] = filter[prop]; renderAll(); });
      range.appendChild(input);
    }
    refine.appendChild(range); nodes.push(refine);
    nodes.push(chips('ลักษณะ (ต้องตรงทุกข้อ)', ['refined', 'carded', 'topRoll', 'twoMain', 'special'], (v) => ({ refined: 'ตีบวกแล้ว', carded: 'มีการ์ด', topRoll: 'มีค่าสูงสุดของ Tier', twoMain: 'มีสเตตัสหลัก 2 อย่าง', special: 'มีออปชันพิเศษ' })[v], 'traits', true));
    nodes.push(chips('คุณภาพ (Tier)', ['0', '1', '2', '3', '4', '5', '6'], (v) => v === '0' ? 'ทั่วไป' : `Tier ${Object.keys(ROMAN)[Number(v) - 1]}`, 'tiers'));
    nodes.push(chips('อาชีพ', JOB_LIST, (v) => v, 'jobs', true));
    {
      const details = el('details', 'inv-section'); details.open = true; details.dataset.key = 'sets';
      details.appendChild(summary('เซตอุปกรณ์', filter.sets.map((id) => SET_INFO[id]?.name || id)));
      for (const [rarity, title, list] of SET_GROUPS) {
        const group = el('div', 'inv-setgroup'); group.appendChild(el('small', `set-title set-${rarity}`, title));
        const row = el('div', 'inv-chips');
        for (const [id, label] of list) {
          const count = scoped.filter((item) => item.set === id).length;
          const button = el('button', `inv-chip set-chip set-${rarity}`, count ? `${label} (${count})` : label); button.type = 'button';
          button.setAttribute('aria-pressed', String(filter.sets.includes(id)));
          button.addEventListener('click', () => { filter.sets = filter.sets.includes(id) ? filter.sets.filter((value) => value !== id) : [...filter.sets, id]; renderAll(); });
          row.appendChild(button);
        }
        group.appendChild(row); details.appendChild(group);
      }
      nodes.push(details);
    }
    nodes.push(chips('ช่องสวมใส่', slots, (v) => SLOT_LABEL[v] || v, 'slots', false));
    nodes.push(chips('ที่เก็บ', ['storage', 'bag', 'preset', 'worn'], (v) => SOURCE_LABEL[v], 'sources'));
    const activeStats = Object.values(filter.stats).filter((rule) => rule.on).length;
    const statSection = (group, title, keys) => {
      const details = el('details', 'inv-section'); details.open = true; details.dataset.key = `stats-${group}`;
      details.appendChild(summary(title, keys.filter((key) => filter.stats[key]?.on).map((key) => `${statLabel(key)}${filter.stats[key].min ? ` ≥${filter.stats[key].min}` : ''}${filter.stats[key].pin ? ' 📌' : ''}`)));
      details.style.setProperty('--grp', STAT_COLOR[group]);
      const need = el('label', 'inv-need', 'ต้องตรงอย่างน้อย '); const select = el('select');
      for (let n = 0; n <= Math.max(keys.length, 1); n += 1) select.appendChild(new Option(n ? `${n} อย่าง` : 'ไม่บังคับ', String(n)));
      select.value = String(Math.min(filter.needs?.[group] ?? 1, Math.max(keys.length, 1)));
      select.addEventListener('change', () => { filter.needs = { ...filter.needs, [group]: Number(select.value) }; renderGrid(); });
      need.appendChild(select); details.appendChild(need);
      const list = el('div', 'inv-stats');
      for (const key of keys) {
        const rule = filter.stats[key] || { on: false, min: '', pin: false };
        const row = el('div', 'inv-stat'); row.classList.toggle('on', rule.on);
        const label = el('label'); const box = el('input'); box.type = 'checkbox'; box.checked = rule.on; label.append(box, document.createTextNode(` ${statLabel(key)} `), el('small', 'inv-cnt', String(statCount.get(key) || 0)));
        const min = el('input', 'inv-min'); min.type = 'number'; min.min = '0'; min.placeholder = '≥'; min.value = rule.min;
        const pin = setIcon(el('button', 'inv-pin', ''), 'pin'); pin.type = 'button'; pin.title = 'ต้องมีในทุกชิ้น'; pin.setAttribute('aria-pressed', String(rule.pin));
        const save = () => { filter.stats[key] = { on: box.checked, min: min.value, pin: pin.getAttribute('aria-pressed') === 'true' }; row.classList.toggle('on', box.checked); };
        box.addEventListener('change', () => { save(); renderFilters(); renderGrid(); });
        min.addEventListener('input', () => { if (min.value && !box.checked) { box.checked = true; } save(); renderGrid(); });
        pin.addEventListener('click', () => { pin.setAttribute('aria-pressed', String(pin.getAttribute('aria-pressed') !== 'true')); if (!box.checked) box.checked = true; save(); renderFilters(); renderGrid(); });
        row.append(label, min, pin); list.appendChild(row);
      }
      details.appendChild(list); return details;
    };
    nodes.push(el('p', 'inv-hint', 'ออปชัน: ติ๊กสเตตัสที่ต้องการ · ใส่ค่าขั้นต่ำได้ · 📌 = ต้องมีในทุกชิ้น แต่ละหมวดตั้ง "ต้องตรงอย่างน้อย" แยกกัน'));
    const allKeys = [...new Set([...MAIN_STATS, ...statCount.keys(), ...Object.keys(filter.stats)])];
    for (const [group, title] of GROUPS) {
      const keys = allKeys.filter((key) => groupOf(key) === group && (group === 'main' || statCount.has(key) || filter.stats[key]?.on)).sort((a, b) => (statCount.get(b) || 0) - (statCount.get(a) || 0));
      if (keys.length) nodes.push(statSection(group, title, keys));
    }
    const active = ['traits', 'tiers', 'jobs', 'sets', 'slots', 'sources'].reduce((sum, key) => sum + filter[key].length, 0)
      + activeStats + (filter.text ? 1 : 0) + (filter.refineMin > 0 || filter.refineMax < 10 ? 1 : 0);
    const bar = el('div', 'inv-filter-bar'); bar.appendChild(el('span', '', active ? `ตัวกรองที่ใช้ ${active} รายการ` : 'ยังไม่ได้กรอง'));
    const reset = el('button', 'icon-action text-action', 'ล้างทั้งหมด'); reset.type = 'button'; reset.disabled = !active;
    reset.addEventListener('click', () => { filter = blankFilter(); renderAll(); }); bar.appendChild(reset);
    filtersEl.replaceChildren(bar, ...nodes);
    for (const details of filtersEl.querySelectorAll('details.inv-section')) {
      if (openState.has(details.dataset.key)) details.open = openState.get(details.dataset.key);
      details.addEventListener('toggle', () => { openState.set(details.dataset.key, details.open); saveOpen(); });
    }
  }

  function renderTabs() {
    const names = [...new Set(snapshots.map((snapshot) => snapshot.characterName))];
    const make = (id, label, count) => {
      const button = el('button', 'inv-tab', `${label} (${count})`); button.type = 'button'; button.setAttribute('aria-selected', String(activeTab === id));
      if (id !== 'all') button.style.setProperty('--acct', colorFor(id));
      button.addEventListener('click', () => { activeTab = id; renderAll(); }); return button;
    };
    tabsEl.replaceChildren(make('all', 'ทั้งหมด', items.length), ...names.map((name) => make(name, name, items.filter((item) => item.character === name).length)));
  }

  function renderGrid() {
    const visible = items.filter((item) => (activeTab === 'all' || item.character === activeTab) && matchesFilter(item, filter));
    const picked = Object.entries(filter.stats).filter(([, rule]) => rule.on).map(([key]) => key);
    const score = (item) => picked.reduce((sum, key) => sum + (item.stats[key] || 0), 0);
    visible.sort((a, b) => (picked.length ? score(b) - score(a) : 0) || b.tier - a.tier || b.refine - a.refine || a.name.localeCompare(b.name));
    gridEl.replaceChildren(...visible.slice(0, 600).map((item) => {
      const tile = el('button', `inv-tile tier-${item.tier} grade-${item.grade}`); tile.type = 'button'; tile.style.setProperty('--acct', colorFor(item.character));
      tile.title = `${item.name}\n${item.character} · ${SOURCE_LABEL[item.source] || item.source}\n${Object.entries(item.stats).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(' · ')}${item.cards.length ? `\n${item.cards.join(', ')}` : ''}`;
      const icon = item.icons.map((id) => iconCache.get(id)).find(Boolean);
      if (icon) { const img = el('img'); img.src = icon; img.alt = ''; tile.appendChild(img); } else tile.appendChild(el('span', 'inv-noicon', (item.slot || '?').slice(0, 2).toUpperCase()));
      if (item.refine) tile.appendChild(el('b', 'inv-refine', `+${item.refine}`));
      if (item.setName) tile.appendChild(el('b', `inv-badge set-${item.setRarity}`, item.setName));
      else if (item.gradeName) tile.appendChild(el('b', 'inv-badge grade', `${item.gradeName}${item.style ? ` ${item.style}` : ''}`));
      else if (item.tier) tile.appendChild(el('b', 'inv-badge grade', `Tier ${Object.keys(ROMAN)[item.tier - 1]}`));
      tile.addEventListener('click', () => { if (selectedKey === item.key) closeDetail(); else renderDetail(item); });
      return tile;
    }));
    root.querySelector('#inventory-count').textContent = `แสดง ${Math.min(visible.length, 600)} / ${visible.length} ชิ้น${picked.length ? ` · เรียงตาม ${picked.map((key) => statLabel(key)).join(' + ')} มากไปน้อย` : ''}`;
  }

  function closeDetail() { selectedKey = ''; detailEl.classList.remove('open'); }
  function renderDetail(item) {
    selectedKey = item.key; detailEl.classList.add('open');
    const head = el('header', 'inv-d-head');
    const icon = item.icons.map((id) => iconCache.get(id)).find(Boolean);
    const thumb = el('div', `inv-d-icon tier-${item.tier} grade-${item.grade}`); if (icon) { const img = el('img'); img.src = icon; img.alt = ''; thumb.appendChild(img); }
    const title = el('div', 'inv-d-title'); title.appendChild(el('strong', '', item.name));
    title.appendChild(el('small', '', `Equipment · ${SLOT_LABEL[item.slot] || item.slot}${item.tier ? ` · Tier ${Object.keys(ROMAN)[item.tier - 1]}` : ''}`));
    const close = setIcon(el('button', 'icon-action', ''), 'x'); close.type = 'button'; close.setAttribute('aria-label', 'ปิดรายละเอียด'); close.addEventListener('click', closeDetail);
    head.append(thumb, title, close);
    const owner = el('div', 'inv-d-owner'); owner.style.setProperty('--acct', colorFor(item.character));
    owner.textContent = `${item.character} · ${SOURCE_LABEL[item.source] || item.source}`;
    const box = el('section', 'inv-d-box'); box.appendChild(el('h4', '', 'คุณสมบัติ'));
    for (const [key, value] of Object.entries(item.stats)) {
      const line = el('div', item.topKeys.has(key) ? 'inv-d-stat top' : 'inv-d-stat', `${statLabel(key, false)} ${value > 0 ? '+' : ''}${value}${key.endsWith('%') ? '%' : ''}`); box.appendChild(line);
    }
    for (const card of item.cards) {
      const { name, lines } = cardLines(card);
      const block = el('div', 'inv-d-card'); block.appendChild(el('strong', '', name));
      for (const part of lines) block.appendChild(el('div', 'inv-d-stat', part));
      box.appendChild(block);
    }
    const meta = el('div', 'inv-d-meta');
    for (const line of [item.setName ? `เซต ${item.setName}` : '', item.gradeName ? `คุณภาพ ${item.gradeName}${item.roll ? ` · ${item.roll}` : ''}` : '', item.jobs ? `ใช้ได้โดย ${item.jobs}${item.level ? ` · Lv.${item.level}+` : ''}` : '', item.refine ? `ตีบวก +${item.refine}` : ''].filter(Boolean)) meta.appendChild(el('div', '', line));
    detailEl.replaceChildren(head, owner, box, meta);
  }

  async function renderAll() {
    renderTabs(); renderFilters(); renderGrid();
  }

  async function refresh() {
    snapshots = await api.listInventory();
    items = buildItems(snapshots);
    if (activeTab !== 'all' && !snapshots.some((snapshot) => snapshot.characterName === activeTab)) activeTab = 'all';
    renderAll();
    await loadIcons(api, items);
    renderGrid();
    const hidden = snapshots.filter((snapshot) => snapshot.gearHidden).map((snapshot) => snapshot.characterName);
    setStatus(snapshots.length
      ? `${items.length} ชิ้น จาก ${snapshots.length} ตัวละคร${hidden.length ? ` · ปิด gear inspect (ใช้ปุ่ม "อ่านของที่สวม" เสริม): ${hidden.join(', ')}` : ''}`
      : 'ยังไม่มีข้อมูล กด "ซิงก์ข้อมูล"');
  }

  async function readGear() {
    const profiles = getProfiles().filter((profile) => profile.characterName && (activeTab === 'all' || profile.characterName === activeTab));
    if (!profiles.length) { setStatus('ไม่พบบัญชีที่ออนไลน์ของตัวละครนี้'); return; }
    // refresh() rewrites the status line, so results are collected and shown after it; otherwise a failed read is never seen.
    const outcomes = [];
    for (const profile of profiles) {
      setStatus(`กำลังอ่านของที่สวมของ ${profile.characterName}…`);
      const result = await api.readGear(profile.id);
      if (!result?.success) {
        const reason = READ_GEAR_REASON[result?.reason] || result?.reason || 'ไม่ทราบสาเหตุ';
        outcomes.push(`อ่าน ${profile.characterName} ไม่สำเร็จ: ${reason}${result?.toggles ? ` (ปุ่มที่พบ: ${result.toggles.join(', ')})` : ''}`);
      } else outcomes.push(`อ่าน ${profile.characterName} ได้ ${result.count} ชิ้น`);
      await refresh();
    }
    setStatus(outcomes.join(' · '));
  }

  // Any click on the inventory screen outside the detail panel closes it; tiles handle their own open/switch/close.
  root.addEventListener('click', (event) => {
    if (!detailEl.classList.contains('open')) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && (target.closest('#inventory-detail') || target.closest('.inv-tile'))) return;
    closeDetail();
  });
  root.querySelector('#inventory-read-gear').addEventListener('click', () => { void readGear(); });
  root.querySelector('#inventory-preset-save').addEventListener('click', () => {
    const input = root.querySelector('#inventory-preset-name'); const label = input.value.trim().slice(0, 40);
    if (!label) return; const all = loadPresets(); all[label] = JSON.parse(JSON.stringify(filter)); savePresets(all); input.value = ''; refreshPresetSelect(); presetSelect.value = label;
  });
  presetSelect.addEventListener('change', () => { const saved = loadPresets()[presetSelect.value]; if (saved) { filter = { ...blankFilter(), ...saved }; renderAll(); } });
  root.querySelector('#inventory-preset-delete').addEventListener('click', () => { const all = loadPresets(); delete all[presetSelect.value]; savePresets(all); refreshPresetSelect(); });
  const layout = root.querySelector('.inv-layout'); const resizer = root.querySelector('#inventory-resizer');
  const setWidth = (value) => { const width = Math.min(Math.max(value, 260), 720); layout.style.setProperty('--inv-filter-w', `${width}px`); try { localStorage.setItem('lumivara-inventory-filter-width', String(width)); } catch { /* ignore */ } };
  setWidth(Number(localStorage.getItem('lumivara-inventory-filter-width')) || 380);
  resizer.addEventListener('pointerdown', (event) => {
    event.preventDefault(); resizer.setPointerCapture(event.pointerId);
    const left = layout.getBoundingClientRect().left;
    const move = (e) => setWidth(e.clientX - left);
    const up = () => { resizer.removeEventListener('pointermove', move); resizer.removeEventListener('pointerup', up); };
    resizer.addEventListener('pointermove', move); resizer.addEventListener('pointerup', up);
  });
  resizer.addEventListener('keydown', (event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') setWidth(layout.firstElementChild.getBoundingClientRect().width + (event.key === 'ArrowRight' ? 20 : -20)); });
  refreshPresetSelect();
  return { refresh, syncDone: refresh };
}
