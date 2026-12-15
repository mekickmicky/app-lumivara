'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dungeonSetupScript, normalizeTicketAmount } = require('../desktop/dungeon-setup.cjs');

test('ticket amount must be a whole number 1-999', () => {
  assert.equal(normalizeTicketAmount('3'), 3);
  for (const bad of [0, -1, 1.5, 'x', 1000, null]) assert.equal(normalizeTicketAmount(bad), null);
});

test('setup script is a valid expression carrying restore flag, amount and ticket id', () => {
  const prepare = dungeonSetupScript(false, 4);
  assert.doesNotThrow(() => new Function(`return ${prepare}`));
  assert.match(prepare, /\(false, 4, "depths_map"\)$/);
  assert.match(dungeonSetupScript(true, 0), /\(true, 0, "depths_map"\)$/);
});
