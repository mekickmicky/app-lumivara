const test = require('node:test');
const assert = require('node:assert/strict');
const { DRAWER_RAIL_WIDTH, drawerBounds } = require('../desktop/drawer-layout.cjs');

test('collapsed function rail sits beside the game, while the opened drawer overlaps it', () => {
  const gameViewport = { x: 250.4, y: 160.2, width: 720.6, height: 600.8 };
  const gameRight = Math.round(gameViewport.x) + Math.round(gameViewport.width);
  const collapsed = drawerBounds(gameViewport, false);
  const expanded = drawerBounds(gameViewport, true);

  assert.equal(collapsed.x, gameRight);
  assert.equal(collapsed.width, DRAWER_RAIL_WIDTH);
  assert.equal(expanded.x + expanded.width, collapsed.x + collapsed.width);
  assert.ok(expanded.x < gameRight);
  assert.equal(expanded.width, 370);
  assert.equal(expanded.y, collapsed.y);
  assert.equal(expanded.height, collapsed.height);
});

test('opened drawer stays within the available game and rail width', () => {
  const gameViewport = { x: 0, y: 0, width: 300, height: 180 };
  const bounds = drawerBounds(gameViewport, true);
  assert.equal(bounds.width, 245);
  assert.equal(bounds.x + bounds.width, 350);
  assert.ok(bounds.x >= 0);
});
