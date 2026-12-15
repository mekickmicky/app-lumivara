'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPartySync, normalizeInput, toCdpCommands } = require('../desktop/party-sync.cjs');

function harness({ partyNames = [], candidates = [{ id: 'b', name: 'Bee' }, { id: 'c', name: 'Cee' }] } = {}) {
  const sent = []; const notes = []; const prepared = []; const released = [];
  let clock = 1000;
  const sync = createPartySync({
    listCandidates: () => candidates,
    readPartyNames: async () => partyNames,
    prepareMember: async (id) => { prepared.push(id); return { success: true }; },
    releaseMember: async (id) => { released.push(id); },
    notifyLeader: (id, payload) => notes.push([id, payload]),
    viewSize: () => ({ width: 1000, height: 500 }),
    send: async (id, method, params) => { sent.push([id, method, params]); },
    log: () => {},
    now: () => clock,
    wait: async (ms) => { clock += ms; },
    random: () => 0,
  });
  return { sync, sent, notes, prepared, released };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('normalizeInput rejects ctrl/meta keys, Escape and bad mouse data', () => {
  assert.equal(normalizeInput({ kind: 'key', type: 'down', key: 's', code: 'KeyS', ctrl: true }), null);
  assert.equal(normalizeInput({ kind: 'key', type: 'down', key: 'Escape', code: 'Escape' }), null);
  assert.equal(normalizeInput({ kind: 'mouse', type: 'down', x: 'a', y: 1, width: 10, height: 10 }), null);
  assert.equal(normalizeInput({ kind: 'paste' }), null);
  assert.equal(normalizeInput({ kind: 'key', type: 'down', key: ' ', code: 'Space', keyCode: 32 }).code, 'Space');
});

test('toCdpCommands scales clicks to the member view and types printable keys', () => {
  const click = normalizeInput({ kind: 'mouse', type: 'down', x: 100, y: 50, width: 500, height: 250, button: 0, buttons: 1 });
  const commands = toCdpCommands(click, 1000, 500);
  assert.equal(commands.length, 2);
  assert.deepEqual([commands[1][1].type, commands[1][1].x, commands[1][1].y, commands[1][1].button], ['mousePressed', 200, 100, 'left']);
  const space = toCdpCommands(normalizeInput({ kind: 'key', type: 'down', key: ' ', code: 'Space', keyCode: 32 }), 1, 1);
  assert.equal(space[0][1].type, 'keyDown');
  assert.equal(space[0][1].text, ' ');
  const arrow = toCdpCommands(normalizeInput({ kind: 'key', type: 'down', key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 }), 1, 1);
  assert.equal(arrow[0][1].type, 'rawKeyDown');
});

test('enable prefers party-panel members, falls back to all open accounts', async () => {
  const party = harness({ partyNames: ['Leader', 'cee'] });
  const result = await party.sync.toggle('a');
  assert.equal(result.reason, 'party-panel-members');
  assert.deepEqual(party.prepared, ['c']);
  assert.equal(party.sync.isSynced('a'), true);
  assert.equal(party.sync.isSynced('b'), false);
  const all = harness({ partyNames: [] });
  assert.equal((await all.sync.toggle('a')).reason, 'party-sync-list');
  assert.deepEqual(all.prepared, ['b', 'c']);
});

test('only leader input is replayed, in order, on every member; toggle off releases', async () => {
  const h = harness();
  await h.sync.toggle('a');
  assert.equal(h.sync.handleInput('b', { kind: 'key', type: 'down', key: 'a', code: 'KeyA' }), false);
  h.sync.handleInput('a', { kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65 });
  h.sync.handleInput('a', { kind: 'key', type: 'up', key: 'a', code: 'KeyA', keyCode: 65 });
  await flush(); await flush(); await flush();
  assert.deepEqual(h.sent.filter(([id]) => id === 'b').map(([, , p]) => p.type), ['keyDown', 'keyUp']);
  assert.deepEqual(h.sent.filter(([id]) => id === 'c').map(([, , p]) => p.type), ['keyDown', 'keyUp']);
  await h.sync.toggle('a');
  assert.equal(h.sync.isSynced('b'), false);
  assert.deepEqual(h.released, ['b', 'c']);
  assert.equal(h.notes.at(-1)[1].leader, false);
});

test('no open accounts -> error, nothing synced', async () => {
  const h = harness({ candidates: [] });
  const result = await h.sync.toggle('a');
  assert.equal(result.success, false);
  assert.equal(h.sync.snapshot().active, false);
});

test('leader page gone stops sync', async () => {
  const h = harness();
  await h.sync.toggle('a');
  h.sync.accountGone('a');
  await flush();
  assert.equal(h.sync.snapshot().active, false);
});
