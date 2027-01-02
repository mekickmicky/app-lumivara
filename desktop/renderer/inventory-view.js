import cardBonuses from './card-bonuses.json';
import { setIcon } from './icons.js';
import { createInventorySend } from './inventory-send.mjs';
import cardIds from './card-ids.json';
import weaponJobs from './weapon-jobs.json';
const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
const MAIN_STATS = ['str', 'agi', 'vit', 'int', 'dex', 'luk'];
export const SLOT_LABEL = { sword: 'อาวุธ', shield: 'มือซ้าย/ธนู', ammo: 'กระสุน', head: 'หัวบน', face: 'หัวกลาง', mouth: 'หัวล่าง', armor: 'ลำตัว', garment: 'ผ้าคลุม', shoes: 'รองเท้า', accessory1: 'เครื่องประดับ', accessory2: 'เครื่องประดับ', accessory: 'เครื่องประดับ' };
// Both ring slots are one filter choice: a ring's slot follows its type, so choosing one slot would hide half the rings.
const filterSlot = (slot) => /^accessory\d$/.test(slot) ? 'accessory' : slot;
export const SOURCE_LABEL = { storage: 'คลัง', bag: 'กระเป๋า', preset: 'Preset', worn: 'สวมอยู่' };
const PRESET_KEY = 'lumivara-inventory-filter-presets';
const iconCache = new Map();
const GRADE_NAME = ['Common', 'Rare', 'Epic', 'Mythic', 'Perfect'];
const SET_INFO = {};
export const SET_GROUPS = [
  ['common', 'พบบ่อย', [['might', 'Warlord'], ['arcana', 'Archmage'], ['phantom', 'Phantom Dancer'], ['hawkeye', 'Hawkeye'], ['sage', 'Mystic Sage']]],
  ['rare', 'หายาก', [['fortune', 'Lucky Star'], ['bastion', 'Iron Bastion'], ['bloodlord', 'Blood Lord']]],
  ['legend', 'หายากที่สุด', [['executioner', 'Executioner'], ['breaker', 'Armor Breaker'], ['spellbreaker', 'Spell Breaker']]],
];
for (const [rarity, , list] of SET_GROUPS) for (const [id, label] of list) SET_INFO[id] = { name: label, rarity };
const JOB_LIST = ['Novice', 'Swordsman', 'Mage', 'Archer', 'Cleric', 'Merchant', 'Thief', 'Mamushi', 'Nekobaku', 'Kensei', 'Iron Fist', 'Wicked Necromancer', 'The King', 'Sinister', 'Templar', 'HarvestKnight'];
const COMBAT_STATS = ['atk', 'matk', 'def', 'mdef', 'hit', 'flee', 'crit', 'mcrit', 'aspd', 'hp', 'sp', 'maxhp', 'maxsp', 'hpregen', 'spregen', 'movespeed'];
const GROUPS = [['main', 'สเตตัสหลัก'], ['combat', 'สเตตัสต่อสู้'], ['special', 'พิเศษ / %']];
const groupOf = (key) => MAIN_STATS.includes(key) ? 'main' : COMBAT_STATS.includes(key) ? 'combat' : 'special';
const CANON = { atkPct: 'atk%', matkPct: 'matk%', pierce: 'เจาะกาย%', mpierce: 'เจาะเวท%', critDmg: 'ดาเมจคริ%', moveSpeed: 'ความเร็ววิ่ง%', resStun: 'กันสตัน%', resFreeze: 'กันแข็ง%', resBleed: 'กันเลือดไหล%', stunHit: 'โอกาสสตัน%', bleedHit: 'โอกาสเลือดไหล%', freezeHit: 'โอกาสแช่แข็ง%', crushHit: 'โอกาสทุบ%', lifesteal: 'ดูดเลือด%', spRegen: 'spregen', hpRegen: 'hpregen',
  // Names the game's own tooltips use for the same stats.
  'ลดเวลาสตัน%': 'กันสตัน%', 'ลดเวลาแช่แข็ง%': 'กันแข็ง%', 'ลดเวลาเลือดไหล%': 'กันเลือดไหล%', 'คริดาเมจ%': 'ดาเมจคริ%' };
const canonKey = (key) => CANON[key] || String(key).toLowerCase();
const LABEL = { spregen: 'ฟื้น SP', hpregen: 'ฟื้น HP', maxhp: 'Max HP', maxsp: 'Max SP', 'ดาเมจคริ%': 'ดาเมจคริ' };
export const statLabel = (key, withPct = true) => {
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

// Pictures by the end of the item name, as the game's own bag shows them. The slot does not tell: Obsidian and Platinum rings
// share accessory1, Coat and Armor share armor. Weapons not listed use their last word, costumes their whole name.
const NAME_ICON = { 'obsidian ring': 'obsidian_ring', 'platinum ring': 'accessory1', 'emerald ring': 'emerald_ring', 'diamond ring': 'accessory2', 'dagger pair': 'dagger_pair', 'sky skiff': 'sunsail_skiff',
  armor: 'armor', coat: 'coat', cloak: 'garment', muffler: 'muffler', hat: 'head', cap: 'cap', helm: 'helm', glasses: 'face', scarf: 'mouth', boots: 'shoes', quiver: 'ammo' };
export function iconIdsOf(name, slot) {
  const words = String(name).replace(/^\+\d+ /, '').replace(/^(?:I|II|III|IV|V|VI) /, '').replace(/\s*\[.*\]$/, '').toLowerCase().split(' ');
  const last = words.at(-1);
  return [...new Set([NAME_ICON[words.slice(-2).join(' ')] || NAME_ICON[last] || (['sword', 'shield'].includes(slot) ? last : words.join('_').replace(/[^a-z0-9_]/g, '')), slot])].filter(Boolean);
}

// When the oldest part of a character's data was read, if the last sync could not renew it; otherwise 0.
const OLD_SYNC_MS = 30 * 60_000;
function oldSince(snapshot, newestSync) {
  const times = [];
  if (snapshot.syncedAt < newestSync - OLD_SYNC_MS) times.push(snapshot.syncedAt);
  if (snapshot.equipment?.items?.length && snapshot.equipment.readAt < snapshot.syncedAt) times.push(snapshot.equipment.readAt);
  if (snapshot.bagGear?.length && snapshot.bagReadAt < snapshot.syncedAt) times.push(snapshot.bagReadAt);
  return times.length ? Math.min(...times) : 0;
}
const oldText = (time) => `ข้อมูลเก่า ${new Date(time).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;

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
    icons: iconIdsOf(base, gear.slot),
  };
}

const canonStats = (stats) => { const out = {}; for (const [key, value] of Object.entries(stats || {})) out[canonKey(key)] = (out[canonKey(key)] || 0) + value; return out; };
// A piece read inside the game (equipment window or bag). The equipment window gives the set's name only, not its id.
function fromWorn(gear, character) {
  const setId = gear.set || Object.keys(SET_INFO).find((id) => SET_INFO[id].name === gear.setName) || '';
  return {
    key: `${character}:dom:${gear.serial || gear.name}`, character, name: gear.name, base: gear.name.replace(/^\+\d+ /, '').replace(/^(?:I|II|III|IV|V|VI) /, '').replace(/\s*\[.*\]$/, ''),
    refine: gear.refine, tier: gear.tier, grade: gear.grade, gradeName: gear.gradeName, set: setId, setName: gear.setName, setRarity: gear.setRarity || SET_INFO[setId]?.rarity || '',
    jobs: gear.jobs, slot: gear.slot, cards: gear.cards, stats: canonStats(gear.stats), source: gear.source, icons: [gear.icon, gear.slot].filter(Boolean), level: gear.level, gain: canonStats(gear.refineGain), topKeys: new Set(), hasTop: false, twoHand: gear.part === 'twohand', at: gear.at || '', notes: gear.notes || [], gameId: String(gear.serial || ''), gameName: gear.name, locked: gear.locked === true,
    style: gear.rollStat ? gear.rollStat.toUpperCase() : '', roll: gear.rollMax ? `${gear.rollStat.toUpperCase()} ${gear.rollValue}/${gear.rollMax}` : '',
  };
}

const MATCH_STATS = [...MAIN_STATS, 'flee', 'hit', 'def', 'mdef', 'atk', 'matk'];
// The same piece in Explorer and in the game. Their ids never match (Explorer "5F58-FB12-6818", game a UUID) and Explorer
// leaves the prefix out of the name ("Catalyst" is "Runic Catalyst" in the game), so the rolled stats decide.
function samePiece(item, dom) {
  const slot = (value) => String(value || '').replace(/\d$/, '');
  const base = item.base.toLowerCase(); const full = dom.base.toLowerCase();
  return slot(item.slot) === slot(dom.slot) && (item.tier || 0) === (dom.tier || 0) && item.refine === dom.refine
    && (full === base || full.endsWith(` ${base}`)) && MATCH_STATS.every((key) => (item.stats[key] || 0) === (dom.stats[key] || 0));
}

const sameStats = (a, b) => [...new Set([...Object.keys(a.stats), ...Object.keys(b.stats)])].every((key) => (a.stats[key] || 0) === (b.stats[key] || 0));

// Saved items stay on disk when an account is switched to Offline; the pages only show characters that are online now.
export function onlineSnapshots(list, profiles) {
  const online = new Set(profiles.filter((profile) => profile.characterName && !profile.gameOff).map((profile) => profile.characterName.toLowerCase()));
  return list.filter((entry) => online.has(String(entry.characterName ?? entry.character).toLowerCase()));
}

// Every item gets `source` ('storage' | 'bag' | 'preset' | 'worn') and the flags `worn` and `preset`. A piece appears once,
// under its most specific place. Snapshot fields: gear = Explorer, equipment = worn now, bagGear = the game's bag
// (Preset marks), worn = a plain list of in-game pieces for callers that only want those.
export function buildItems(snapshots) {
  const items = [];
  for (const snapshot of snapshots) {
    const explorer = (snapshot.gear || []).map((gear) => fromMcp(gear, snapshot.characterName));
    items.push(...explorer);
    const newer = (readAt) => !(snapshot.syncedAt > (readAt || 0));
    const bagListed = explorer.some((item) => item.source !== 'storage');
    const equipped = snapshot.equipment?.items || [];
    const wornIsNew = newer(snapshot.equipment?.readAt);
    // The equipment window decides what is worn. Explorer's own flags count only when they are newer than the last read.
    const useWorn = equipped.length > 0 && (wornIsNew || !explorer.some((item) => item.source === 'worn'));
    if (useWorn) for (const item of explorer) if (item.source === 'worn') item.source = 'bag';
    const bagGear = [...(snapshot.bagGear || [])].sort((a, b) => (b.source === 'preset') - (a.source === 'preset'));
    const reads = [
      ...(useWorn ? equipped.map((gear) => [gear, wornIsNew]) : []),
      ...bagGear.map((gear) => [gear, newer(snapshot.bagReadAt)]),
      ...(snapshot.worn || []).map((gear) => [gear, true]),
    ];
    const used = new Set(); const seen = new Set(); const listed = explorer.filter((item) => item.source === 'bag');
    for (const [gear, isNew] of reads) {
      if (gear.serial && seen.has(gear.serial)) continue;
      if (gear.serial) seen.add(gear.serial);
      const dom = fromWorn(gear, snapshot.characterName);
      const find = (test) => explorer.find((item) => !used.has(item) && test(item) && samePiece(item, dom));
      // A piece still listed in storage has been taken out since that sync, if the in-game read is the newer one.
      const match = find((item) => item.source === 'bag') || (isNew && dom.tier > 0 && MATCH_STATS.filter((key) => dom.stats[key]).length >= 3 ? find((item) => item.source === 'storage') : null);
      if (match) {
        used.add(match); match.source = dom.source;
        // The id is only trusted when every single stat agrees, because acting on a piece goes by it.
        match.gameId = sameStats(match, dom) ? dom.gameId : ''; match.gameName = dom.name; match.locked = dom.locked;
        match.level ||= dom.level; match.at = dom.at; match.notes = dom.notes;
      } else if (isNew || !bagListed) items.push(dom); // an old read of a piece Explorer no longer lists is left out
    }
    // A full read of the game's bag after the sync: what Explorer still lists there has since been sold, salvaged or stored.
    if (snapshot.bagComplete && newer(snapshot.bagReadAt)) for (const item of listed) if (item.tier > 0 && !used.has(item)) item.source = 'gone';
  }
  for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].source === 'gone') items.splice(i, 1);
  for (const item of items) { item.worn = item.source === 'worn'; item.preset = item.source === 'preset'; }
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
  if (filter.slots.length && !filter.slots.some((slot) => filterSlot(slot) === filterSlot(item.slot))) return false;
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

export const iconFor = (item) => item.icons.map((id) => iconCache.get(id)).find(Boolean);
export async function loadIcons(api, items) {
  const wanted = [...new Set(items.flatMap((item) => item.icons))].filter((id) => /^[a-z0-9_]+$/.test(id) && !iconCache.has(id));
  for (let i = 0; i < wanted.length; i += 100) {
    const chunk = wanted.slice(i, i + 100);
    const found = await api.getItemIcons(chunk);
    for (const id of chunk) iconCache.set(id, found[id] || '');
  }
}

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };

// Full details of one item; shared by the inventory drawer and the worn-equipment panel.
export function buildDetailNodes(item, onClose) {
  const head = el('header', 'inv-d-head');
  const icon = iconFor(item);
  const thumb = el('div', `inv-d-icon tier-${item.tier} grade-${item.grade}`); if (icon) { const img = el('img'); img.src = icon; img.alt = ''; thumb.appendChild(img); }
  const title = el('div', 'inv-d-title'); title.appendChild(el('strong', '', item.name));
  title.appendChild(el('small', '', `Equipment · ${SLOT_LABEL[item.slot] || item.slot}${item.tier ? ` · Tier ${Object.keys(ROMAN)[item.tier - 1]}` : ''}`));
  const close = setIcon(el('button', 'icon-action', ''), 'x'); close.type = 'button'; close.setAttribute('aria-label', 'ปิดรายละเอียด'); close.addEventListener('click', onClose);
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
  for (const line of [item.setName ? `เซต ${item.setName}` : '', item.gradeName ? `คุณภาพ ${item.gradeName}${item.roll ? ` · ${item.roll}` : ''}` : '', item.jobs ? `ใช้ได้โดย ${item.jobs}${item.level ? ` · Lv.${item.level}+` : ''}` : '', item.refine ? `ตีบวก +${item.refine}` : '', ...(item.notes || [])].filter(Boolean)) meta.appendChild(el('div', '', line));
  return [head, owner, box, meta];
}

export function createInventoryView({ api, root, getProfiles, getAllProfiles, setStatus }) {
  const tabsEl = root.querySelector('#inventory-tabs');
  const filtersEl = root.querySelector('#inventory-filters');
  const gridEl = root.querySelector('#inventory-grid');
  const detailEl = root.querySelector('#inventory-detail');
  const presetSelect = root.querySelector('#inventory-preset-select');
  const openState = new Map((() => { try { return Object.entries(JSON.parse(localStorage.getItem(OPEN_KEY) || '{}')); } catch { return []; } })());
  const saveOpen = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify(Object.fromEntries(openState))); } catch { /* ignore */ } };
  const summary = (title, chosen) => { const node = el('summary'); node.appendChild(el('span', 'inv-sum-title', title)); if (chosen.length) node.appendChild(el('span', 'inv-sum-sel', chosen.join(', '))); return node; };
  let snapshots = []; let items = []; let activeTab = 'all'; let filter = blankFilter(); let selectedKey = '';
  // Not on the web page, which has no game.
  const mail = getAllProfiles ? createInventorySend({ api, root, buildItems, getProfiles, getAllProfiles, view: { details: buildDetailNodes, statText: (key, value) => `${statLabel(key, false)} ${value}${key.endsWith('%') ? '%' : ''}`, redraw: () => renderGrid(true), reload: () => refresh({ stay: true }) } }) : null;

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
    const slots = [...new Set(scoped.map((item) => filterSlot(item.slot)).filter(Boolean))];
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
    const newestSync = Math.max(0, ...snapshots.map((snapshot) => snapshot.syncedAt || 0));
    tabsEl.replaceChildren(make('all', 'ทั้งหมด', items.length), ...names.map((name) => {
      const button = make(name, name, items.filter((item) => item.character === name).length);
      const old = oldSince(snapshots.find((snapshot) => snapshot.characterName === name), newestSync);
      if (old) button.append(el('small', 'inv-tab-old', oldText(old)));
      return button;
    }));
  }

  const TILE_STEP = 300;
  let tileObserver = null;
  // stay = same place in the list as before, for when only the data is new.
  function renderGrid(stay = false) {
    const visible = items.filter((item) => mail?.only ? mail.has(item) : (activeTab === 'all' || item.character === activeTab) && matchesFilter(item, filter));
    const picked = Object.entries(filter.stats).filter(([, rule]) => rule.on).map(([key]) => key);
    const score = (item) => picked.reduce((sum, key) => sum + (item.stats[key] || 0), 0);
    visible.sort((a, b) => (picked.length ? score(b) - score(a) : 0) || b.tier - a.tier || b.refine - a.refine || a.name.localeCompare(b.name));
    const makeTile = (item) => {
      const tile = el('button', `inv-tile tier-${item.tier} grade-${item.grade}`); tile.type = 'button'; tile.style.setProperty('--acct', colorFor(item.character));
      tile.title = `${item.name}\n${item.character} · ${SOURCE_LABEL[item.source] || item.source}\n${Object.entries(item.stats).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(' · ')}${item.cards.length ? `\n${item.cards.join(', ')}` : ''}`;
      const icon = item.icons.map((id) => iconCache.get(id)).find(Boolean);
      if (icon) { const img = el('img'); img.src = icon; img.alt = ''; tile.appendChild(img); } else tile.appendChild(el('span', 'inv-noicon', (item.slot || '?').slice(0, 2).toUpperCase()));
      if (item.refine) tile.appendChild(el('b', 'inv-refine', `+${item.refine}`));
      if (item.setName) tile.appendChild(el('b', `inv-badge set-${item.setRarity}`, item.setName));
      else if (item.gradeName) tile.appendChild(el('b', 'inv-badge grade', `${item.gradeName}${item.style ? ` ${item.style}` : ''}`));
      else if (item.tier) tile.appendChild(el('b', 'inv-badge grade', `Tier ${Object.keys(ROMAN)[item.tier - 1]}`));
      mail?.paint(tile, item);
      tile.addEventListener('click', () => { if (mail?.active) mail.toggle(item, tile); else if (selectedKey === item.key) closeDetail(); else renderDetail(item); });
      return tile;
    };
    // Thousands of tiles at once are slow, so they are added in steps while scrolling. The end marker asks for the next step.
    tileObserver?.disconnect();
    const end = el('i', 'inv-grid-end'); let shown = 0;
    const addTiles = () => { end.before(...visible.slice(shown, shown + TILE_STEP).map(makeTile)); shown += TILE_STEP; };
    const top = stay ? gridEl.scrollTop : 0; const before = stay ? gridEl.querySelectorAll('.inv-tile').length : 0;
    gridEl.replaceChildren(end);
    do addTiles(); while (shown < before && shown < visible.length);
    gridEl.scrollTop = top;
    tileObserver = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      addTiles();
      tileObserver.unobserve(end);
      if (shown < visible.length) tileObserver.observe(end); // observing again also reports a marker that is still in view
    }, { root: gridEl, rootMargin: '600px 0px' });
    if (shown < visible.length) tileObserver.observe(end);
    root.querySelector('#inventory-count').textContent = `${visible.length.toLocaleString('th-TH')} ชิ้น${picked.length ? ` · เรียงตาม ${picked.map((key) => statLabel(key)).join(' + ')} มากไปน้อย` : ''}`;
  }

  function closeDetail() { selectedKey = ''; detailEl.classList.remove('open'); }
  function renderDetail(item) {
    selectedKey = item.key; detailEl.classList.add('open');
    detailEl.replaceChildren(...buildDetailNodes(item, closeDetail));
  }

  async function renderAll(stay = false) {
    renderTabs(); renderFilters(); renderGrid(stay);
  }

  async function refresh({ stay = false } = {}) {
    const chosen = presetSelect.value; refreshPresetSelect(); presetSelect.value = chosen; if (presetSelect.selectedIndex < 0) presetSelect.value = ''; // saved ones may have come from another computer
    snapshots = onlineSnapshots(await api.listInventory(), getProfiles());
    items = buildItems(snapshots); mail?.loaded(items);
    if (activeTab !== 'all' && !snapshots.some((snapshot) => snapshot.characterName === activeTab)) activeTab = 'all';
    renderAll(stay);
    await loadIcons(api, items);
    renderGrid(stay);
    setStatus(snapshots.length ? '' : 'ยังไม่มีข้อมูลของตัวละครที่ออนไลน์ กด "ซิงก์ข้อมูล"');
  }

  const gameWarnings = (game) => (game?.skipped ? [`ข้ามของสวมใส่/Preset (${game.message})`]
    : [...(game?.message ? [`อ่านของในเกมไม่ได้: ${game.message}`] : []), ...(game?.warnings || [])]);

  // The bar counts finished reads, not time: three per online account, in this order. An account whose game page is closed skips the last two.
  // After a sync it stays at 100% in place of the status line (the dialog's grid has one row for the two of them); warnings go under it.
  const SYNC_STEPS = [['explorer', 'คลัง/กระเป๋า'], ['worn', 'สวม'], ['preset', 'Preset']];
  const progressEl = root.querySelector('#inventory-progress');
  const showBar = (on) => { progressEl.hidden = !on; root.querySelector('#inventory-status').hidden = on; };
  const setSyncing = (on) => { syncing = on; root.querySelector('#inventory-sync').disabled = on; mail?.block(on); };
  function drawProgress(part, text, warnings = []) {
    progressEl.querySelector('progress').value = part;
    progressEl.querySelector('span').textContent = `ซิงก์ ${Math.floor(part * 100)}%${text ? ` · ${text}` : ''}`;
    const warnEl = progressEl.querySelector('.inv-warn'); warnEl.textContent = warnings.join('\n'); warnEl.hidden = !warnings.length;
  }
  function showProgress(accountIndex, accountCount, name, step) {
    const total = accountCount * SYNC_STEPS.length;
    const done = accountIndex * SYNC_STEPS.length + step;
    drawProgress(done / total, done < total ? `กำลังอ่าน ${name} (${SYNC_STEPS[step][1]})` : 'กำลังแสดงผล');
  }

  // One account at a time, online accounts only.
  let syncing = false;
  async function sync() { // true when something was read
    if (syncing || mail?.busy) return false;
    const profiles = getProfiles().filter((profile) => profile.characterName && !profile.gameOff);
    if (!profiles.length) { showBar(false); setStatus('ไม่มีตัวละครที่ออนไลน์ให้ซิงก์'); return false; }
    const warnings = [];
    let current = null; // the account being read
    const stopListening = api.onInventorySyncProgress(({ accountId, step }) => {
      const index = SYNC_STEPS.findIndex(([id]) => id === step);
      if (current?.id === accountId && index >= 0) showProgress(current.index, profiles.length, current.name, index);
    });
    setSyncing(true); showBar(true);
    try {
      for (const [index, profile] of profiles.entries()) {
        const name = profile.characterName;
        // Switched off or removed since the sync began. This must not reach main: inventory:sync deletes the saved items of an offline account.
        if (!getProfiles().some((item) => item.id === profile.id && !item.gameOff)) { showProgress(index + 1, profiles.length, profiles[index + 1]?.characterName, 0); continue; }
        current = { id: profile.id, index, name };
        showProgress(index, profiles.length, name, 0);
        try {
          const result = (await api.syncInventory(profile.id))?.results?.[0];
          if (!result) throw new Error('ไม่ได้รับผลลัพธ์');
          const problems = [...(result.ok ? [] : [`ดึงคลัง/กระเป๋าไม่ได้: ${result.error}`]), ...gameWarnings(result.game)];
          if (problems.length) warnings.push({ name, text: problems.join(' · ') });
        } catch (error) { console.warn(`inventory: sync ${name} failed`, error); warnings.push({ name, text: `ซิงก์ไม่สำเร็จ: ${error.message || error}` }); }
        finally { current = null; showProgress(index + 1, profiles.length, profiles[index + 1]?.characterName, 0); }
        if (index < profiles.length - 1) await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      try { await refresh({ stay: true }); }
      catch (error) { console.warn('inventory: showing the synced items failed', error); warnings.push({ name: 'หน้าคลัง', text: `แสดงผลไม่สำเร็จ: ${error.message || error}` }); }
    } finally { stopListening(); setSyncing(false); }
    const newestSync = Math.max(0, ...snapshots.map((snapshot) => snapshot.syncedAt || 0));
    drawProgress(1, '', warnings.map(({ name, text }) => {
      const snapshot = snapshots.find((item) => item.characterName.toLowerCase() === name.toLowerCase());
      const old = snapshot ? oldSince(snapshot, newestSync) : 0;
      return `⚠ ${name}: ${text}${old ? ` · ${oldText(old)}` : ''}`;
    }));
    return true;
  }

  // Any click on the inventory screen outside the detail panel closes it; tiles handle their own open/switch/close.
  root.addEventListener('click', (event) => {
    if (!detailEl.classList.contains('open')) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && (target.closest('#inventory-detail') || target.closest('.inv-tile'))) return;
    closeDetail();
  });
  root.querySelector('#inventory-preset-save').addEventListener('click', () => {
    const input = root.querySelector('#inventory-preset-name'); const label = input.value.trim().slice(0, 40);
    if (!label) return; const all = loadPresets(); all[label] = JSON.parse(JSON.stringify(filter)); savePresets(all); input.value = ''; refreshPresetSelect(); presetSelect.value = label;
  });
  presetSelect.addEventListener('change', () => { const saved = loadPresets()[presetSelect.value]; if (saved) { filter = { ...blankFilter(), ...saved }; filter.slots = [...new Set(filter.slots.map(filterSlot))]; renderAll(); } });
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
  return {
    refresh, sync, state: () => (mail?.busy ? 'busy' : mail?.active ? 'asking' : ''),
    closeInner() { const open = detailEl.classList.contains('open'); closeDetail(); if (!open && mail?.active && !mail.busy) { mail.leave(); return true; } return open; },
  };
}
