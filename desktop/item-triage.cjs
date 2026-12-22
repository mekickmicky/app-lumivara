'use strict';
// Sorts Tier VI gear into keep / sell / salvage / review. Advice only: nothing here touches the game.
// Build knowledge (class -> stat pair -> sets) comes from the market-search presets, so one list feeds both features.

const MAIN = new Set(['str', 'agi', 'vit', 'int', 'dex', 'luk']);
// Lines every piece rolls anyway; the rest (pierce, %, HP, moveSpeed, ...) is the "special" option buyers pay for.
// Flat ATK/MATK is the base line of weapons and rings, so it is not special either.
const NOT_SPECIAL = new Set([...MAIN, 'flee', 'hit', 'def', 'mdef', 'atk', 'matk']);
const MIN_SELL = 10_000;
// Rough Silver per fragment from salvaging (user's numbers). Only weapon fragments are worth anything.
const FRAGMENT_VALUE = { weapon: 1000, accessory: 0, equipment: 0 };
// Copy of renderer/weapon-jobs.json (renderer JSON is not shipped next to main-process files in the packaged app).
const WEAPON_JOBS = {
  Knife: ['Novice', 'Thief'], Sword: ['Novice', 'Swordsman'], Hammer: ['Novice', 'Merchant'], 'Dagger Pair': ['Thief'], 'Viper Kunai': ['Mamushi'],
  Katana: ['Kensei'], Cestus: ['Iron Fist'], 'Neko Flask': ['Nekobaku'], 'Rune Grimoire': ['Wicked Necromancer'], 'Royal Tablet': ['The King'],
  'Twin Pistols': ['Sinister'], 'Lionheart Aegis': ['Templar'], 'Fishing Rod': ['Angler'], Sickle: ['HarvestKnight'], 'Dual Axes': ['Berserker'],
  'Yanagiba & Furaigaeshi': ['Battlechef'], 'Twin Spellblades': ['Spellblade'], 'Mech Wrench': ['Mechanist'], Rod: ['Mage'], Staff: ['Mage'],
  Quarterstaff: ['Cleric'], Bow: ['Archer'], Orb: ['Mage'], Catalyst: ['Nekobaku'], Lantern: ['Wicked Necromancer'], Shuriken: ['Mamushi'], Saya: ['Kensei'],
};
const WEAPON_TYPES = Object.keys(WEAPON_JOBS).sort((a, b) => b.length - a.length);

const fragmentNote = (kind) => (FRAGMENT_VALUE[kind] ? ` · ย่อยได้ fragment อาวุธ ≈${FRAGMENT_VALUE[kind].toLocaleString('en-US')}` : '');
const kindOf = (slot) => (slot === 'sword' || slot === 'shield' ? 'weapon' : String(slot).startsWith('accessory') ? 'accessory' : 'equipment');

function weaponJobs(name) {
  const base = String(name || '').replace(/^\+\d+ /, '').replace(/^(?:I|II|III|IV|V|VI) /, '').replace(/\s*\[.*\]$/, '').trim();
  const type = WEAPON_TYPES.find((entry) => base === entry || base.endsWith(` ${entry}`));
  return type ? WEAPON_JOBS[type] : null;
}

// What the roll gave, without what refining added (refine adds DEF/MDEF/HP on top of the rolled lines).
function rolledLines(item) {
  const gain = item.refineGain || {};
  const out = {};
  for (const [key, value] of Object.entries(item.bonuses || {})) {
    const rolled = (Number(value) || 0) - (Number(gain[key]) || 0);
    if (rolled > 0) out[key] = rolled;
  }
  return out;
}

// Profiles a piece could serve: armor must be one of the build's sets; weapons and rings ignore sets but must suit the class.
function candidateProfiles(item, profiles) {
  const kind = kindOf(item.slot);
  if (kind === 'equipment') {
    const bySet = profiles.filter((profile) => profile.sets.includes(item.set));
    return bySet.length ? bySet : profiles; // an off-list set (Lucky Star, Blood Lord, none) is judged on stats alone
  }
  if (kind === 'weapon') {
    const jobs = weaponJobs(item.name);
    return jobs ? profiles.filter((profile) => jobs.includes(profile.group)) : profiles;
  }
  return profiles;
}

function fitScore(lines, profile, max) {
  return profile.stats.reduce((sum, stat) => sum + Math.min(lines[stat] || 0, max), 0);
}

// One verdict per piece. ownJobs: job ids (market-search preset `job`) of the character holding it.
function judge(item, { profiles, ownJobs = [] }) {
  const kind = kindOf(item.slot);
  const lines = rolledLines(item);
  const max = 3 * Math.max(item.tier || 6, 1);
  const special = Object.keys(lines).filter((key) => !NOT_SPECIAL.has(key));
  const lineCount = Object.keys(lines).length;
  const fragment = fragmentNote(kind);
  const base = { kind, lines: lineCount, special, fits: [], fragment };

  if (kind !== 'equipment' && !special.length) return { ...base, group: 'salvage', reason: `${kind === 'weapon' ? 'อาวุธ' : 'เครื่องประดับ'}ไม่มีออปพิเศษ${fragment}` };
  const fits = candidateProfiles(item, profiles).filter((profile) => profile.stats.some((stat) => (lines[stat] || 0) >= max));
  if (!fits.length) return { ...base, group: 'salvage', reason: `ไม่มี stat หลักเต็ม ${max} ของสายที่ใช้ชิ้นนี้${fragment}` };
  const best = [...fits].sort((a, b) => fitScore(lines, b, max) - fitScore(lines, a, max))[0];
  const own = fits.filter((profile) => ownJobs.includes(profile.job));
  return { ...base, group: 'candidate', fits: fits.map((profile) => profile.id), best: best.id, own: own.map((profile) => profile.id),
    ownScores: Object.fromEntries(own.map((profile) => [profile.id, fitScore(lines, profile, max)])),
    tag: `${best.group} ${best.label}${lineCount >= 6 ? ' · 6 ออป' : ''}${special.length ? ` · ${special.join('/')}` : ''}` };
}

// Equipment slots a character fills once; accessories twice.
const keepCount = (slot) => (String(slot).startsWith('accessory') ? 2 : 1);
const slotKey = (slot) => (String(slot).startsWith('accessory') ? 'accessory' : String(slot));

// items: [{ key, character, slot, tier, set, name, bonuses, refineGain, estimate }]; jobsByCharacter: { name: [job ids] }.
// Keep = the best pieces per character, slot and own build (stands in for "better than what is worn" until worn gear is compared).
function triage(items, { profiles, jobsByCharacter = {}, minSell = MIN_SELL } = {}) {
  const judged = items.map((item) => ({ item, verdict: judge(item, { profiles, ownJobs: jobsByCharacter[item.character] || [] }) }));
  const keepKeys = new Set();
  const buckets = new Map();
  for (const entry of judged) {
    for (const profileId of entry.verdict.own || []) {
      const bucket = `${profileId}|${slotKey(entry.item.slot)}|${entry.item.character}`; // profile id first: it never holds "|"
      if (!buckets.has(bucket)) buckets.set(bucket, []);
      buckets.get(bucket).push(entry);
    }
  }
  for (const [bucket, list] of buckets) {
    const profileId = bucket.split('|')[0];
    list.sort((a, b) => b.verdict.ownScores[profileId] - a.verdict.ownScores[profileId] || b.verdict.lines - a.verdict.lines);
    for (const entry of list.slice(0, keepCount(list[0].item.slot))) keepKeys.add(entry.item.key);
  }
  return judged.map(({ item, verdict }) => {
    if (verdict.group === 'salvage') return { ...item, group: 'salvage', reason: verdict.reason };
    if (keepKeys.has(item.key)) return { ...item, group: 'keep', reason: `ดีที่สุดของสายตัวเองในช่องนี้ · ${verdict.tag}` };
    const est = item.estimate || {};
    if (!est.price || est.confidence === 'none' || est.confidence === 'low') {
      return { ...item, group: 'review', reason: `ข้อมูลราคาน้อย ควรกดค้นตลาดเช็ก · ${verdict.tag}` };
    }
    if (est.price < minSell) {
      return { ...item, group: 'salvage', reason: `ราคาประเมิน ${est.price.toLocaleString('en-US')} ต่ำกว่า ${minSell.toLocaleString('en-US')}${verdict.fragment}` };
    }
    return { ...item, group: 'sell', reason: verdict.tag };
  });
}

module.exports = { triage, judge, rolledLines, weaponJobs, kindOf, MIN_SELL, FRAGMENT_VALUE };
