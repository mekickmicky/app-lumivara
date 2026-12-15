'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeCapture, packetType } = require('../desktop/packet-capture.cjs');

test('packetType reads the JSON type field and falls back sensibly', () => {
  assert.equal(packetType('{"type":"use","item":"x"}'), 'use');
  assert.equal(packetType('{"a":1,"b":2}'), '{a,b}');
  assert.equal(packetType('[binary 12 bytes]'), '(binary)');
  assert.match(packetType('hello'), /^\(text:/);
});

test('steady repeating packets are summarised, rare ones kept with the input before them', () => {
  const start = 1_000_000;
  const packets = [];
  for (let i = 0; i < 30; i += 1) packets.push({ t: start + i * 1000, data: '{"type":"move","x":' + i + '}' });
  for (let i = 0; i < 10; i += 1) packets.push({ t: start + i * 3000 + 7, data: '{"type":"ping"}' });
  packets.push({ t: start + 12_400, data: '{"type":"interact","id":"chest"}' });
  packets.sort((a, b) => a.t - b.t);
  const inputs = [{ t: start + 12_000, kind: 'key', key: ' ', code: 'Space' }];
  const report = analyzeCapture({ startedAt: start, stoppedAt: start + 30_000, packets, inputs }, { character: 'A' });
  const kinds = Object.fromEntries(report.types.map((row) => [row.type, row.kind]));
  assert.equal(kinds.move, 'repeating');
  assert.equal(kinds.ping, 'noise-known');
  assert.equal(kinds.interact, 'action');
  assert.equal(report.actions.length, 1);
  assert.deepEqual(report.actions[0].packet, { type: 'interact', id: 'chest' });
  assert.equal(report.actions[0].afterInput.code, 'Space');
  assert.equal(report.actions[0].afterInput.msBefore, 400);
  assert.equal(report.character, 'A');
});
