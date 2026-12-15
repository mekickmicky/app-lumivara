'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { lanternBoonsScript } = require('../desktop/lantern-boons.cjs');

function fakePage(mapName, cards) {
  const clicked = [];
  const cardNodes = cards.map((text) => ({
    dataset: { boon: '' }, textContent: text, offsetParent: {}, getClientRects: () => [1],
    querySelector: () => ({ textContent: text }), click: () => clicked.push(text),
  }));
  const document = {
    body: {},
    querySelector: (selector) => (selector === '.minimap-name' ? { textContent: mapName } : null),
    querySelectorAll: () => cardNodes,
  };
  const window = {};
  return { window, document, clicked };
}
function run(page, on) {
  return new Function('window', 'document', 'MutationObserver', 'setInterval', 'clearInterval', `return ${lanternBoonsScript(on)}`)(
    page.window, page.document, undefined, () => 1, () => {});
}

test('picks Lumen first, only on The Last Lantern, and can be turned off', () => {
  const page = fakePage('The Last Lantern', ['+10% ATK', '+50 Lumen', 'ความเร็ววิ่ง +5%']);
  const status = run(page, true);
  assert.deepEqual(page.clicked, ['+50 Lumen']);
  assert.equal(status.count, 1);
  assert.equal(status.inLantern, true);
  assert.equal(run(page, false).enabled, false);
  const other = fakePage('Forgotten Depths', ['+50 Lumen']);
  run(other, true);
  assert.deepEqual(other.clicked, []);
});
