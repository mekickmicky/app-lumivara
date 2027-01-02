// The rules for Tier VI set armour that is not refined and has no card (user, 2026-12-29; few lines go to the shop and the user's own prices, 2027-01-02): what to keep, what the rest sells for and
// how many to list in a week. Pure: no DOM, no storage. armor-price-table.json holds what such pieces sold for and the cheapest
// listings the user found in the market; it does not change by itself.
import { MAIN_STATS } from './set-builder-core.mjs';

export const MARKET_FROM = 10_000; // what a piece must bring to be worth a listing; the merchant pays at most 100
const UNDERCUT = 0.85; // the user lists 15% below the others
const BEST_KEPT = 3; // per slot, set and account, as spares for rerolling
const WEEK_SHARE = 0.25; // of what the whole market buys in a week; more would only sit there
const MIN_SALES = 5;
// The user's own prices (2027-01-02), because Silver moved between a player's characters makes the sales look dear. [asked, never below].
// full = a fitting main stat at 18, by number of lines; pair = two main stats, one of them fitting; plain6 = six lines with neither.
const PRICES = {
  full: { 6: [50_000, 30_000], 5: [40_000, 30_000], 4: [30_000, 30_000] }, pair: [20_000, 20_000], highPair: [30_000, 20_000], plain6: [1_000, 500],
  phantomInt: [30_000, 30_000], iron6: [200_000, 200_000], few: { 4: [15_000, 5_000], 3: [10_000, 5_000], 2: [5_000, 5_000] },
};
const PAIR_AT_FIVE = true; // false: five lines of the common sets sell only with a fitting main stat at 18
const ASK_TWIN_18 = true; // five lines of the common sets with two main stats at 18 that do not fit are asked about; false: to the shop
export const IRON_AT_ONCE = 5; // six-line Iron Bastion is listed a few at a time (user, 2027-01-02: "ลองลงทีละน้อย")
// Four sets go to the market only with two main stats this high, whatever else they have; the rest goes to the shop (user, 2027-01-02:
// "ต้อง stat 17,17 + เท่านั้นถึงจะลงขาย ที่เหลือลง silver"). When neither fits the set the user is asked.
const TWIN_ONLY = new Set(['sage', 'hawkeye', 'fortune', 'bloodlord']); const TWIN_FROM = 17;
const PAIR_FROM = 14; const HIGH_PAIR_FROM = 16;
const DEAR = new Set(['executioner', 'breaker', 'spellbreaker', 'bastion']);
// The main stats that make a piece of the set sell: the user's words, for the others what the set's bonus is good for (set-builder-core.mjs).
// Iron Bastion counts by pairs.
const FITTING = { might: ['str', 'dex'], arcana: ['int'], phantom: ['str', 'dex', 'int'], hawkeye: ['str', 'dex', 'int'], sage: ['int'], fortune: ['str', 'int', 'dex'], bloodlord: ['str', 'int', 'dex'], executioner: ['str', 'dex', 'int'], breaker: ['str'], spellbreaker: ['int'] };
const IRON_PAIRS = [['vit', 'agi'], ['int', 'vit']];
const LEGENDARY = new Set(['breaker', 'spellbreaker', 'executioner']);
// The stats the players of a set look for. For the sets that are not here every main stat counts.
const USEFUL = { breaker: ['str', 'vit', 'dex'], spellbreaker: ['int'], executioner: ['str', 'dex', 'int'], might: ['str', 'dex'], arcana: ['int'], bastion: ['vit', 'agi', 'int'], phantom: ['str', 'dex', 'agi', 'int'] };
const RARITY = { might: 'c', arcana: 'c', phantom: 'c', hawkeye: 'c', sage: 'c', fortune: 'r', bastion: 'r', bloodlord: 'r', executioner: 'l', breaker: 'l', spellbreaker: 'l' };
const PAIRS = new Set(['agi+str', 'str+vit', 'dex+int', 'int+luk', 'agi+int', 'int+str', 'agi+dex', 'dex+luk', 'agi+vit']);
const LEVELS = ['none', 'low', '13', '15', '17', '18'];

const levelOf = (value) => (value >= 18 ? '18' : value === 17 ? '17' : value >= 15 ? '15' : value >= 13 ? '13' : value > 0 ? 'low' : 'none');
const linesOf = (count) => (count <= 3 ? 3 : count);

// get(stat) = the rolled value, count = number of lines with DEF/MDEF.
export function facts(set, get, count) {
  const lead = (USEFUL[set] || MAIN_STATS).reduce((a, b) => (get(b) > get(a) ? b : a));
  return { useful: get(lead), second: Math.max(0, ...MAIN_STATS.filter((key) => key !== lead).map(get)), lines: linesOf(count) };
}

function mustKeep(set, get, count) {
  const { useful } = facts(set, get, count);
  if (LEGENDARY.has(set)) {
    if (count >= 6) return 'เซตตำนาน 6 ออฟ';
    if (set === 'spellbreaker' ? count >= 4 && useful >= 18 : count === 5 && useful >= 17) return `เซตตำนาน ${count} ออฟ สเตตัสตรงสาย ${useful}`;
    return '';
  }
  if (['bastion', 'phantom'].includes(set) && get('vit') >= 17 && get('agi') >= 17) return `VIT ${get('vit')} / AGI ${get('agi')} ที่คุณกำลังหา`;
  if (['might', 'arcana', 'bastion', 'phantom'].includes(set)) return '';
  const [best, second] = MAIN_STATS.map(get).sort((a, b) => b - a);
  return count >= 6 && best >= 18 && second >= 17 ? '6 ออฟ สเตตัสหลัก 18 และรอง 17+' : '';
}
// "ของแบบนี้ ขายไม่ได้เลย" (user, 2027-01-02): 3 lines or fewer, or 4 lines without two main stats, in every set. Goes before prices and market
// rules. Two of them still sell for a little ("ซัก 5k - 15k"): Armor Breaker with STR 18 and Spell Breaker with INT 18. What an older rule
// keeps is held for the user. Returns '' | 'shop' | 'sell' | 'kept'.
const SELLS_ALONE = { breaker: 'str', spellbreaker: 'int' };
export function fewLines(set, get, count) {
  const mains = MAIN_STATS.map(get).filter((value) => value > 0);
  if (count > 4 || (count === 4 && mains.length >= 2)) return '';
  if (SELLS_ALONE[set] && get(SELLS_ALONE[set]) >= 18) return 'sell';
  return mustKeep(set, get, count) ? 'kept' : 'shop';
}
// The user's price, or below the cheapest listing seen of a piece at least as good.
function ownPrice(table, set, get, count, [price, least]) {
  const { useful, second } = facts(set, get, count);
  const listed = Math.min(Infinity, ...table.asks.filter((ask) => ask[0] === set && ask[1] >= count && ask[2] >= useful && ask[3] >= second).map((ask) => ask[4]));
  return listed < price ? Math.max(least, roundDown(listed * UNDERCUT)) : price;
}
// What the user's prices say about a piece that no rule keeps, null for the five-line pieces of the dear sets, which go by sales.
// rule: 'twin' | 'twinOdd' | 'weakTwin' (the four sets of TWIN_ONLY) | 'full' | 'phantomInt' | 'pair' | 'plain6' | 'twin5' | 'plain5' | 'unfit4' | 'weak4' | 'iron6'; range = its price, null = none suggested.
function ownRule(set, get, count) {
  const dear = DEAR.has(set);
  if (!dear && !FITTING[set]) return null;
  if (dear && count >= 6) return { rule: 'iron6', range: PRICES.iron6 }; // the other dear sets keep every six-line piece
  if (dear && count === 5) return null;
  const has = (from) => (set === 'bastion' ? IRON_PAIRS.some((pair) => pair.every((key) => get(key) >= from)) : FITTING[set].some((key) => get(key) >= from && MAIN_STATS.some((other) => other !== key && get(other) >= from)));
  const full = set === 'bastion' ? IRON_PAIRS.some((pair) => pair.every((key) => get(key) > 0) && pair.some((key) => get(key) >= 18)) : FITTING[set].some((key) => get(key) >= 18);
  if (TWIN_ONLY.has(set)) {
    if (MAIN_STATS.filter((key) => get(key) >= TWIN_FROM).length < 2) return { rule: 'weakTwin', range: null };
    return has(TWIN_FROM) ? { rule: 'twin', range: full ? PRICES.full[Math.min(count, 6)] : PRICES.highPair } : { rule: 'twinOdd', range: null };
  }
  if (set === 'phantom' && get('int') >= 18 && get('str') < 18 && get('dex') < 18) return { rule: 'phantomInt', range: PRICES.phantomInt };
  if (full) return { rule: 'full', range: PRICES.full[Math.min(count, 6)] };
  if (has(PAIR_FROM) && (count !== 5 || PAIR_AT_FIVE)) return { rule: 'pair', range: has(HIGH_PAIR_FROM) ? PRICES.highPair : PRICES.pair };
  if (count >= 6) return { rule: 'plain6', range: PRICES.plain6 };
  if (count === 5 && ASK_TWIN_18 && MAIN_STATS.filter((key) => get(key) >= 18).length >= 2) return { rule: 'twin5', range: null };
  if (count === 5) return { rule: 'plain5', range: null };
  return { rule: MAIN_STATS.filter((key) => get(key) >= PAIR_FROM).length >= 2 ? 'unfit4' : 'weak4', range: null };
}
const RULE_TEXT = { twin: `สเตตัสหลัก ${TWIN_FROM}+ สองตัว ตรงสาย`, twinOdd: `สเตตัสหลัก ${TWIN_FROM}+ สองตัว แต่ไม่ตรงสาย`, weakTwin: `ไม่มีสเตตัสหลัก ${TWIN_FROM}+ สองตัว`, phantomInt: 'Phantom Dancer INT 18', full: 'สเตตัสตรงสาย 18', pair: 'สเตตัสหลัก 2 ตัว ตรงสาย', plain6: '6 ออฟ สเตตัสไม่เด่น ลงท้ายคิว', plain5: '5 ออฟ สเตตัสไม่เด่น', twin5: '5 ออฟ สเตตัสหลัก 18 สองตัวแต่ไม่ตรงสาย', unfit4: '4 ออฟ สเตตัสหลัก 2 ตัวแต่ไม่ตรงสาย', weak4: `4 ออฟ สเตตัสหลักไม่ถึง ${PAIR_FROM}/${PAIR_FROM}`, iron6: 'Iron Bastion 6 ออฟ ทยอยลงทีละน้อย' };
// Worth keeping as a spare to reroll.
const isBase = (set, get, count) => LEGENDARY.has(set) && (count === 5 || (set === 'spellbreaker' && count === 4 && get('flee') > 0 && MAIN_STATS.filter(get).length >= 2));

// Narrow to wide; the first group with enough sales is used.
function groupKeys(set, get, count) {
  const { useful, second, lines } = facts(set, get, count); const wide = useful >= 17 ? 'hi' : useful >= 13 ? 'mid' : 'lo';
  return [`0|${set}|${lines}|${levelOf(useful)}|${levelOf(second)}`, `1|${set}|${lines}|${levelOf(useful)}`, `2|${set}|${lines}|${wide}`, `3|${RARITY[set] || '-'}|${lines}|${wide}`];
}
// What pieces like this one sold for: low = a quarter sold for less, mid = half did.
export function soldFor(table, set, get, count) {
  const keys = groupKeys(set, get, count); const level = keys.findIndex((key) => table.groups[key]?.[0] >= MIN_SALES);
  if (level < 0) return { level: 4, sales: 0, low: 0, mid: 0 };
  let [sales, low, mid] = table.groups[keys[level]];
  // Silver moved between a player's own characters makes some weak groups look dear: a weaker piece is never priced above a stronger one of its set.
  const { useful, lines } = facts(set, get, count);
  const stronger = LEVELS.slice(LEVELS.indexOf(levelOf(useful)) + 1).map((name) => `1|${set}|${lines}|${name}`);
  if (LEGENDARY.has(set) && lines < 6) stronger.push(`1|${set}|${lines + 1}|${levelOf(useful)}`);
  if (useful < 17) stronger.push(`3|${RARITY[set] || '-'}|${lines}|hi`);
  for (const key of stronger) if (table.groups[key]?.[0] >= MIN_SALES) { low = Math.min(low, table.groups[key][1]); mid = Math.min(mid, table.groups[key][2]); }
  return { level, sales, low, mid };
}
// The cheapest listing of the same set and lines that is at least as good; 0 = none seen.
function cheapestListed(table, set, get, count) {
  const { useful, second } = facts(set, get, count);
  return Math.min(...table.asks.filter((ask) => ask[0] === set && ask[1] === count && ask[2] >= useful && ask[3] >= second).map((ask) => ask[4]), Infinity);
}
const roundDown = (value) => { const step = value >= 100_000 ? 10_000 : value >= 10_000 ? 1000 : 100; return Math.floor(value / step) * step; };

export function priceArmor(table, set, get, count) {
  const sold = soldFor(table, set, get, count); const listed = cheapestListed(table, set, get, count);
  const bySales = roundDown((sold.level <= 1 ? sold.mid : sold.low) * UNDERCUT); const byListing = listed < Infinity ? roundDown(listed * UNDERCUT) : Infinity;
  // Better ones are listed for next to nothing although such pieces used to sell: wait instead of following them down.
  const flooded = byListing < MARKET_FROM && sold.mid >= MARKET_FROM;
  const price = flooded ? roundDown(sold.low * UNDERCUT) : Math.min(bySales, byListing);
  return { ...sold, listed: listed < Infinity ? listed : 0, flooded, price: sold.sales ? Math.max(price, 100) : 0 };
}

const PAIR = (a, b) => [a, b].sort().join('+');
// Two high stats no class uses together: rare enough to look at by hand.
function oddPair(set, get) {
  const high = MAIN_STATS.filter((key) => get(key) >= 16);
  return high.length > 1 && !high.some((a, i) => high.slice(i + 1).some((b) => PAIRS.has(PAIR(a, b)) || (set === 'bastion' && PAIR(a, b) === 'int+vit')));
}

const short = (value) => Number(value).toLocaleString('en-US');
export const basisText = (worth, table) => [
  worth.sales ? `ขายจริง ${short(worth.low)}–${short(worth.mid)} (${short(worth.sales)} ชิ้น ${day(table.sales.from)}–${day(table.sales.to)})` : 'ยอดขายเทียบน้อยกว่า 5 ชิ้น',
  worth.listed ? `ตั้งขายถูกสุด ${short(worth.listed)} (${day(table.listed.at)})` : ''].filter(Boolean).join(' · ');
const day = (text) => `${Number(text.slice(8))}/${Number(text.slice(5, 7))}`;

// pieces: every such piece of every account, never a filtered list: { id, set, get, count, owner, slot, hand }, hand = the user's own
// category or ''. Returns id -> { category, reason, unsure, worth }.
export function judgeArmors(pieces, table) {
  const spares = new Map(); const out = new Map();
  for (const piece of pieces) {
    const { set, get, count, hand } = piece; const worth = priceArmor(table, set, get, count); const few = fewLines(set, get, count); const kept = few ? '' : mustKeep(set, get, count);
    const own = few || kept ? null : ownRule(set, get, count); let verdict;
    if (few === 'sell') { verdict = { category: 'market', reason: `${count} ออฟ ${SELLS_ALONE[set].toUpperCase()} ${get(SELLS_ALONE[set])} ราคาตามที่คุณกำหนด`, unsure: false, few, priced: true }; Object.assign(worth, { price: ownPrice(table, set, get, count, PRICES.few[Math.max(2, count)]), flooded: false }); }
    else if (few) { worth.price = 0; verdict = { category: 'shop', reason: count === 4 ? '4 ออฟ มีสเตตัสหลักไม่ถึง 2 ตัว' : `${count} ออฟ`, unsure: false, few }; }
    else if (kept) verdict = { category: 'keep', reason: kept, unsure: false };
    else if (own) {
      const price = own.range ? ownPrice(table, set, get, count, own.range) : 0;
      verdict = { category: ['weak4', 'plain5', 'weakTwin'].includes(own.rule) ? 'shop' : 'market', reason: `${RULE_TEXT[own.rule]}${own.range ? ' · ราคาตามที่คุณกำหนด' : ''}`, unsure: false, rule: own.rule, priced: Boolean(own.range), odd: oddPair(set, get) };
      Object.assign(worth, { price, flooded: false }); // 0 = the user sets the price
    }
    else if (!worth.sales) verdict = { category: 'keep', reason: 'ยังไม่มียอดขายให้เทียบ ดูเองก่อน', unsure: true };
    else if (oddPair(set, get)) verdict = { category: 'market', reason: 'สเตตัสสูง 2 ตัวแต่ไม่ตรงสาย', unsure: false, odd: true }; // ask-rules.mjs asks about the high ones
    else if (Math.max(worth.low, worth.mid) < MARKET_FROM) verdict = { category: 'shop', reason: 'ราคาไม่คุ้มลงตลาด', unsure: false };
    else verdict = { category: 'market', reason: worth.flooded ? 'ตลาดล้น รอราคาฟื้น' : 'ขายได้', unsure: false };
    // Below the limit the fee and the wait are not worth it, so that is the least to ask.
    if (verdict.category === 'market' && !few && !own) worth.price = Math.max(worth.price, MARKET_FROM);
    out.set(piece.id, { ...verdict, worth });
    if (!LEGENDARY.has(set)) continue;
    const place = [piece.owner, set, piece.slot].join('|'); if (!spares.has(place)) spares.set(place, { kept: 0, pool: [] });
    const spare = spares.get(place);
    if (hand ? hand === 'keep' : kept) spare.kept += 1; else if (!hand && isBase(set, get, count)) spare.pool.push(piece);
  }
  const rank = ({ set, get, count }) => { const { useful, second } = facts(set, get, count); return useful * 10_000 + second * 100 + count; };
  for (const { kept, pool } of spares.values()) {
    pool.sort((a, b) => rank(b) - rank(a) || (a.id < b.id ? -1 : 1));
    for (const piece of pool.slice(0, Math.max(0, BEST_KEPT - kept))) Object.assign(out.get(piece.id), { category: 'keep', reason: `ดีสุด ${BEST_KEPT} ชิ้นในช่องนี้ เก็บไว้รีออฟ`, unsure: false });
  }
  return out;
}

export function queueGroup(set, get, count) {
  const { useful, lines } = facts(set, get, count);
  return `${set}|${lines}|${useful >= 17 ? '17' : useful >= 13 ? '13' : '0'}`;
}
// Which market pieces to list now, over all accounts together. pieces: { id, set, get, count, worth, last }; listed: group -> pieces
// listed in the last week. last = the cheap six-line pieces: they wait as long as anything dearer is there to list. Returns id -> 'now' | 'wait'.
export function queueArmors(pieces, table, listed = {}) {
  const groups = new Map(); const dearer = pieces.some((piece) => !piece.last);
  for (const piece of pieces) { const key = queueGroup(piece.set, piece.get, piece.count); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(piece); }
  const out = new Map();
  for (const [key, list] of groups) {
    const week = table.weekly[key] || 0; let room = (week ? Math.max(1, Math.floor(week * WEEK_SHARE)) : 0) - (listed[key] || 0);
    const rank = ({ set, get, count, worth }) => { const { useful, second } = facts(set, get, count); return [worth.price, useful, second]; };
    const ranks = new Map(list.map((piece) => [piece, rank(piece)]));
    list.sort((a, b) => { const [x, y] = [ranks.get(a), ranks.get(b)]; return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || (a.id < b.id ? -1 : 1); });
    for (const piece of list) { const now = room > 0 && !piece.worth.flooded && !(piece.last && dearer); if (now) room -= 1; out.set(piece.id, now ? 'now' : 'wait'); }
  }
  return out;
}
