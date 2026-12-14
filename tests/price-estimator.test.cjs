const test = require('node:test');
const assert = require('node:assert/strict');
const { estimatePrice, roundPrice } = require('../desktop/price-estimator.cjs');
const { extractSales } = require('../desktop/market-history.cjs');

const sale = (price, bonuses, extra = {}) => ({ slot: 'face', tier: 6, refine: 0, set: 'phantom', price, bonuses, ...extra });
const good = { flee: 22, hit: 22, dex: 15, int: 17, def: 15, hp: 150 };
const poor = { flee: 5, hit: 6, dex: 2 };

test('better rolls on the same slot and tier get a higher estimate', () => {
  const sales = [
    ...[1, 2, 3, 4].map((n) => sale(400000 + n * 10000, good)),
    ...[1, 2, 3, 4].map((n) => sale(2000 + n * 100, poor)),
  ];
  const strong = estimatePrice({ slot: 'face', tier: 6, refine: 0, set: 'phantom', bonuses: good }, sales);
  const weak = estimatePrice({ slot: 'face', tier: 6, refine: 0, set: 'phantom', bonuses: poor }, sales);
  assert.ok(strong.price > 300000, `strong ${strong.price}`);
  assert.ok(weak.price < 20000, `weak ${weak.price}`);
});

test('too few comparable sales gives no estimate', () => {
  const result = estimatePrice({ slot: 'face', tier: 6, bonuses: good }, [sale(1000, good)]);
  assert.equal(result.price, null);
  assert.equal(result.confidence, 'none');
});

test('different tiers are never mixed', () => {
  const sales = [1, 2, 3, 4].map((n) => sale(1000 * n, good, { tier: 3 }));
  assert.equal(estimatePrice({ slot: 'face', tier: 6, bonuses: good }, sales).price, null);
});

test('prices are rounded for readability', () => {
  assert.equal(roundPrice(123456), 120000);
  assert.equal(roundPrice(12345), 12000);
  assert.equal(roundPrice(1234), 1200);
});

test('extractSales keeps single-piece market gear and skips everything else', () => {
  const gear = { slot: 'face', tier: 5, refine: 4, set: 'x', bonuses: { hit: 15 }, serial: 'A' };
  const rows = [
    { kind: 'gear', id: 'market:1', seq: 3, time: 10, amount: 5000, got: [{ name: 'a', quantity: 1, gear }] },
    { kind: 'gear', id: 'trade:2', seq: 2, time: 9, amount: 5000, got: [{ name: 'a', quantity: 1, gear }] },
    { kind: 'item', id: 'market:3', seq: 1, time: 8, amount: 100, item: 'x' },
    { kind: 'gear', id: 'market:4', seq: 0, time: 7, amount: 100, got: [{ name: 'a', quantity: 1, gear }, { name: 'b', quantity: 1, gear }] },
  ];
  const sales = extractSales(rows);
  assert.equal(sales.length, 1);
  assert.deepEqual({ price: sales[0].price, tier: sales[0].tier, refine: sales[0].refine }, { price: 5000, tier: 5, refine: 4 });
});

test('a price far above its neighbours (Silver transfer through the market) is ignored', () => {
  const sales = [100000, 110000, 120000, 130000, 140000].map((price) => sale(price, good));
  sales.push(sale(60000000, good));
  const result = estimatePrice({ slot: 'face', tier: 6, refine: 0, set: 'phantom', bonuses: good }, sales);
  assert.ok(result.price < 200000, `price ${result.price}`);
});
