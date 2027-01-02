// "ถามก่อน": pieces the rules would sell but are not sure about. They are held until the user answers, and pieces with the same reason
// and similar stats are answered together (2027-01-01). Pure: no DOM, no storage.
import { MAIN_STATS, setIdOf } from './set-builder-core.mjs';
import { facts } from './armor-rules.mjs';

const ASK_FROM = 100_000; // dearer than this is always asked about
const NEAR_FROM = 50_000; // one point short of a keep rule: asked from here
const LEGENDARY = new Set(['breaker', 'spellbreaker', 'executioner']);
const COMMON = new Set(['might', 'arcana', 'bastion', 'phantom']);
const WANTED = ['atk%', 'matk%', 'เจาะกาย%', 'เจาะเวท%', 'ดาเมจคริ%'];
// In this order: the first one that fits names the group.
export const ASK_REASONS = {
  stale: 'ของเปลี่ยนไปหลังจากที่คุณเลือกไว้', better: 'ไม่แพ้ชิ้นที่ใส่หรืออยู่ใน Preset', fewKept: 'ออฟน้อย แต่กติกาเดิมให้เก็บ', noPrice: 'ไม่มีราคาให้เทียบ', staff: 'ไม้เท้าสองมือ ราคายังเชื่อไม่ได้', good: 'กำลังจะขาย Silver แต่สเตตัสสูง',
  odd: 'สเตตัสหลักสูง 2 ตัวแต่ไม่เข้ากติกาเก็บ', point: 'ขาดแต้มเดียวจะเข้ากติกาเก็บ', fourth: 'เข้ากติกาเก็บ แต่มีที่ดีกว่าแล้ว 3 ชิ้น', line: 'ขาดออฟเดียวจะเข้ากติกาเก็บ',
  twinOdd: 'ชุดที่ต้องมีสเตตัสหลัก 17+ สองตัว มีครบแต่ไม่ตรงสาย', twin5: 'ชุดทั่วไป 5 ออฟ สเตตัสหลัก 18 สองตัว แต่ไม่ตรงสาย', unfit4: '4 ออฟ สเตตัสหลัก 14 ขึ้นไป 2 ตัว แต่ไม่ตรงสาย',
  dear: 'ราคาประเมินเกิน 100,000', narrow: 'ราคาเทียบมาจากยอดขายกลุ่มเล็กราคาเดียว', mixed: 'ราคาเทียบรวมอาวุธมือเดียวกับสองมือ',
};

const nearArmor = (set, get, count) => {
  const { useful } = facts(set, get, count); const [best, second] = MAIN_STATS.map(get).sort((a, b) => b - a);
  if (LEGENDARY.has(set)) {
    const spell = set === 'spellbreaker';
    return { point: spell ? count >= 4 && useful === 17 : count === 5 && useful === 16, line: count === 5 || (count === 4 && !spell && useful >= 17) || (count === 3 && spell && useful >= 18) };
  }
  if (COMMON.has(set)) return { point: ['bastion', 'phantom'].includes(set) && Math.min(get('vit'), get('agi')) === 16, line: false };
  return { point: count >= 6 && ((best === 17 && second === 17) || (best === 18 && second === 16)), line: count === 5 && best === 18 && second >= 17 };
};

// What worn and Preset pieces rolled, for "at least as good as what the character uses".
const typeOf = (item) => item.base.split(' ').pop(); const placeOf = (item) => `${item.character}|${item.slot.replace(/\d$/, '')}`;
export function usedPieces(items, rollOf) {
  const used = new Map();
  for (const item of items) {
    if (!(item.worn || item.preset) || item.tier !== 6) continue;
    const place = placeOf(item); if (!used.has(place)) used.set(place, []);
    used.get(place).push({ item, roll: rollOf(item) });
  }
  return used;
}
function beatsUsed({ item, roll }, used) {
  const set = setIdOf(item); const armor = !['sword', 'shield', 'ammo', 'accessory'].includes(item.slot.replace(/\d$/, ''));
  return (used.get(placeOf(item)) || []).some((own) => {
    if (armor ? !set || setIdOf(own.item) !== set : typeOf(own.item) !== typeOf(item)) return false;
    const now = own.roll.lines; const next = roll.lines;
    if (!own.roll.mains.length || own.roll.mains.some((key) => (next[key] || 0) < now[key]) || WANTED.some((key) => (next[key] || 0) < (now[key] || 0)) || ['flee', 'hit'].some((key) => now[key] && !next[key])) return false;
    return own.roll.mains.some((key) => next[key] > now[key]) || WANTED.some((key) => (next[key] || 0) > (now[key] || 0)) || roll.count > own.roll.count;
  });
}

const band = (price) => (!price ? 0 : price > 300_000 ? 300_000 : price > ASK_FROM ? 100_000 : price >= 30_000 ? 30_000 : 1);
const BAND_TEXT = { 0: 'ไม่มีราคา', 1: 'ต่ำกว่า 30,000', 30_000: '30,000–100,000', 100_000: 'เกิน 100,000', 300_000: 'เกิน 300,000' };
const FAMILY = { staff: 'ไม้เท้าสองมือ', '1H magic': 'อาวุธเวทมือเดียว', 'phys weapon': 'อาวุธกายภาพ', 'magic off': 'มือซ้ายสายเวท', 'phys off': 'มือซ้ายสายกายภาพ', ammo: 'กระสุน' };

// row: one the rules send to the market or the shop, with worth; hand = its verdict from hand-rules.mjs, if it is no armour.
// Returns null when the rules are sure, otherwise { reasons, reason, key, title }.
export function askAbout(row, used, hand, stale) {
  const { item, roll, worth, category } = row; const get = (key) => roll.lines[key] || 0; const { best, second } = roll;
  const near = hand ? { point: hand.point, line: false } : nearArmor(setIdOf(item), get, roll.count); const price = worth.price;
  const tests = {
    stale, better: beatsUsed(row, used), noPrice: !worth.sales, staff: hand?.facts.family === 'staff' && category === 'shop' && hand.facts.special > 0, good: category === 'shop' && (best >= 18 || (best >= 17 && second >= 15)),
    odd: second >= 17 && best + second >= 35 && !hand?.wants && (Boolean(hand) || row.auto.odd === true), point: near.point && price >= NEAR_FROM, fourth: Boolean(hand?.wants), line: near.line,
    dear: price > ASK_FROM, narrow: worth.sales > 0 && worth.sales < 20 && worth.mid <= worth.low * 1.05, mixed: category === 'market' && hand?.facts.family === 'phys weapon' && item.twoHand === true,
  };
  if (category === 'shop' && hand && !worth.sales && !hand.facts.special && best < 17 && second < 15) tests.noPrice = false; // nothing in it that anyone looks for
  // Armour with few lines has a fixed rule whatever it is estimated at, so nothing about its price is a question.
  const { few } = row.auto; if (few) for (const id of Object.keys(tests)) if (!['stale', 'better'].includes(id)) delete tests[id];
  // The user set the prices of most other armour too: only what is not about the price stays a question.
  const { rule } = row.auto; if (rule) for (const id of ['noPrice', 'good', 'narrow', 'dear', ...(['weak4', 'twin', 'twinOdd', 'weakTwin', 'twin5', 'plain5', 'phantomInt', 'iron6'].includes(rule) ? ['odd', 'point', 'line'] : [])]) delete tests[id];
  Object.assign(tests, { fewKept: few === 'kept', twinOdd: rule === 'twinOdd', twin5: rule === 'twin5', unfit4: rule === 'unfit4' });
  const reasons = Object.keys(ASK_REASONS).filter((id) => tests[id]);
  if (!reasons.length) return null;
  if (reasons[0] === 'twinOdd') return { reasons, reason: 'twinOdd', key: 'twinOdd', title: 'Mystic · Hawkeye · Lucky · Blood Lord 17+ สองตัว ไม่ตรงสาย' };
  if (reasons[0] === 'twin5') return { reasons, reason: 'twin5', key: 'twin5', title: 'ชุดทั่วไป 5 ออฟ 18 สองตัว' };
  if (reasons[0] === 'unfit4') return { reasons, reason: 'unfit4', key: 'unfit4', title: 'ชุด 4 ออฟ ไม่ตรงสาย' };
  if (reasons[0] === 'fewKept') return { reasons, reason: 'fewKept', key: 'fewKept', title: 'ชุด 3–4 ออฟ ที่กติกาเดิมให้เก็บ' };
  const family = hand ? hand.facts.family : setIdOf(item) || item.setName || '-'; const money = band(price);
  const what = hand ? FAMILY[family] || `แหวน ${family}` : item.setName || family;
  return { reasons, reason: reasons[0], key: [reasons[0], family, money, category].join('|'), title: `${what} · ${BAND_TEXT[money]}` };
}

// Never answered by an earlier answer: a changed piece, and one that may replace what the character uses.
export const ALWAYS_ASKED = new Set(['stale', 'better']);
// An answer given earlier to the same group. A piece dearer than any the user saw then is asked about again.
export const answerFor = (answers, ask, price) => {
  const answer = ask && !ALWAYS_ASKED.has(ask.reason) && !ask.reasons.includes('better') && Object.hasOwn(answers || {}, ask.key) ? answers[ask.key] : null;
  if (!answer || !['keep', 'market', 'shop'].includes(answer.category)) return null;
  return answer.category === 'keep' || (price || 0) <= (Number(answer.max) || 0) ? answer : null;
};
