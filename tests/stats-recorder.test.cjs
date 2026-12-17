const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createStatsRecorder, parseAmount, silverDelta, classifyEvent, timeState } = require('../desktop/stats-recorder.cjs');

test('parses farm meter amounts', () => {
  assert.equal(parseAmount('12,345'), 12345);
  assert.equal(parseAmount('12.5k'), 12500);
  assert.ok(Number.isNaN(parseAmount('-')));
});

test('silver delta handles growth, reset and rounding jitter', () => {
  assert.deepEqual(silverDelta(undefined, 500), { delta: 0, baseline: 500 });
  assert.deepEqual(silverDelta(500, 800), { delta: 300, baseline: 800 });
  assert.deepEqual(silverDelta(10000, 200), { delta: 200, baseline: 200 });
  assert.deepEqual(silverDelta(10000, 9900), { delta: 0, baseline: 10000 });
});

test('classifies app events', () => {
  assert.equal(classifyEvent('PK: พบคนในรายชื่อ X'), 'pk');
  assert.equal(classifyEvent('Buff: tick', 'info'), null);
  assert.equal(classifyEvent('Farm shortcut: unlockSaveMode · ok'), 'shortcut');
});

test('time state priority', () => {
  assert.equal(timeState({ online: false, data: {} }), 'offline');
  assert.equal(timeState({ online: true, data: { lifeState: 'dead' }, phase: 'AT_FARM' }), 'dead');
  assert.equal(timeState({ online: true, data: { lifeState: 'alive' }, phase: 'MOVING_TO_POINT' }), 'walking');
  assert.equal(timeState({ online: true, data: { lifeState: 'alive', farmMeter: { running: true } }, phase: 'OFF' }), 'farming');
});

test('records silver per account and spot, deaths, PK and RAM into a summary', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stats-'));
  let clock = new Date(2026, 11, 15, 10, 0, 0).getTime();
  const stats = createStatsRecorder({ dir, fs, now: () => clock });
  const sample = (silverTotal, lifeState = 'alive', extra = {}) => ({ lifeState, screenSaver: true, farmMeter: { running: true, silverTotal },
    location: { mapName: 'Forest' }, ...extra });
  await stats.observeAccount({ accountId: 'a', name: 'Alpha', online: true, data: sample('1,000'), phase: 'OFF', elapsedSec: 10 });
  clock += 10_000;
  await stats.observeAccount({ accountId: 'a', name: 'Alpha', online: true, data: sample('4,000'), phase: 'OFF', elapsedSec: 10 });
  await stats.observeAccount({ accountId: 'b', name: 'Beta', online: true, data: sample('100', 'alive', { location: { mapName: 'Cave' } }), phase: 'OFF', elapsedSec: 10 });
  clock += 10_000;
  await stats.observeAccount({ accountId: 'b', name: 'Beta', online: true, data: sample('1,100', 'alive', { location: { mapName: 'Cave' } }), phase: 'OFF', elapsedSec: 10 });
  await stats.pkSeen('a', 'Alpha', ['Bad']);
  clock += 2_000;
  await stats.pkSwitched('a');
  clock += 5_000;
  await stats.observeAccount({ accountId: 'a', name: 'Alpha', online: true, data: sample('4,000', 'dead', { screenSaver: false }), phase: 'OFF', elapsedSec: 10 });
  await stats.pkKilled('a', 'Alpha', 'Bad');
  stats.recordRam({ totalMb: 500, processes: [{ key: 'acc:a', label: 'Alpha', kind: 'game', accountId: 'a', mb: 200, cpu: 3 }], visible: '', unlocked: [] });
  clock += 30_000;
  stats.recordRam({ totalMb: 700, processes: [{ key: 'acc:a', label: 'Alpha', kind: 'game', accountId: 'a', mb: 400, cpu: 9 }], visible: 'a', unlocked: ['a'] });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const summary = await stats.summary({ days: 1 });
  assert.deepEqual(summary.accounts.map((a) => [a.name, a.silver]), [['Alpha', 3000], ['Beta', 1000]]);
  assert.equal(summary.accounts[0].deaths, 1);
  assert.equal(summary.accounts[0].pkDeaths, 1);
  assert.equal(summary.accounts[0].deathLoss, 9200);
  assert.deepEqual(summary.spots.map((s) => s.spot), ['Forest', 'Cave']);
  assert.equal(summary.pk.encounters, 1);
  assert.equal(summary.pk.switchedInTime, 1);
  assert.equal(summary.pk.avgSwitchMs, 2000);
  assert.equal(summary.pk.killers[0].name, 'Bad');
  assert.equal(summary.ram.samples, 2);
  assert.equal(summary.ram.byAccount[0].lockedAvg, 200);
  assert.equal(summary.ram.byAccount[0].unlockedAvg, 400);
  assert.ok(summary.activity.counts.ram >= 1, 'RAM spike logged');
  assert.ok(summary.activity.counts.unlock >= 1, 'unlock logged');
  assert.ok(summary.activity.counts.death >= 1, 'death logged');
});

test('wallet silver per hour: gains and losses per character and overall', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stats-'));
  let clock = new Date(2026, 11, 16, 9, 10, 0).getTime();
  const stats = createStatsRecorder({ dir, fs, now: () => clock });
  await stats.observeWallet({ accountId: 'a', name: 'Alpha', amount: 1000 });
  clock += 60_000; await stats.observeWallet({ accountId: 'a', name: 'Alpha', amount: 3000 });
  clock += 60_000; await stats.observeWallet({ accountId: 'a', name: 'Alpha', amount: 2500 });
  await stats.observeWallet({ accountId: 'b', name: 'Beta', amount: 100 });
  clock += 3_600_000; await stats.observeWallet({ accountId: 'a', name: 'Alpha', amount: 4500 });
  await stats.observeWallet({ accountId: 'b', name: 'Beta', amount: 600 });
  const { wallet } = await stats.summary({ days: 1 });
  const nine = wallet.hours.indexOf(new Date(2026, 11, 16, 9).getTime());
  const alpha = wallet.accounts.find((a) => a.name === 'Alpha');
  assert.equal(alpha.gain[nine], 2000); assert.equal(alpha.loss[nine], 500); assert.equal(alpha.net[nine + 1], 2000);
  assert.equal(wallet.total.net[nine + 1], 2500);
  assert.equal(alpha.balance, 4500);
});

test('timeline keeps state segments and deaths with the killer for yesterday and today', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stats-'));
  let clock = new Date(2026, 11, 16, 9, 0, 0).getTime();
  const stats = createStatsRecorder({ dir, fs, now: () => clock });
  const tick = async (lifeState, phase = 'AT_FARM') => { clock += 10_000; await stats.observeAccount({ accountId: 'a', name: 'Alpha', online: true, data: { lifeState, farmMeter: { running: true } }, phase, elapsedSec: 10 }); };
  for (let i = 0; i < 6; i++) await tick('alive');
  await stats.pkKilled('a', 'Alpha', 'Bad');
  for (let i = 0; i < 3; i++) await tick('dead');
  for (let i = 0; i < 3; i++) await tick('alive', 'MOVING_TO_POINT');
  const { timeline } = await stats.summary({ days: 1 });
  assert.equal(timeline.days.length, 2);
  const today = timeline.accounts[0].days[1];
  assert.deepEqual(today.segments.map((s) => s.st), ['farming', 'dead', 'walking']);
  assert.equal(today.deaths.length, 1);
  assert.equal(today.deaths[0].killer, 'Bad');
});
