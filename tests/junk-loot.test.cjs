const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createJunkLoot, holdingsFromPlayer } = require('../desktop/junk-loot.cjs');
const catalog = require('../desktop/junk-catalog.json');
const maps = require('../desktop/junk-maps.json');

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'junk-'));
const MIN = 60_000;
const make = async (defaults = {}, dir) => {
  const junk = createJunkLoot({ dir: dir || await tmp(), fs, defaults, catalog, maps });
  // Readings are only counted once two reads in a row agree, so tests feed each reading twice (1s apart).
  const observe = junk.observe;
  junk.observe = async (args) => { await observe({ ...args, now: args.now - 1000 }); return observe(args); };
  junk.rawObserve = observe;
  return junk;
};

test('catalog has the 88 ETC items', () => { assert.equal(Object.keys(catalog).length, 88); assert.equal(catalog.moth_scale, 'Moonveil Scale'); });

test('reads the bag only', () => {
  assert.deepEqual(holdingsFromPlayer({ inventory: [{ item: 'moth_scale', quantity: 3 }], storage: { inventory: [{ item: 'x', quantity: 2 }] } }), { moth_scale: 3 });
});

test('counts only gains, values them with current prices and gives a per-hour rate', async () => {
  const junk = await make({ moth_scale: 100 });
  const t0 = new Date(2026, 11, 16, 10, 0).getTime();
  await junk.observe({ name: 'A', holdings: { moth_scale: 10, glitch_chip: 5, yellow_potion: 99 }, now: t0 });
  await junk.observe({ name: 'A', holdings: { moth_scale: 40, glitch_chip: 3, yellow_potion: 500 }, now: t0 + 30 * MIN });
  await junk.setPrice('glitch_chip', 50);
  await junk.observe({ name: 'A', holdings: { moth_scale: 40, glitch_chip: 3 }, now: t0 + 40 * MIN });
  const s = await junk.summary({ days: 1, now: t0 + 41 * MIN });
  assert.equal(s.totalValue, 3000); // 30 * 100; used chips ignored; potions are not in the catalog
  assert.ok(Math.abs(s.perHour - 3000 / (40 / 60)) < 10); // the helper's confirming reads add ~1s each
  await junk.setPrice('moth_scale', 200);
  assert.equal((await junk.summary({ days: 1, now: t0 + 41 * MIN })).totalValue, 6000);
});

test('bot selling junk down to zero does not lose or double count anything', async () => {
  const junk = await make({ moth_scale: 100, glitch_chip: 10 });
  const t0 = Date.now() - 10 * MIN;
  await junk.observe({ name: 'A', holdings: { moth_scale: 20, glitch_chip: 4 }, now: t0 });
  await junk.observe({ name: 'A', holdings: { moth_scale: 25, glitch_chip: 6 }, now: t0 + 1 * MIN }); // +5 scale, +2 chip = 520
  await junk.observe({ name: 'A', holdings: {}, now: t0 + 2 * MIN }); // sold everything
  await junk.observe({ name: 'A', holdings: { moth_scale: 3 }, now: t0 + 3 * MIN }); // fresh pickups from 0: +3 scale = 300
  await junk.observe({ name: 'A', holdings: { moth_scale: 3 }, now: t0 + 4 * MIN });
  assert.equal((await junk.summary({ days: 1 })).totalValue, 820);
});

test('a long silence re-baselines instead of counting the jump', async () => {
  const junk = await make({ moth_scale: 10 });
  const t0 = Date.now() - 5 * 3_600_000;
  await junk.observe({ name: 'A', holdings: { moth_scale: 1 }, now: t0 });
  await junk.observe({ name: 'A', holdings: { moth_scale: 500 }, now: t0 + 3 * 3_600_000 });
  assert.equal((await junk.summary({ days: 1 })).totalValue, 0);
});

test('persists across restarts and lists unpriced items', async () => {
  const dir = await tmp();
  const a = await make({}, dir);
  const t0 = Date.now() - 20 * MIN;
  await a.observe({ name: 'A', holdings: { moth_scale: 1 }, now: t0 });
  await a.observe({ name: 'A', holdings: { moth_scale: 4 }, now: t0 + 10 * MIN });
  await a.flush();
  const b = await make({}, dir);
  assert.deepEqual((await b.summary({ days: 1 })).unpriced, ['moth_scale']);
  assert.equal((await b.catalog()).length, 90); // 88 ETC + cards + equipment
});

test('a bag re-render that briefly drops and restores items does not count as loot', async () => {
  const junk = await make({ moth_scale: 100 });
  const t0 = Date.now() - 10 * MIN;
  await junk.observe({ name: 'A', holdings: { moth_scale: 500 }, now: t0 });
  await junk.rawObserve({ name: 'A', holdings: {}, now: t0 + 5000 }); // flicker, not confirmed by a second read
  await junk.rawObserve({ name: 'A', holdings: { moth_scale: 500 }, now: t0 + 10_000 });
  await junk.rawObserve({ name: 'A', holdings: { moth_scale: 500 }, now: t0 + 15_000 });
  assert.equal((await junk.summary({ days: 1 })).totalValue, 0);
});

test('rate = junk gained since the session started / minutes since it started, drifting down while idle', async () => {
  const junk = await make({ moth_scale: 1000 });
  const t0 = Date.now() - 20 * MIN;
  await junk.observe({ name: 'A', holdings: { moth_scale: 1000, oracle_mask: 1 }, now: t0 }); // the existing stack is the baseline, not a gain
  await junk.observe({ name: 'A', holdings: { moth_scale: 1004, oracle_mask: 3 }, now: t0 + 2 * MIN }); // +4 scale = 4000, +2 unpriced masks
  const early = (await junk.rates({ now: t0 + 2 * MIN })).a;
  assert.equal(early.value, 4000);
  assert.ok(Math.abs(early.perMin - 4000 / 2) < 40); // 4000 over the 2 minutes since the start
  assert.equal(early.unpriced, true);
  // ticks every 5 s add their new junk and their time: 2 more minutes of ticks with +2 scale each minute
  for (let i = 1; i <= 24; i += 1) await junk.observe({ name: 'A', holdings: { moth_scale: 1004 + Math.floor(i / 12) * 2, oracle_mask: 3 }, now: t0 + 2 * MIN + i * 5000 });
  const later = (await junk.rates({ now: t0 + 4 * MIN })).a;
  assert.equal(later.value, 8000); // 4 + 4 scale
  assert.ok(Math.abs(later.perMin - 2000) < 30); // 8000 over the 4 minutes since the start
  junk.resetSession('A', t0 + 8 * MIN);
  assert.equal((await junk.rates({ now: t0 + 10 * MIN })).a.value, 0);
});

test('cards (1800 each) and equipment (100 each) count with built-in prices, overridable', async () => {
  const junk = await make({});
  const t0 = Date.now() - 6 * MIN;
  await junk.observe({ name: 'A', holdings: { fox_card: 1, __gear: 10 }, now: t0 });
  await junk.observe({ name: 'A', holdings: { fox_card: 3, __gear: 15, yellow_potion: 9 }, now: t0 + 2 * MIN });
  assert.equal((await junk.summary({ days: 1 })).totalValue, 2 * 1800 + 5 * 100);
  await junk.setPrice('__card', 1000);
  assert.equal((await junk.summary({ days: 1 })).totalValue, 2 * 1000 + 500);
  assert.equal((await junk.summary({ days: 1 })).items.find((i) => i.id === 'fox_card').label, 'Fox Card');
});

test('switching between the game bag and Explorer re-baselines instead of counting the whole stack as a gain', async () => {
  const junk = await make({ moth_scale: 100 });
  const t0 = Date.now() - 10 * MIN;
  await junk.observe({ name: 'A', holdings: { moth_scale: 3 }, now: t0, source: 'game' }); // game read missed most of the stack
  await junk.observe({ name: 'A', holdings: { moth_scale: 1000 }, now: t0 + 2 * MIN, source: 'explorer' });
  await junk.observe({ name: 'A', holdings: { moth_scale: 1000 }, now: t0 + 4 * MIN, source: 'explorer' });
  assert.equal((await junk.summary({ days: 1 })).totalValue, 0);
});

test('wiki map list: every map item is in the catalog; only this map\'s ETC counts while farming there', async () => {
  for (const row of Object.values(maps)) for (const id of row.etc) assert.ok(catalog[id], id);
  assert.deepEqual(maps['Shattered Moon'].etc.sort(), ['eclipse_shard', 'moth_scale', 'oracle_mask', 'regolith_core']);
  const junk = await make({ moth_scale: 100, oracle_mask: 200, gecko_scale: 50 });
  const t0 = Date.now() - 6 * MIN;
  const at = { mapKey: 'lunar', mapName: 'Shattered Moon' };
  await junk.observe({ name: 'A', holdings: { moth_scale: 10, oracle_mask: 1, gecko_scale: 5 }, now: t0, ...at });
  await junk.observe({ name: 'A', holdings: { moth_scale: 12, oracle_mask: 2, gecko_scale: 9 }, now: t0 + 2 * MIN, ...at });
  assert.equal((await junk.summary({ days: 1 })).totalValue, 2 * 100 + 200); // gecko_scale is not a Shattered Moon drop
  const town = await make({ gecko_scale: 50 });
  await town.observe({ name: 'B', holdings: { gecko_scale: 1 }, now: t0 });
  await town.observe({ name: 'B', holdings: { gecko_scale: 3 }, now: t0 + 2 * MIN, mapKey: 'rome', mapName: 'Aurelia Forum' });
  assert.equal((await town.summary({ days: 1 })).totalValue, 100); // unknown map: everything counts
});

test('socket gains: real time, map filter, clock starts at the first junk received, sells ignored', async () => {
  const junk = await make({ moth_scale: 100, oracle_mask: 200, gecko_scale: 50 });
  const t0 = Date.now() - 10 * MIN;
  const at = { mapKey: 'lunar', mapName: 'Shattered Moon' };
  await junk.addGains({ name: 'A', gains: [], bag: { moth_scale: 5 }, now: t0, ...at }); // session starts
  await junk.addGains({ name: 'A', gains: [{ id: 'moth_scale', n: 3, at: t0 + 1000 }, { id: 'gecko_scale', n: 9, at: t0 + 2000 }, { id: 'fox_card', n: 1, at: t0 + 3000 }], now: t0 + 4000, ...at });
  const r = (await junk.rates({ now: t0 + 5 * MIN })).a;
  assert.equal(r.value, 3 * 100 + 1800); // gecko_scale is not a Shattered Moon drop; the card counts
  assert.equal(r.perMin, Math.round(2100 / (299 / 60))); // the clock started at the first junk (t0 + 1 s), not at the session start
  assert.equal(r.elapsedSec, 299);
  const early = (await junk.rates({ now: t0 + 20_000 })).a;
  assert.equal(early.perMin, Math.round(2100 / (19 / 60))); // true average from the first seconds (spikes early, settles later) in the first seconds
});

test('farm clock starts at the first junk after a reset, not at the reset', async () => {
  const junk = await make({ moth_scale: 100 });
  const t0 = Date.now() - 10 * MIN;
  await junk.addGains({ name: 'A', gains: [{ id: 'moth_scale', n: 1, at: t0 + 1000 }], now: t0 + 1000 });
  junk.resetSession('A', t0 + 60_000);
  let r = (await junk.rates({ now: t0 + 90_000 })).a;
  assert.equal(r.started, false); assert.equal(r.elapsedSec, 0); assert.equal(r.perMin, 0);
  await junk.addGains({ name: 'A', gains: [{ id: 'moth_scale', n: 2, at: t0 + 120_000 }], now: t0 + 121_000 });
  r = (await junk.rates({ now: t0 + 180_000 })).a;
  assert.equal(r.started, true); assert.equal(r.elapsedSec, 60); // 60 s after the first junk
  assert.equal(r.perMin, 200);
});

test('counts own kills per minute since the first kill and resets them with the farm meter', async () => {
  const junk = await make({});
  const t0 = new Date(2026, 11, 21, 10, 0).getTime();
  await junk.addGains({ name: 'A', gains: [], kills: [t0, t0 + 1000], now: t0 + 1000 });
  await junk.addGains({ name: 'A', gains: [], kills: [t0 + 30_000, t0 + 60_000], now: t0 + 60_000 });
  let rates = await junk.rates({ now: t0 + 2 * MIN });
  assert.equal(rates.a.kills, 4);
  assert.equal(rates.a.killsPerMin, 2);
  junk.resetSession('A', t0 + 2 * MIN);
  rates = await junk.rates({ now: t0 + 3 * MIN });
  assert.equal(rates.a.kills, 0);
  assert.equal(rates.a.killsPerMin, null);
});
