// The recommended values of the game's five salvage filters, in one place: the setter and the summary on screen both come from FILTERS.
// A filter handed to the game has the shape game-filters.cjs reads (names of the game's own chips, on or off).
import { setIdOf } from './set-builder-core.mjs';

export const FILTER_NAMES = { auto1: 'ออโต้ ชุด 1', auto2: 'ออโต้ ชุด 2', slot1: 'ช่อง 1 ชุดเกราะ', slot2: 'ช่อง 2 เครื่องประดับ', slot3: 'ช่อง 3 อาวุธ/มือซ้าย/กระสุน' };
export const FILTER_IDS = Object.keys(FILTER_NAMES);

const LEGEND = ['Executioner', 'Armor Breaker', 'Spell Breaker'];
const IRON = 'Iron Bastion';
const MAINS = ['str', 'int', 'dex', 'agi', 'vit', 'luk'];
const FIVE = MAINS.slice(0, 5); // LUK alone does not sell
const SPECIALS = ['atkPct', 'matkPct', 'pierce', 'mpierce', 'critDmg'];
const all = (keys, min, slot = '') => keys.map((key) => [slot, key, min]);

// The fixed values; change them here. kinds = what to salvage, the rest is what stays: the sets and/or that many lines (mode "all" = both),
// or at least `need` of the rules [slot, option, minimum]. Refined, carded, rerolled and traded pieces always stay.
const FILTERS = {
  auto1: { kinds: ['อาวุธ', 'อาวุธมือซ้าย', 'เครื่องประดับ', 'ชุดเกราะ'], mode: 'any', sets: [...LEGEND, IRON], lines: 0, need: 2, rules: [...all(MAINS, 16), ...all(SPECIALS, 1)] },
  auto2: { kinds: ['ชุดเกราะ'], mode: 'any', sets: LEGEND, lines: 5, need: 2, rules: all(MAINS, 16) },
  slot1: { kinds: ['ชุดเกราะ'], mode: 'all', sets: [...LEGEND, IRON], lines: 4, need: 1, rules: all(FIVE, 17) },
  slot2: { kinds: ['เครื่องประดับ'], mode: 'any', sets: [], lines: 0, need: 2, rules: [...all(FIVE, 16), ...all(SPECIALS, 1)] },
  // The game takes the number for "สองมือ" as it is, so it is written doubled there.
  slot3: { kinds: ['อาวุธ', 'อาวุธมือซ้าย'], mode: 'any', sets: [], lines: 0, need: 2, rules: [...all(['str', 'int', 'dex'], 15), ...all(SPECIALS, 1),
    ...['vit', 'agi'].flatMap((key) => [['righthand', key, 15], ['lefthand', key, 15], ['twohand', key, 30]])] },
};

const RULE_LABELS = ['ใช้กับอุปกรณ์ส่วน', 'ออปชั่น', 'ค่าขั้นต่ำ'];
const NAMES = { kinds: ['อาวุธ', 'อาวุธมือซ้าย', 'เครื่องประดับ', 'ชุดเกราะ'], tiers: ['I', 'II', 'III', 'IV', 'V', 'VI'], offhand: ['มือซ้าย'], accessory: ['เครื่องประดับ 1', 'เครื่องประดับ 2'], armour: ['ศีรษะบน', 'ศีรษะกลาง', 'ศีรษะล่าง', 'ลำตัว', 'ผ้าคลุม', 'รองเท้า'] };
const PARTS = { offhand: 'อาวุธมือซ้าย', accessory: 'เครื่องประดับ', armour: 'ชุดเกราะ' };
const on = (names) => names.map((name) => ({ name, on: true }));
// Only what is on is named; main lays it over what the game shows (fitFilter in game-filters.cjs) and stops when a name is not there.
const toGame = (plan) => ({
  kinds: on(plan.kinds), tiers: on(NAMES.tiers), ...Object.fromEntries(Object.entries(PARTS).map(([key, kind]) => [key, on(plan.kinds.includes(kind) ? NAMES[key] : [])])),
  keepMode: plan.mode, invest: on(['ตีบวกแล้ว', 'มีการ์ด', 'สุ่มออฟแล้ว']), goodMode: 'any', rolls: [], lines: String(plan.lines), grade: '0', source: on(['ชิ้นที่ซื้อหรือได้จากผู้เล่นอื่น']), job: false,
  weapons: [], sets: [], setIds: on(plan.sets), need: String(plan.need), twoHand: true, rules: plan.rules.map((rule) => rule.map((value, i) => ({ label: RULE_LABELS[i], value: String(value) }))), skip: [], advanced: true,
});
export function recommended() {
  // The fallback is used when "all" lets go of common pieces with a 17+, which the game does not say clearly: the same sets, kept whole.
  return { filters: Object.fromEntries(FILTER_IDS.map((id) => [id, toGame(FILTERS[id])])), fallback: toGame({ ...FILTERS.slot1, mode: 'any', lines: 0 }) };
}

const OPTION_TEXT = { atkPct: 'ATK%', matkPct: 'MATK%', pierce: 'เจาะกาย', mpierce: 'เจาะเวท', critDmg: 'ดาเมจคริ' };
const SLOT_TEXT = { righthand: 'มือขวา', lefthand: 'มือซ้าย', twohand: 'สองมือ' };
export function summary() {
  return Object.entries(FILTERS).map(([id, plan]) => {
    const groups = new Map();
    for (const [slot, key, min] of plan.rules) { const name = `${slot}|${min}`; groups.set(name, [...(groups.get(name) || []), OPTION_TEXT[key] || key.toUpperCase()]); }
    const rules = [...groups].map(([name, keys]) => { const [slot, min] = name.split('|'); return `${keys.join(' ')} ${min}+${slot ? ` (${SLOT_TEXT[slot]})` : ''}`; }).join(' · ');
    const lines = plan.lines ? `${plan.lines} ออฟขึ้นไป` : '';
    const sets = plan.sets.join(', ');
    const second = plan.mode === 'all' ? `${sets} ที่มี ${lines}` : [sets, lines].filter(Boolean).join(' หรือ ');
    return { id, name: FILTER_NAMES[id], take: plan.kinds.join(', '), keep: [...(second ? [second] : []), `ได้อย่างน้อย ${plan.need} ข้อ: ${rules}`] };
  });
}

// ---- What a filter does to a piece, by the game's own description of it. row: from sortItems (triage-core.mjs).
const KEY = { atkPct: 'atk%', matkPct: 'matk%', pierce: 'เจาะกาย%', mpierce: 'เจาะเวท%', critDmg: 'ดาเมจคริ%', freezeHit: 'โอกาสแช่แข็ง%', resStun: 'กันสตัน%', resFreeze: 'กันแข็ง%', resBleed: 'กันเลือดไหล%',
  moveSpeed: 'ความเร็ววิ่ง%', stunHit: 'โอกาสสตัน%', bleedHit: 'โอกาสเลือดไหล%', crushHit: 'โอกาสทุบ%', spRegen: 'spregen', hpRegen: 'hpregen' };
const KIND = { sword: 'อาวุธ', shield: 'อาวุธมือซ้าย', ammo: 'อาวุธมือซ้าย', accessory1: 'เครื่องประดับ', accessory2: 'เครื่องประดับ', accessory: 'เครื่องประดับ' };
const PART = { head: 'ศีรษะบน', face: 'ศีรษะกลาง', mouth: 'ศีรษะล่าง', armor: 'ลำตัว', garment: 'ผ้าคลุม', shoes: 'รองเท้า', accessory1: 'เครื่องประดับ 1', accessory2: 'เครื่องประดับ 2' };
const TIERS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
const SET_NAME = { might: 'Warlord', arcana: 'Archmage', phantom: 'Phantom Dancer', hawkeye: 'Hawkeye', sage: 'Mystic Sage', fortune: 'Lucky Star', bastion: 'Iron Bastion', bloodlord: 'Blood Lord', executioner: 'Executioner', breaker: 'Armor Breaker', spellbreaker: 'Spell Breaker' };
const RARITY = { common: 'พบบ่อย', rare: 'หายาก', legend: 'หายากที่สุด' };
const isOn = (list, name) => Boolean(list?.some((entry) => entry.on && entry.name === name));
const has = (list, words) => Boolean(list?.some((entry) => entry.on && entry.name.includes(words)));
const inPart = (item, slot) => !slot || (slot === 'accessory' ? KIND[item.slot] === 'เครื่องประดับ' : slot === 'twohand' ? item.twoHand : slot === 'righthand' ? item.slot === 'sword' : slot === 'lefthand' ? KIND[item.slot] === 'อาวุธมือซ้าย' : item.slot === slot);
const MAIN_KEYS = new Set(MAINS);
function met(row, [slot, option, min], double) {
  const { item, roll } = row; const main = MAIN_KEYS.has(option.value); const value = (roll.lines[KEY[option.value] || option.value.toLowerCase()] || 0) * (item.twoHand && main ? 2 : 1);
  return inPart(item, slot.value) && value > 0 && value >= Number(min.value) * (double && item.twoHand && main && slot.value !== 'twohand' ? 2 : 1);
}
// { chosen, keep: [reasons], unsure }: salvaged when chosen and nothing keeps it. unsure = a part of the filter that is not read here.
export function judge(filter, row) {
  const { item, roll } = row; const kind = KIND[item.slot] || 'ชุดเกราะ'; const part = PART[item.slot];
  const parts = kind === 'ชุดเกราะ' ? filter.armour : kind === 'เครื่องประดับ' ? filter.accessory : null;
  const chosen = isOn(filter.kinds, kind) && isOn(filter.tiers, TIERS[item.tier] || '-') && (!parts || !part || isOn(parts, part));
  if (!chosen) return { chosen, keep: [], unsure: false };
  const keep = []; const second = [];
  if (item.refine > 0 && has(filter.invest, 'ตีบวก')) keep.push('ตีบวกแล้ว');
  if (item.cards?.length && has(filter.invest, 'มีการ์ด')) keep.push('มีการ์ด');
  const set = setIdOf(item); const armour = kind === 'ชุดเกราะ';
  const ways = [[has(filter.rolls, 'พิเศษ'), roll.specials.length > 0, 'มีออปชั่นพิเศษ'], [has(filter.rolls, 'สูงสุด'), item.topKeys?.size > 0, 'มีค่าสูงสุดของ Tier'], [has(filter.rolls, '2 อย่าง'), roll.mains.length >= 2, 'สเตตัส 2 อย่าง'],
    [Number(filter.lines) > 0, roll.count >= Number(filter.lines), `${filter.lines} ออฟขึ้นไป`], [Number(filter.grade) > 0, (item.grade ?? -1) >= Number(filter.grade), 'เกรด']].filter(([on]) => on);
  if (ways.length) second.push([filter.goodMode === 'all' ? ways.every(([, yes]) => yes) : ways.some(([, yes]) => yes), ways.filter(([, yes]) => yes).map(([, , name]) => name).join('/')]);
  const rarity = SET_NAME[set] ? item.setRarity : '';
  if (armour && [filter.sets, filter.setIds].some((list) => list?.some((entry) => entry.on))) second.push([isOn(filter.setIds, SET_NAME[set]) || isOn(filter.sets, RARITY[rarity]), `เซต ${SET_NAME[set] || ''}`]);
  if (!armour && kind !== 'เครื่องประดับ' && filter.weapons?.some((entry) => entry.on)) second.push([filter.weapons.some((entry) => entry.on && (item.base === entry.name || item.base?.endsWith(` ${entry.name}`))), 'ประเภทอาวุธที่ติ๊กไว้']);
  if (second.length && (filter.keepMode === 'all' ? second.every(([yes]) => yes) : second.some(([yes]) => yes))) keep.push(...second.filter(([yes]) => yes).map(([, name]) => name));
  const count = filter.rules.filter((rule) => rule.length === 3 && met(row, rule, filter.twoHand)).length;
  if (filter.rules.length && count >= Math.min(Number(filter.need), filter.rules.length)) keep.push('ข้อ 3');
  return { chosen, keep, count, unsure: Boolean(filter.skip?.length || filter.job || filter.goodMode === 'counted' || filter.rules.some((rule) => rule.length !== 3)) };
}

// Bag pieces that a slot must not list for salvage, by its own rules: checked against the game's list before the slot is saved.
export function guards(filters, rows) {
  const bag = rows.filter((row) => row.item.source === 'bag' && row.item.gameId && !row.item.refine && !row.item.cards?.length);
  return Object.fromEntries(['slot1', 'slot2', 'slot3'].map((id) => [id, bag.filter((row) => { const { chosen, keep } = judge(filters[id], row); return chosen && keep.length > 0; }).map((row) => row.item.gameId).slice(0, 400)]));
}

// What the filters as they are now would do to the pieces of this character: how many good ones they let go, and why the bag fills up.
export function review(filters, rows) {
  const free = rows.filter((row) => row.item.tier > 0 && ['bag', 'storage'].includes(row.item.source));
  return FILTER_IDS.map((id) => {
    const filter = filters[id]; if (!filter) return { id, name: FILTER_NAMES[id], empty: true };
    const judged = free.map((row) => ({ row, ...judge(filter, row) })).filter((entry) => entry.chosen);
    // Pieces that are only kept until there are sales to compare with are counted apart: nobody knows yet whether they are good.
    const gone = judged.filter((entry) => !entry.keep.length && ['keep', 'market'].includes(entry.row.category)); const open = (entry) => !entry.row.chosen && entry.row.auto.unsure;
    const lost = gone.filter((entry) => !open(entry));
    const kept = judged.filter((entry) => entry.keep.length); const reasons = {};
    for (const { keep } of kept) if (keep.length === 1) reasons[keep[0]] = (reasons[keep[0]] || 0) + 1;
    const tank = lost.filter(({ row }) => KIND[row.item.slot] === 'เครื่องประดับ' && ['agi', 'vit'].some((key) => row.roll.lines[key] >= 16));
    const close = lost.filter((entry) => entry.count === Number(filter.need) - 1).length;
    const loose = ['มีออปชั่นพิเศษ', 'มีค่าที่ออกสูงสุด'].filter((words) => has(filter.rolls, words));
    return { id, name: FILTER_NAMES[id], pieces: judged.length, takes: judged.length - kept.length, lostKeep: lost.filter(({ row }) => row.category === 'keep').length, lostMarket: lost.filter(({ row }) => row.category === 'market').length, tank: tank.length, noPrice: gone.length - lost.length,
      cause: !lost.length ? '' : !filter.rules.length ? 'ข้อ 3 ไม่มีออปชั่นตั้งไว้' : `ข้อ 3 ต้องตรง ${filter.need} จาก ${filter.rules.length} ข้อ${close ? ` · ขาดข้อเดียว ${close} ชิ้น` : ''}`,
      loose, fills: Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 2), unsure: judged.some((entry) => entry.unsure),
      examples: lost.slice(0, 3).map(({ row }) => `${row.item.name} (${row.roll.mains.slice(0, 2).map((key) => `${key.toUpperCase()} ${row.roll.lines[key]}`).join('/')})`) };
  });
}
