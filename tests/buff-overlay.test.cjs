const test = require('node:test');
const assert = require('node:assert/strict');

test('account-button BUFF overlay requires enabled rotation, visible selector, offline game, and future deadline', async () => {
  const { buffOverlayPresentation } = await import('../src/domain/buff-overlay.mjs');
  const valid = { enabled: true, rotationEnabled: true, selectorVisible: true, gameReady: false, phase: 'WAIT_SELECTOR_COOLDOWN', nextActionAt: 25_000 };
  assert.deepEqual(buffOverlayPresentation(valid, 0), {
    context: 'BUFF', digits: 'CD 00:25',
    accessibleLabel: 'Buff rotation is waiting at the character selector; 00:25 remaining',
  });
  assert.equal(buffOverlayPresentation({ ...valid, enabled: false }, 0), null);
  assert.equal(buffOverlayPresentation({ ...valid, rotationEnabled: false }, 0), null);
  assert.equal(buffOverlayPresentation({ ...valid, selectorVisible: false }, 0), null);
  assert.equal(buffOverlayPresentation({ ...valid, gameReady: true }, 0), null);
  assert.equal(buffOverlayPresentation({ ...valid, nextActionAt: 0 }, 0), null);
  assert.equal(buffOverlayPresentation(valid, 25_000), null);

  const accountA = buffOverlayPresentation(valid, 0);
  const accountB = buffOverlayPresentation({ ...valid, selectorVisible: false }, 0);
  assert.ok(accountA);
  assert.equal(accountB, null);
});
