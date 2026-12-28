// Sorts the player's own gear into keep / market / shop / salvage by the user's rules (2026-12-22, rings with AGI/VIT 2026-12-27). No DOM and no game access.
// Items are the ones buildItems() makes for the inventory page.
import { ARMOR_SLOTS, MAIN_STATS, setIdOf } from './set-builder-core.mjs';

export const CATEGORIES = ['keep', 'market', 'shop', 'salvage'];

const TOP_SETS = new Set(['executioner', 'breaker', 'spellbreaker', 'bastion']);
// Few players use these, so they hardly sell on the market (user, 2026-12-22): what is not kept goes to the shop.
const LOW_DEMAND_SETS = new Set(['hawkeye', 'sage', 'fortune']);
// The market rule in the user's words (2026-12-22): the right set with the STR, DEX or INT its class uses sells reasonably well, up to
// about 50k at 17-18 with a nice second stat, best first AGI, VIT, DEX, LUK. Iron Bastion is a tank set, so it has no entry.
const SELLING_STATS = { executioner: ['str', 'dex'], breaker: ['str', 'dex'], spellbreaker: ['int'], might: ['str', 'dex'], arcana: ['int'], phantom: ['str', 'dex'], bloodlord: ['str', 'dex'] };
const SECOND_STATS = ['agi', 'vit', 'dex', 'luk'];
// With one main stat only, the user sent every Armor Breaker piece without STR to the shop.
const SINGLE_STATS = { ...SELLING_STATS, breaker: ['str'] };
// The user listed some of these and passed over others.
const MIXED_STATS = { might: ['agi'], phantom: ['agi'] };
const TANK_SETS = new Set(['phantom', 'bastion']);
const PLAIN = new Set([...MAIN_STATS, 'flee', 'hit', 'def', 'mdef', 'atk', 'matk']); // every other line is a special
const PHYSICAL = ['atk%', 'เจาะกาย%', 'ดาเมจคริ%'];
const MAGIC = ['matk%', 'เจาะเวท%', 'ดาเมจคริ%'];
const FULL = 18; // highest main stat on a Tier VI piece; two-handed weapons show double
const OLD_BAG_MS = 30 * 60_000;
// The merchant pays (base + 5 x all stat points) / 2, at most 100 a piece.
const SHOP_BASE = { head: 60, face: 35, mouth: 25, armor: 120, garment: 50, shoes: 45, sword: 100, shield: 80, accessory1: 75, accessory2: 75, ammo: 10 };

// What the piece rolled: refine bonuses taken off, main stats of two-handed weapons halved so 15 means the same everywhere.
function rollOf(item) {
  const lines = {};
  for (const [key, value] of Object.entries(item.stats || {})) {
    const rolled = Number(value) - (Number(item.gain?.[key]) || 0);
    if (rolled > 0) lines[key] = rolled;
  }
  const doubled = item.twoHand || MAIN_STATS.some((key) => lines[key] > FULL);
  if (doubled) for (const key of MAIN_STATS) if (lines[key]) lines[key] /= 2;
  const mains = MAIN_STATS.filter((key) => lines[key]).sort((a, b) => lines[b] - lines[a]);
  return {
    lines, mains, count: Object.keys(lines).length, best: lines[mains[0]] || 0, second: lines[mains[1]] || 0,
    specials: Object.keys(lines).filter((key) => !PLAIN.has(key)),
  };
}

const verdict = (category, reason, unsure = false) => ({ category, reason, unsure });
const statText = (roll) => roll.mains.slice(0, 2).map((key) => `${key.toUpperCase()} ${roll.lines[key]}`).join(' / ') || 'ไม่มีสเตตัสหลัก';

function judgeArmor(item, roll) {
  const set = setIdOf(item);
  const { lines, mains, count, best, second, specials } = roll;
  const pair = statText(roll);
  if (TOP_SETS.has(set)) {
    if (count >= 6) return verdict('keep', 'เซตท็อป 6 บรรทัด');
    if (count >= 5 && mains.length >= 2) return verdict('keep', `เซตท็อป 5 บรรทัด สเตตัสหลัก 2 ตัว (${pair})`);
    if (best >= FULL) return verdict('keep', `เซตท็อป ${count} บรรทัด แต่มี ${pair}`);
  }
  const pairIsTank = lines.vit && (mains[0] === 'vit' || mains[1] === 'vit') && ['int', 'agi'].some((key) => mains.slice(0, 2).includes(key));
  if (TANK_SETS.has(set) && pairIsTank && second >= 17 && lines.flee && specials.length) return verdict('keep', `สายแทงค์ ${pair} มี FLEE และออปพิเศษ`);
  const single = mains.length === 1; const sellsAlone = SINGLE_STATS[set]?.includes(mains[0]);
  const fits = mains.some((key) => lines[key] >= 15 && SELLING_STATS[set]?.includes(key));
  if (TOP_SETS.has(set)) {
    if (best >= 15 && single && count < 5 && SINGLE_STATS[set] && !sellsAlone) return verdict('shop', `มี ${pair} ตัวเดียว คนใช้เซตนี้ไม่ใช้สเตตัสนี้`);
    if (best >= 15) return verdict('market', `เซตท็อป ${count} บรรทัด ไม่ถึงเกณฑ์เก็บ (${pair})`, count >= 5);
    return verdict('shop', `เซตท็อป ${count} บรรทัด สเตตัสต่ำ (${pair})`);
  }
  if (best >= FULL && mains.length >= 2) return verdict('keep', `มีสเตตัสเต็ม ${pair}`);
  if (best >= 17 && second >= 16) return verdict('keep', `สเตตัสสูงคู่ ${pair}`);
  const [sell, why] = LOW_DEMAND_SETS.has(set) ? ['shop', ' · เซตนี้ขายตลาดยาก'] : ['market', ''];
  if (single && best >= 17 && sellsAlone) return verdict('market', `เซตตรงสาย มี ${pair} ตัวเดียวแต่สูง`);
  if (best >= FULL && SELLING_STATS[set]) return verdict('shop', `มี ${pair} ตัวเดียว คนใช้เซตนี้ไม่ใช้สเตตัสนี้`);
  if (best >= FULL) return verdict(sell, `มี ${pair} ตัวเดียว${why}`, true);
  if ((best >= 17 && second >= 14) || (best >= 16 && second >= 16)) return verdict(sell, `เกือบถึงเกณฑ์เก็บ ${pair}${why}`);
  if (fits && !single) return verdict('market', `เซตและสเตตัสตรงสาย (${pair})`);
  if (count >= 6 && best >= 15 && !single) {
    if (set === 'arcana' && lines.int >= 13) return verdict('market', `6 บรรทัด มี INT ตรงสาย (${pair})`);
    if (MIXED_STATS[set]?.includes(mains[0])) return verdict('shop', `6 บรรทัด แต่สเตตัสนี้คุณเคยเลือกทั้งขายตลาดและขาย Silver (${pair})`, true);
  }
  return verdict('shop', `สเตตัสไม่ถึงเกณฑ์ (${pair})`, Boolean(item.setName) && !set);
}

function judgeHand(item, roll) {
  const { lines, best, second, specials } = roll;
  const has = (keys) => keys.some((key) => lines[key]);
  const physical = Math.max(lines.str || 0, lines.dex || 0); const magic = lines.int || 0;
  const pair = statText(roll);
  if (physical >= 15 && has(PHYSICAL)) return verdict('keep', `สายกายภาพ ${pair}`);
  if (magic >= 15 && has(MAGIC)) return verdict('keep', `สายเวท ${pair}`);
  // User, 2026-12-27: they have few rings with AGI or VIT 16-18. Counts for every ring: Obsidian (crit) and Platinum (atk) are physical, Emerald (mcrit) and Diamond (matk) magic.
  const nimble = ['agi', 'vit'].filter((key) => lines[key] >= 16).map((key) => `${key.toUpperCase()} ${lines[key]}`);
  if (item.slot.startsWith('accessory') && nimble.length) return verdict('keep', `แหวน ${nimble.join(' / ')} ยังมีน้อย`);
  const aegis = /\bLionheart Aegis$/.test(item.base);
  const lantern = /\bPlague Lantern$/.test(item.base);
  if (aegis || lantern || /\bQuarterstaff$/.test(item.base)) {
    const low = Math.min(lines.vit || 0, aegis ? lines.agi || 0 : Math.max(lines.int || 0, lines.agi || 0));
    if (low >= 15) return verdict('keep', `อาวุธสายแทงค์ ${pair}`);
    if (low > 0) return verdict('salvage', `คู่สเตตัสแทงค์แต่ต่ำกว่า 15 (${pair})`, low >= 12);
  }
  if (lantern) return verdict('salvage', `Plague Lantern ไม่ถึงเกณฑ์ (${pair})`, true); // new weapon, hardly any seen yet
  if ((physical >= 13 && has(PHYSICAL)) || (magic >= 13 && has(MAGIC))) return verdict('salvage', `ออปพิเศษตรงสาย แต่สเตตัสไม่ถึง 15 (${pair})`, true);
  if (specials.length && (best >= FULL || (best >= 15 && second >= 15))) return verdict('salvage', `สเตตัสสูง ${pair} แต่ออปพิเศษไม่ตรงสาย`, true);
  if (best >= 17 && second >= 16) return verdict('salvage', `สเตตัสสูงคู่ ${pair} แต่ไม่มีออปพิเศษ`, true);
  return verdict('salvage', specials.length ? `ไม่เข้าเกณฑ์อาวุธ/แหวน (${pair})` : `ไม่มีออปพิเศษ (${pair})`);
}

function judge(item, roll, presetUnknown) {
  // The bag was not read with the last sync, so a Preset piece may still look like an ordinary one. A piece already seen in an
  // earlier read (it has an in-game id) is sorted as usual: the bag is always read again before anything is done to it.
  if (presetUnknown && item.source === 'bag' && !item.gameId) return { ...verdict('keep', 'ยังไม่รู้ว่าอยู่ใน Preset ไหม กด "จัดการของในกระเป๋า" เพื่ออ่านใหม่'), waiting: true };
  if (item.refine > 0 || item.cards.length) return verdict('keep', item.refine > 0 ? `ตีบวก +${item.refine} แล้ว` : 'ใส่การ์ดแล้ว');
  if (item.tier !== 6) return verdict('keep', 'ไม่ใช่ Tier VI ยังไม่มีกติกา');
  if (!roll.count) return verdict('keep', 'อ่านสเตตัสไม่ได้', true);
  if (ARMOR_SLOTS.includes(item.slot)) return judgeArmor(item, roll);
  if (Object.hasOwn(SHOP_BASE, item.slot)) return judgeHand(item, roll);
  return verdict('keep', 'ของชนิดนี้ยังไม่มีกติกา', true);
}

// Best rolls first: the two highest main stats weigh most, then the options the user looks for, then the number of lines.
function scoreOf(item, roll) {
  const wanted = roll.specials.filter((key) => PHYSICAL.includes(key) || MAGIC.includes(key)).length;
  return roll.best * 3 + roll.second * 2 + wanted * 6 + (roll.specials.length - wanted) * 1.5 + roll.count * 2 + item.topKeys.size + (TOP_SETS.has(setIdOf(item)) ? 4 : 0);
}

// Same piece, same text. A choice made earlier only holds while this stays the same (refining or a new card changes it).
function signatureOf(item) {
  const stats = Object.entries(item.stats || {}).map(([key, value]) => `${key}=${value}`).sort().join(',');
  return [item.slot.replace(/\d$/, ''), item.tier, item.refine, item.cards.length, item.base.split(' ').pop().toLowerCase(), stats].join('|');
}

// The class stat that makes the piece sell and the best other main stat next to it.
function sellingPair(set, roll) {
  const fit = (SELLING_STATS[set] || []).filter((key) => roll.lines[key]).sort((a, b) => roll.lines[b] - roll.lines[a])[0];
  if (!fit) return null;
  const second = roll.mains.find((key) => key !== fit);
  return { value: roll.lines[fit], second: second ? roll.lines[second] : 0, rank: second ? SECOND_STATS.indexOf(second) : -1 };
}

// Suggested price: the class stat first, then how high and how wanted the second stat is. Checked against the prices the user typed.
function marketPrice(item, roll) {
  const pair = sellingPair(setIdOf(item), roll);
  if (!pair || pair.value < 15) return roll.best >= 15 ? 10_000 : 2_000;
  const high = pair.value >= 17; const { rank } = pair;
  if (!pair.second) return high ? 15_000 : 10_000;
  if (pair.second >= 14) return high ? [50_000, 50_000, 40_000, 30_000][rank] || 20_000 : [30_000, 30_000, 30_000, 20_000][rank] || 15_000;
  if (pair.second >= 10) return high ? [30_000, 25_000, 20_000, 20_000][rank] || 20_000 : [15_000, 15_000, 10_000, 10_000][rank] || 10_000;
  return high ? 20_000 : 10_000;
}
const shopPrice = (item) => Math.min(100, Math.round(((SHOP_BASE[item.slot] ?? 0) + 5 * Object.values(item.stats || {}).reduce((sum, value) => sum + value, 0)) / 2));

// Characters whose Preset marks cannot be trusted, because their bag was not read inside the game around the last sync.
export function presetUnknownFor(snapshots) {
  return snapshots.filter((snapshot) => !snapshot.bagReadAt || snapshot.bagReadAt < (snapshot.syncedAt || 0) - OLD_BAG_MS).map((snapshot) => snapshot.characterName);
}

// Every piece in bags and storage with its category; worn and Preset pieces are left out.
// Saved signatures may have their stats in another order: it used to follow the language of the computer that saved them.
function inOrder(signature) {
  const text = String(signature || ''); const cut = text.lastIndexOf('|') + 1;
  return text.slice(0, cut) + text.slice(cut).split(',').sort().join(',');
}

// choices: { [id]: { category, character, signature } } saved from earlier changes by the user.
export function sortItems(items, { choices = {}, presetUnknown = [] } = {}) {
  const unknown = new Set(presetUnknown); const seen = new Map();
  const rows = items.filter((item) => !item.worn && !item.preset && ['bag', 'storage'].includes(item.source)).map((item) => {
    const roll = rollOf(item); const auto = judge(item, roll, unknown.has(item.character));
    const nth = (seen.get(item.key) || 0) + 1; seen.set(item.key, nth);
    return { id: nth > 1 ? `${item.key}#${nth}` : item.key, item, roll, auto, category: auto.category, chosen: false, stale: false, choiceId: '',
      signature: signatureOf(item), score: scoreOf(item, roll), marketPrice: marketPrice(item, roll), shopPrice: shopPrice(item) };
  });
  const ids = new Set(rows.map((row) => row.id));
  // A piece that moved between storage and a hidden bag gets another id; the unused choice for an identical piece follows it.
  const loose = Object.entries(choices).filter(([id]) => !ids.has(id)).map(([id, choice]) => [id, choice, inOrder(choice?.signature)]);
  for (const row of rows) {
    let choice = Object.hasOwn(choices, row.id) ? choices[row.id] : null; let choiceId = row.id;
    if (!choice) {
      const at = loose.findIndex(([, value, signature]) => signature === row.signature && value.character === row.item.character);
      if (at >= 0) [[choiceId, choice]] = loose.splice(at, 1);
    }
    if (!choice) continue;
    row.choiceId = choiceId;
    if (inOrder(choice.signature) === row.signature && CATEGORIES.includes(choice.category)) Object.assign(row, { category: choice.category, chosen: true });
    else row.stale = true;
  }
  return rows.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

// Bag pieces that may be acted on now: known by their in-game id and not marked unsure.
export const isReady = (row) => row.item.source === 'bag' && row.category !== 'keep' && Boolean(row.item.gameId) && !isUnsure(row);
export const isUnsure = (row) => !row.chosen && (row.auto.unsure || row.stale);
