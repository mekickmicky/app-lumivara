// The rules for Tier VI rings, weapons, off-hand and ammo that are not refined and have no card (2027-01-01): what to keep, what the
// rest sells for. Pure: no DOM, no storage. hand-price-table.json holds what such pieces sold for; it does not change by itself.
import { MAIN_STATS } from './set-builder-core.mjs';

const MARKET_FROM = 10_000; // what a piece must bring to be worth a listing
const UNDERCUT = 0.85;
const BEST_KEPT = 3; // per kind (type and build) and character
const MIN_SALES = 8; const MIN_STAFF_SALES = 3; // few two-handed staffs are sold, and no other weapon tells their price
const PHYSICAL = ['atk%', 'เจาะกาย%', 'ดาเมจคริ%'];
const MAGIC = ['matk%', 'เจาะเวท%', 'ดาเมจคริ%'];
const TWO_WORDS = /(Neko Flask|Royal Tablet|Twin Pistols|Lionheart Aegis|Viper Kunai|Dagger Pair|Plague Lantern|\S+)$/;
const TANK = /(Quarterstaff|Plague Lantern|Lionheart Aegis)$/;

const isRing = (slot) => slot.startsWith('accessory');
const ringOf = (get) => (get('mcrit') ? 'Emerald' : get('matk') ? 'Diamond' : get('crit') ? 'Obsidian' : get('atk') ? 'Platinum' : 'ring?');

// get(key) = the rolled value, main stats of two-handers as for one hand. Also used on the sales when the table is made.
export function handFacts({ slot, staff, get }) {
  const ring = isRing(slot); const type = ring ? ringOf(get) : ''; const magic = ring ? ['Emerald', 'Diamond'].includes(type) : get('matk') > 0;
  const family = ring ? type : slot === 'ammo' ? 'ammo' : slot === 'sword' ? (magic ? staff ? 'staff' : '1H magic' : 'phys weapon') : magic ? 'magic off' : 'phys off';
  const fitting = magic ? ['int'] : ['str', 'dex']; const mains = MAIN_STATS.map((key) => [key, get(key)]).filter(([, value]) => value).sort((a, b) => b[1] - a[1]);
  const lead = Math.max(0, ...fitting.map(get)); const leadKey = lead ? fitting.find((key) => get(key) === lead) : '';
  return { family, magic, lead, other: mains.find(([key]) => key !== leadKey)?.[1] || 0, special: (magic ? MAGIC : PHYSICAL).some(get) ? 1 : 0, best: mains[0]?.[1] || 0, second: mains[1]?.[1] || 0, group: ring ? 'ring' : slot === 'sword' ? 'weapon' : slot };
}
const levelOf = (f) => (f.lead >= 17 ? String(f.lead) : f.lead >= 15 ? '15' : f.other >= 17 ? 'x17' : f.lead >= 13 ? '13' : f.other >= 15 ? 'x15' : 'lo');
const wideOf = (f) => (f.lead >= 17 ? 'hi' : f.lead >= 15 ? 'mid' : f.best >= 17 ? 'xhi' : 'lo');
// Narrow to wide; the first group with enough sales is used.
export const handKeys = (f) => [`0|${f.family}|${levelOf(f)}|${f.special}|${f.second >= 15 ? 2 : 1}`, `1|${f.family}|${levelOf(f)}|${f.special}`, `2|${f.family}|${wideOf(f)}|${f.special}`, `3|${f.group}${f.magic ? 'M' : 'P'}|${wideOf(f)}|${f.special}`];

const roundDown = (value) => { const step = value >= 100_000 ? 10_000 : value >= 10_000 ? 1000 : 100; return Math.floor(value / step) * step; };
export function priceHand(table, f) {
  const staff = f.family === 'staff'; const keys = handKeys(f).slice(0, staff ? 3 : 4);
  const level = keys.findIndex((key) => table.groups[key]?.[0] >= (staff ? MIN_STAFF_SALES : MIN_SALES));
  if (level < 0) return { level: 4, sales: 0, low: 0, mid: 0, listed: 0, flooded: false, price: 0 };
  let [sales, low, mid] = table.groups[keys[level]];
  // A weaker piece is never priced above a stronger group of the same family.
  for (const name of ['17', '18']) for (const special of f.lead >= 17 ? [1] : [f.special, 1]) {
    const better = table.groups[`1|${staff ? '1H magic' : f.family}|${name}|${special}`];
    if (better?.[0] >= 10 && !(f.special && levelOf(f) === name)) { low = Math.min(low, better[1]); mid = Math.min(mid, better[2]); }
  }
  return { level, sales, low, mid, listed: 0, flooded: false, price: roundDown((sales >= 20 && level <= 1 ? mid : low) * UNDERCUT) };
}

const short = (value) => Number(value).toLocaleString('en-US');
const day = (text) => `${Number(text.slice(8))}/${Number(text.slice(5, 7))}`;
const basis = (worth, table) => (worth.sales ? `ขายจริง ${short(worth.low)}–${short(worth.mid)} (${short(worth.sales)} ชิ้น ${day(table.sales.from)}–${day(table.sales.to)})` : 'ไม่มียอดขายให้เทียบ');

// pieces: every such piece of every account: { id, slot, base, twoHand, get, count, mains, owner, hand }, hand = the user's own category or ''.
// Returns id -> { category, reason, worth, facts, wants, point }. wants = the keep rule it meets; point = one point short of one.
export function judgeHands(pieces, table) {
  const out = new Map(); const kinds = new Map();
  for (const { id, slot, base, twoHand, get, count, mains, owner, hand } of pieces) {
    const f = handFacts({ slot, staff: twoHand, get }); const worth = priceHand(table, f);
    const physical = Math.max(get('str'), get('dex')); const magic = get('int'); const nimble = isRing(slot) ? Math.max(get('agi'), get('vit')) : 0;
    const tank = slot === 'shield' && !/Lantern$/.test(base) ? Math.min(get('vit'), get('agi')) : TANK.test(base) ? Math.min(get('vit'), Math.max(get('int'), get('agi'))) : 0;
    const hasP = PHYSICAL.some(get); const hasM = MAGIC.some(get); const pair = mains.slice(0, 2).map((key) => `${key.toUpperCase()} ${get(key)}`).join(' / ') || 'ไม่มีสเตตัสหลัก';
    const wants = tank >= 17 ? 'tank' : physical >= 15 && hasP ? 'phys' : magic >= 15 && hasM ? 'mag' : nimble >= 16 ? 'nimble' : '';
    const point = !wants && (nimble === 15 || (physical === 14 && hasP) || (magic === 14 && hasM) || tank === 16);
    const sells = wants || f.second >= 15 || f.best >= 17 || (f.special && f.family !== 'staff');
    const market = sells && (!worth.sales || worth.price >= MARKET_FROM);
    const text = { tank: 'สายแทงค์', phys: 'สายกายภาพ', mag: 'สายเวท', nimble: 'แหวน AGI/VIT' }[wants];
    const verdict = { category: market ? 'market' : 'shop', reason: `${wants ? `${text} แต่มีที่ดีกว่าแล้ว ${BEST_KEPT} ชิ้น` : market ? 'ขายได้' : 'ราคาไม่คุ้มลงตลาด'} (${pair}) · ${basis(worth, table)}`, worth, facts: f, wants, point };
    out.set(id, verdict);
    if (!wants) continue;
    const kind = `${owner}|${isRing(slot) ? f.family : base.match(TWO_WORDS)?.[0] || base}|${wants}`; if (!kinds.has(kind)) kinds.set(kind, { kept: 0, pool: [] });
    if (hand === 'keep') kinds.get(kind).kept += 1;
    const own = wants === 'tank' ? tank * 4 : wants === 'nimble' ? nimble * 3 + f.lead : (wants === 'phys' ? physical : magic) * 3;
    const specials = (f.magic ? MAGIC : PHYSICAL).filter(get).length;
    if (!hand) kinds.get(kind).pool.push({ id, rank: specials * 6 + own + f.second + count * 0.5, keep: `${text} ดีสุด ${BEST_KEPT} ชิ้นของชนิดนี้ (${pair})` });
  }
  for (const { kept, pool } of kinds.values()) {
    pool.sort((a, b) => b.rank - a.rank || (a.id < b.id ? -1 : 1));
    for (const { id, keep } of pool.slice(0, Math.max(0, BEST_KEPT - kept))) Object.assign(out.get(id), { category: 'keep', reason: keep });
  }
  return out;
}
