// Rough price estimate for a piece of gear from recently completed market sales (nearest-neighbour on stat quality).
const MAIN = new Set(['str', 'agi', 'vit', 'int', 'dex', 'luk']);
// Value of one "full" roll per tier step (tier 6 top = unit * 6); matches the in-app top-roll table.
const UNIT = { flee: 4, hit: 4, def: 3, mdef: 3, hp: 30, crit: 2, mcrit: 2, atk: 6, matk: 6, pierce: 1, mpierce: 1, atkPct: 2, matkPct: 2 };
// What buyers look for first: flee/hit matter more than the special line; main stats of the right class next.
const WEIGHT = { flee: 1.5, hit: 1.5, pierce: 1.2, mpierce: 1.2, atkPct: 1.2, matkPct: 1.2 };
const SET_RARITY = { might: 'common', arcana: 'common', phantom: 'common', hawkeye: 'common', sage: 'common', fortune: 'rare', bastion: 'rare', bloodlord: 'rare', executioner: 'legend', breaker: 'legend', spellbreaker: 'legend' };
const rarityOf = (set) => SET_RARITY[set] || (set ? 'other' : 'none');
const SLOT_GROUP = (slot) => (String(slot).startsWith('accessory') ? 'accessory' : String(slot));

function quality(item) {
  const tier = Math.max(item.tier || 1, 1);
  let score = 0;
  let lines = 0;
  for (const [key, value] of Object.entries(item.bonuses || {})) {
    if (!Number.isFinite(value) || value <= 0) continue;
    lines += 1;
    const unit = UNIT[key] || (MAIN.has(key) ? 3 : 3);
    score += (WEIGHT[key] || 1) * Math.min(value / (unit * tier), 1.2);
  }
  return { score, lines };
}

function weightedQuantile(entries, q) {
  const sorted = [...entries].sort((a, b) => a.price - b.price);
  const total = sorted.reduce((sum, entry) => sum + entry.w, 0);
  let run = 0;
  for (const entry of sorted) { run += entry.w; if (run >= total * q) return entry.price; }
  return sorted.at(-1)?.price ?? 0;
}

function roundPrice(value) {
  if (value >= 100000) return Math.round(value / 10000) * 10000;
  if (value >= 10000) return Math.round(value / 1000) * 1000;
  if (value >= 1000) return Math.round(value / 100) * 100;
  return Math.round(value / 10) * 10;
}

// item: { slot, tier, refine, set, bonuses }; sales: [{ slot, tier, refine, set, bonuses, price }]
function estimatePrice(item, sales, { k = 7 } = {}) {
  const mine = quality(item);
  const sameTier = sales.filter((sale) => sale.tier === item.tier);
  const group = SLOT_GROUP(item.slot);
  let pool = sameTier.filter((sale) => SLOT_GROUP(sale.slot) === group);
  let scope = 'slot';
  if (pool.length < 3) { pool = sameTier; scope = 'tier'; }
  // Items of the same set sell very differently from other sets, so compare within the set first, then within its rarity group.
  const sameSet = pool.filter((sale) => sale.set === item.set);
  const sameRarity = pool.filter((sale) => rarityOf(sale.set) === rarityOf(item.set));
  if (sameSet.length >= 3) { pool = sameSet; scope = `${scope}+set`; } else if (sameRarity.length >= 3) { pool = sameRarity; scope = `${scope}+rarity`; }
  if (pool.length < 3) return { price: null, low: null, high: null, samples: pool.length, confidence: 'none', scope: 'none' };
  const scored = pool.map((sale) => {
    const theirs = quality(sale);
    const distance = Math.abs(theirs.score - mine.score) / Math.max(mine.score, 1)
      + (sale.set === item.set ? 0 : (sale.set && item.set ? 0.3 : 0.2))
      + 0.04 * Math.abs((sale.refine || 0) - (item.refine || 0))
      + 0.08 * Math.abs(theirs.lines - mine.lines)
      + (scope === 'tier' && SLOT_GROUP(sale.slot) !== group ? 0.2 : 0);
    return { price: sale.price, distance, w: 1 / (distance + 0.1), set: sale.set, bonuses: sale.bonuses };
  }).sort((a, b) => a.distance - b.distance).slice(0, k);
  // Some "sales" move Silver between a player's own characters at a cheaper tax than a direct trade, so a price far from its
  // neighbours is more likely a transfer than a real price: drop those before taking the estimate.
  const mid = weightedQuantile(scored, 0.5);
  const trimmed = scored.filter((entry) => entry.price <= mid * 6 && entry.price >= mid / 6);
  if (scored.length >= 5 && trimmed.length >= 3) scored.splice(0, scored.length, ...trimmed);
  const near = scored.reduce((sum, entry) => sum + entry.distance, 0) / scored.length;
  const confidence = scope.startsWith('slot') && scored.length >= 5 && near < 0.35 ? 'high' : near < 0.6 && scored.length >= 3 ? 'medium' : 'low';
  return {
    price: roundPrice(weightedQuantile(scored, 0.5)), low: roundPrice(weightedQuantile(scored, 0.25)), high: roundPrice(weightedQuantile(scored, 0.75)),
    samples: scored.length, confidence, scope,
    comps: scored.slice(0, 5).map((entry) => ({ price: entry.price, set: entry.set, bonuses: entry.bonuses })),
  };
}

// The rows of the "ขายของ" page, used by the app and by the web page. allowed: Set of 'bag' | 'storage'.
function sellList(snapshots, sales, allowed) {
  // Only sales of the same tier and kind of slot are compared when there are at least three, so the others need not be looked at again for every piece.
  const sameTier = sales.filter((sale) => sale.tier === 6); const byGroup = new Map();
  for (const sale of sameTier) { const group = SLOT_GROUP(sale.slot); if (!byGroup.has(group)) byGroup.set(group, []); byGroup.get(group).push(sale); }
  const salesFor = (gear) => { const list = byGroup.get(SLOT_GROUP(gear.slot)); return list?.length >= 3 ? list : sameTier; };
  const items = [];
  for (const snapshot of snapshots) {
    for (const gear of snapshot.gear || []) {
      if (!allowed.has(gear.source) || gear.tier !== 6) continue; // only Tier VI is sold
      items.push({
        key: `${snapshot.characterName}:${gear.serial || gear.name}`, character: snapshot.characterName, serial: gear.serial, name: gear.name, slot: gear.slot,
        tier: gear.tier, refine: gear.refine, set: gear.set, source: gear.source, bonuses: gear.bonuses, cards: gear.cards, top: gear.top,
        estimate: estimatePrice(gear, salesFor(gear)),
      });
    }
  }
  return items;
}

module.exports = { sellList, estimatePrice, quality, roundPrice, SLOT_GROUP };
