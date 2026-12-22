// Picks the best equipment set from the pieces the player owns. No DOM and no game access: items in, plan out.
// Items are the ones buildItems() makes for the inventory page.

export const ARMOR_SLOTS = ['head', 'face', 'mouth', 'armor', 'garment', 'shoes'];
export const HAND_SLOTS = ['sword', 'shield'];
export const RING_SLOTS = ['accessory1', 'accessory2'];
export const ALL_SLOTS = [...ARMOR_SLOTS, ...HAND_SLOTS, ...RING_SLOTS];
export const MAIN_STATS = ['str', 'agi', 'vit', 'int', 'dex', 'luk'];

// Source: https://www.lumivaraonline.com/wiki/#gear/gear-sets (2026-12-22). `pieces` = how many pieces switch one bonus on.
export const SET_BONUS = {
  breaker: { name: 'Armor Breaker', pieces: 2, max: 3, gives: { 'เจาะกาย%': 7 } },
  spellbreaker: { name: 'Spell Breaker', pieces: 2, max: 3, gives: { 'เจาะเวท%': 7 } },
  executioner: { name: 'Executioner', pieces: 2, max: 3, gives: { 'ดาเมจคริ%': 15 } },
  might: { name: 'Warlord', pieces: 2, max: 3, gives: { 'atk%': 10 } },
  arcana: { name: 'Archmage', pieces: 2, max: 3, gives: { 'matk%': 10 } },
  fortune: { name: 'Lucky Star', pieces: 2, max: 3, gives: { crit: 10, mcrit: 10 } },
  bastion: { name: 'Iron Bastion', pieces: 2, max: 3, gives: { hp: 500, def: 7, mdef: 10 } },
  phantom: { name: 'Phantom Dancer', pieces: 4, max: 1, gives: { flee: 200, 'atk%': 10, 'ความเร็ววิ่ง%': 7 } },
  hawkeye: { name: 'Hawkeye', pieces: 4, max: 1, gives: { hit: 250, 'atk%': 10, 'matk%': 10, 'ความเร็ววิ่ง%': 7 } },
  sage: { name: 'Mystic Sage', pieces: 4, max: 1, gives: { dex: 30, 'matk%': 10, spregen: 5, 'ความเร็ววิ่ง%': 7 } },
  bloodlord: { name: 'Blood Lord', pieces: 6, max: 1, gives: {}, text: 'ดูดเลือดและ SP · ดาเมจ -30%' },
};
const SET_ID = Object.fromEntries(Object.entries(SET_BONUS).map(([id, set]) => [set.name, id]));
// Pieces read from the game's equipment window carry the set's name only.
export const setIdOf = (item) => (SET_BONUS[item.set] ? item.set : SET_ID[item.setName] || '');

export const WEAPON_OPTIONS = ['atk%', 'matk%', 'เจาะกาย%', 'เจาะเวท%', 'ดาเมจคริ%', 'กันแข็ง%', 'กันสตัน%', 'กันเลือดไหล%', 'crit', 'mcrit', 'aspd'];
// Highest roll of a Tier VI piece, used only to put different options on one scale.
const FULL_ROLL = { 'atk%': 12, 'matk%': 12, 'เจาะกาย%': 6, 'เจาะเวท%': 6, 'ดาเมจคริ%': 12, 'กันแข็ง%': 6, 'กันสตัน%': 6, 'กันเลือดไหล%': 6, crit: 12, mcrit: 12, aspd: 6, hp: 180 };
const SPECIALS = ['กันแข็ง%', 'กันสตัน%', 'กันเลือดไหล%', 'ความเร็ววิ่ง%', 'spregen', 'hpregen', 'sp', 'ดาเมจคริ%', 'crit', 'mcrit', 'aspd'];
const TIER_LEVEL = [1, 1, 25, 50, 75, 100, 121];
const ROLL_MAX = 18;

// The game window and the Explorer name the same resistances differently.
const STAT_ALIAS = { 'ลดเวลาสตัน%': 'กันสตัน%', 'ลดเวลาแช่แข็ง%': 'กันแข็ง%', 'ลดเวลาเลือดไหล%': 'กันเลือดไหล%' };
// What the piece itself rolled. Refining is left out, so a +10 piece does not beat a better roll that can still be refined.
export function rolled(item, key) {
  let value = item.stats[key] || 0;
  for (const [other, name] of Object.entries(STAT_ALIAS)) if (name === key) value += item.stats[other] || 0;
  return value - (item.gain?.[key] || 0);
}

// Physical or magic side of a main stat; other main stats have no known conversion.
export const attackKeyOf = (main) => (main === 'int' ? 'matk' : main === 'str' || main === 'dex' ? 'atk' : '');

// Magic always hits, so HIT is worth nothing to a magic build.
export const needsHit = (main) => main !== 'int';
const evasionAndHit = (item, main) => rolled(item, 'flee') + (needsHit(main) ? rolled(item, 'hit') : 0);

// Rings come in magic and physical types. Main stats that serve both sides (VIT, AGI, LUK) take any ring.
const RING_TYPES = { int: /\b(?:Diamond|Emerald) Ring\b/, str: /\b(?:Obsidian|Platinum) Ring\b/, dex: /\b(?:Obsidian|Platinum) Ring\b/ };
export const ringFits = (item, main) => !RING_TYPES[main] || RING_TYPES[main].test(item.name);

// Which weapon/ring options fit the armour: pierce armour sets are balanced by ATK%/MATK%, ATK/MATK sets by pierce.
export function balancedOptions(main, targets) {
  const [power, pierce] = main === 'int' ? ['matk%', 'เจาะเวท%'] : ['atk%', 'เจาะกาย%'];
  const pieces = (ids) => ids.reduce((sum, id) => sum + (targets[id] || 0) * SET_BONUS[id].pieces, 0);
  return pieces(['might', 'arcana', 'phantom', 'hawkeye', 'sage']) > pieces(['breaker', 'spellbreaker']) ? [pierce, power] : [power, pierce];
}

export const targetPieces = (targets) => Object.entries(targets).reduce((sum, [id, times]) => sum + times * SET_BONUS[id].pieces, 0);

const wearable = (item, level) => !level || Math.max(item.level || 0, TIER_LEVEL[item.tier] || 1) <= level;
const usableBy = (item, job) => !job || item.jobs === 'ทุกอาชีพ' || item.jobs.split(', ').some((name) => name.toLowerCase() === job.toLowerCase());
const fingerprint = (item) => [item.character, item.tier, item.refine, item.slot.replace(/\d$/, ''), ...['str', 'agi', 'vit', 'int', 'dex', 'luk', 'flee', 'hit'].map((key) => item.stats[key] || 0)].join('|');

// Pieces that may be used: never a worn one, and preset pieces only when asked for. The Explorer lists worn pieces as plain bag pieces under another id, so a worn piece
// that is not marked yet is found by its rolls and taken out once.
export function freeItems(items, wornItems, usePresets = false) {
  const marked = new Set(items.filter((item) => item.source === 'worn').map(fingerprint));
  const hidden = new Map();
  for (const item of wornItems) { const id = fingerprint(item); if (!marked.has(id)) hidden.set(id, (hidden.get(id) || 0) + 1); }
  return items.filter((item) => {
    if (item.source === 'worn' || (item.source === 'preset' && !usePresets)) return false;
    const left = item.source === 'bag' ? hidden.get(fingerprint(item)) || 0 : 0;
    if (left) hidden.set(fingerprint(item), left - 1);
    return !left;
  });
}

const compare = (a, b) => { for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
const add = (a, b) => a.map((value, i) => value + b[i]);

const specialScore = (item) => SPECIALS.filter((key) => rolled(item, key) > 0).length;
// Order the player asked for: main stat, wanted secondary, size of both, FLEE + HIT, then HP, then any other special option.
function armorScore(item, config, sub) {
  const main = rolled(item, config.main);
  const second = sub ? rolled(item, sub) : Math.max(0, ...Object.keys(config.subs).map((key) => rolled(item, key)));
  return [main > 0 ? 1 : 0, sub ? 1 : 0, main + second, main, evasionAndHit(item, config.main), rolled(item, 'hp'), specialScore(item)];
}

// Weapons and rings: main stat first, then the chosen options in their order, then strength. Strength counts the main stat as
// ATK/MATK (config.perPoint) plus the flat ATK/MATK; a full roll of a chosen option weighs as much as a full main stat roll.
function weaponScore(item, config) {
  const main = rolled(item, config.main); const attack = attackKeyOf(config.main); const per = config.perPoint || 1;
  const strength = main * per + (attack && config.perPoint ? rolled(item, attack) : 0)
    + config.options.reduce((sum, key) => sum + rolled(item, key) / (FULL_ROLL[key] || ROLL_MAX) * ROLL_MAX * per, 0);
  const has = [0, 1, 2, 3].map((i) => (config.options[i] && rolled(item, config.options[i]) > 0 ? 1 : 0));
  return [main > 0 ? 1 : 0, ...has, strength, evasionAndHit(item, config.main), rolled(item, 'hp'), specialScore(item)];
}

// Best six armour pieces. Every slot tries "counts for set X / for no set" with "counts for stat Y / for none"; the state is what
// has been counted so far, so all splits of sets and secondary stats over the slots are covered.
function solveArmor(items, config, pins) {
  const setIds = Object.keys(config.targets).filter((id) => config.targets[id] > 0);
  const subIds = Object.keys(config.subs).filter((key) => config.subs[key] > 0);
  const setMax = setIds.map((id) => config.targets[id] * SET_BONUS[id].pieces);
  let states = new Map([['', { sets: setIds.map(() => 0), subs: subIds.map(() => 0), score: [0, 0, 0, 0, 0, 0, 0], picks: {} }]]);
  for (const slot of ARMOR_SLOTS) {
    const pool = pins[slot] ? [pins[slot]] : items.filter((item) => item.slot === slot && rolled(item, config.main) > 0);
    const options = [];
    for (let s = -1; s < setIds.length; s += 1) for (let k = -1; k < subIds.length; k += 1) {
      let best = null;
      for (const item of pool) {
        if (s >= 0 && setIdOf(item) !== setIds[s]) continue;
        if (k >= 0 && !(rolled(item, subIds[k]) > 0)) continue;
        const score = armorScore(item, config, k >= 0 ? subIds[k] : '');
        if (!best || compare(score, best.score) > 0) best = { item, score, s, k };
      }
      if (best) options.push(best);
    }
    const next = new Map();
    const keep = (state) => { const id = `${state.sets}|${state.subs}`; const old = next.get(id); if (!old || compare(state.score, old.score) > 0) next.set(id, state); };
    for (const state of states.values()) {
      if (!options.length) keep(state);
      for (const { item, score, s, k } of options) {
        if (s >= 0 && state.sets[s] >= setMax[s]) continue;
        if (k >= 0 && state.subs[k] >= config.subs[subIds[k]]) continue;
        keep({
          sets: state.sets.map((n, i) => n + (i === s ? 1 : 0)), subs: state.subs.map((n, i) => n + (i === k ? 1 : 0)),
          score: add(state.score, score), picks: { ...state.picks, [slot]: { item, sub: k >= 0 ? subIds[k] : '' } },
        });
      }
    }
    states = next;
  }
  // Finished set bonuses come right after the main stat; a half-finished one only breaks ties.
  const rank = (state) => {
    const done = state.sets.reduce((sum, n, i) => sum + Math.floor(n / SET_BONUS[setIds[i]].pieces) * SET_BONUS[setIds[i]].pieces, 0);
    return [state.score[0], done, ...state.score.slice(1), state.sets.reduce((sum, n) => sum + n, 0)];
  };
  return [...states.values()].reduce((best, state) => (!best || compare(rank(state), rank(best)) > 0 ? state : best), null).picks;
}

function bestOf(pool, config, used) {
  let best = null;
  for (const item of pool) {
    if (used.has(item.key)) continue;
    const score = weaponScore(item, config);
    if (score[0] && (!best || compare(score, best.score) > 0)) best = { item, score };
  }
  return best;
}

export const leftHand = (item, job) => item.slot === 'shield' || (item.slot === 'ammo' && job === 'Archer');
const slotPool = (items, slot, job) => items.filter((item) => (slot.startsWith('accessory') ? item.slot.startsWith('accessory') : slot === 'shield' ? leftHand(item, job) : item.slot === slot) && usableBy(item, job));

// config: { main, subs: {agi: 4}, targets: {breaker: 2}, options: ['atk%'], perPoint, job, level }
// pins: { slot: item } chosen by hand. Returns picks per slot, totals, set bonuses and what could not be met.
export function buildSet(items, config, pins = {}) {
  const pool = items.filter((item) => wearable(item, config.level));
  const picks = solveArmor(pool, config, pins);
  const used = new Set(Object.values(pins).map((item) => item.key));

  const hand = (slot, list) => (pins[slot] ? { item: pins[slot], score: weaponScore(pins[slot], config) } : bestOf(list, config, used));
  const swords = slotPool(pool, 'sword', config.job);
  const left = hand('shield', slotPool(pool, 'shield', config.job));
  const one = hand('sword', pins.sword ? [] : swords.filter((item) => !item.twoHand));
  const two = pins.shield || pins.sword ? null : bestOf(swords.filter((item) => item.twoHand), config, used);
  const pair = pins.sword?.twoHand ? [one] : [one, left];
  // A two-handed weapon rolls double, so it is compared with the weapon and the left-hand piece together.
  const sum = (list) => list.filter(Boolean).reduce((total, entry) => total + entry.score[5], 0);
  if (two && (!one || sum([two]) > sum(pair))) picks.sword = { item: two.item, sub: '' };
  else { if (pair[0]) picks.sword = { item: pair[0].item, sub: '' }; if (pair[1]) picks.shield = { item: pair[1].item, sub: '' }; }

  const rings = slotPool(pool, 'accessory1', config.job).filter((item) => ringFits(item, config.main));
  for (const slot of RING_SLOTS) {
    const best = hand(slot, rings);
    if (best) { picks[slot] = { item: best.item, sub: '' }; used.add(best.item.key); }
  }
  return { picks, ...summarize(Object.fromEntries(Object.entries(picks).map(([slot, pick]) => [slot, pick.item])), config) };
}

// Pieces that can go into one slot, best first; for picking by hand. Rings of the other type stay available, at the end.
export function candidatesFor(items, slot, config) {
  const armor = ARMOR_SLOTS.includes(slot);
  const score = (item) => (armor ? armorScore(item, config, '') : [slot.startsWith('accessory') && !ringFits(item, config.main) ? 0 : 1, ...weaponScore(item, config)]);
  return slotPool(items.filter((item) => wearable(item, config.level)), slot, config.job)
    .map((item) => ({ item, score: score(item) })).sort((a, b) => compare(b.score, a.score)).map((entry) => entry.item);
}

// Totals of a worn or planned set, refining included. Cards are not counted.
export function summarize(bySlot, config) {
  const totals = {}; const setCount = {}; const subCount = {};
  const put = (key, value) => { const name = STAT_ALIAS[key] || key; totals[name] = (totals[name] || 0) + value; };
  for (const [slot, item] of Object.entries(bySlot)) {
    for (const [key, value] of Object.entries(item.stats)) put(key, value);
    if (!ARMOR_SLOTS.includes(slot)) continue;
    const id = setIdOf(item); if (id) setCount[id] = (setCount[id] || 0) + 1;
    for (const key of MAIN_STATS) if (rolled(item, key) > 0) subCount[key] = (subCount[key] || 0) + 1;
  }
  const bonuses = [];
  for (const [id, count] of Object.entries(setCount)) {
    const set = SET_BONUS[id]; const times = Math.min(Math.floor(count / set.pieces), set.max);
    if (!times) continue;
    bonuses.push({ id, count, times });
    for (const [key, value] of Object.entries(set.gives)) put(key, value * times);
  }
  const missing = [];
  for (const [id, times] of Object.entries(config.targets)) { const need = times * SET_BONUS[id].pieces; if ((setCount[id] || 0) < need) missing.push({ kind: 'set', id, have: setCount[id] || 0, need }); }
  for (const [key, need] of Object.entries(config.subs)) if ((subCount[key] || 0) < need) missing.push({ kind: 'sub', id: key, have: subCount[key] || 0, need });
  const score = ARMOR_SLOTS.reduce((sum, slot) => {
    const item = bySlot[slot]; if (!item) return sum;
    return sum + rolled(item, config.main) + Math.max(0, ...Object.keys(config.subs).map((key) => rolled(item, key)));
  }, 0);
  return { totals, bonuses, missing, score };
}
