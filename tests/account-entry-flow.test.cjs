const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runAccountEntryFlow, persistConfirmedManualCharacterIndex } = require('../desktop/account-entry-flow.cjs');
const { readProfileStore, writeProfileStore } = require('../desktop/profile-store.cjs');

test('first account entry presses Start and leaves a first-time player at the selector', async () => {
  let surface = { startVisible: true, startButtonCount: 1, selectorVisible: false, characterSlots: 0, gameReady: false };
  let starts = 0; let selected = 0;
  const result = await runAccountEntryFlow({
    readState: async () => ({ success: true, state: surface }),
    clickStart: async () => { starts += 1; surface = { selectorVisible: true, characterSlots: 3, gameReady: false }; return { success: true }; },
    selectCharacter: async () => { selected += 1; return { success: true }; },
    lastManualCharacterIndex: null,
  });
  assert.equal(result.reason, 'selector-awaiting-manual-choice');
  assert.equal(starts, 1);
  assert.equal(selected, 0);
});

test('saved manual slot is selected once after Start and login requires game-ready confirmation', async () => {
  let surface = { startVisible: true, startButtonCount: 1, selectorVisible: false, gameReady: false };
  let starts = 0; const selected = [];
  const result = await runAccountEntryFlow({
    readState: async () => ({ success: true, state: surface }),
    clickStart: async () => { starts += 1; surface = { selectorVisible: true, characterSlots: 3, gameReady: false }; return { success: true }; },
    selectCharacter: async (index) => { selected.push(index); surface = { selectorVisible: false, characterSlots: 3, gameReady: true }; return { success: true, state: surface }; },
    lastManualCharacterIndex: 2,
  });
  assert.equal(result.reason, 'character-entry-confirmed');
  assert.equal(starts, 1);
  assert.deepEqual(selected, [2]);
});

test('already game-ready account is left untouched', async () => {
  let starts = 0; let selected = 0;
  const result = await runAccountEntryFlow({
    readState: async () => ({ success: true, state: { gameReady: true, selectorVisible: false } }),
    clickStart: async () => { starts += 1; return { success: true }; },
    selectCharacter: async () => { selected += 1; return { success: true }; },
    lastManualCharacterIndex: 1,
  });
  assert.equal(result.reason, 'already-in-game');
  assert.equal(starts, 0);
  assert.equal(selected, 0);
});

test('a lost Start response reconciles selector readiness without clicking Start twice', async () => {
  let reads = 0; let starts = 0;
  const result = await runAccountEntryFlow({
    readState: async () => {
      reads += 1;
      return { success: true, state: reads === 1
        ? { startVisible: true, startButtonCount: 1, gameReady: false, selectorVisible: false }
        : { gameReady: false, selectorVisible: true, characterSlots: 2 } };
    },
    clickStart: async () => { starts += 1; return { success: false, reason: 'page-changed-during-command' }; },
    selectCharacter: async () => ({ success: true }),
  });
  assert.equal(result.reason, 'selector-awaiting-manual-choice');
  assert.equal(starts, 1);
});

test('switching accounts cancels a pending readiness attempt before it can click', async () => {
  let current = true; let clicks = 0;
  const result = await runAccountEntryFlow({
    isCurrent: () => current,
    readState: async () => ({ success: false, reason: 'page-loading' }),
    clickStart: async () => { clicks += 1; return { success: true }; },
    selectCharacter: async () => ({ success: true }),
    sleep: async () => { current = false; },
  });
  assert.equal(result.reason, 'cancelled');
  assert.equal(clicks, 0);
});

test('manual slot is saved only after confirmed game entry and reloads independently of Buff rotation', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lumivara-character-slot-'));
  const filePath = path.join(directory, 'accounts.json');
  const profile = { id: 'account-a', name: 'account-1', automation: { buffConfig: { characterIndex: 2 } } };
  const other = { id: 'account-b', name: 'account-2', lastManualCharacterIndex: 0 };
  try {
    assert.equal(await persistConfirmedManualCharacterIndex(profile, { manualCharacterIndex: 1, characterAvailable: true, socketOpen: true, gameReady: false, selectorVisible: true }, async () => {}), null);
    assert.equal((await persistConfirmedManualCharacterIndex(profile, { manualCharacterIndex: 1, characterAvailable: true, socketOpen: true, gameReady: true, selectorVisible: false }, async () => writeProfileStore(filePath, [profile, other]))).changed, true);
    const restored = await readProfileStore(filePath);
    assert.equal(restored[0].lastManualCharacterIndex, 1);
    assert.equal(restored[0].automation.buffConfig.characterIndex, 2);
    assert.equal(restored[1].lastManualCharacterIndex, 0);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('failed manual-slot persistence restores the in-memory value for a later retry', async () => {
  const profile = { lastManualCharacterIndex: 0 };
  await assert.rejects(persistConfirmedManualCharacterIndex(profile, {
    manualCharacterIndex: 1, characterAvailable: true, socketOpen: true, gameReady: true, selectorVisible: false,
  }, async () => { throw new Error('disk-failed'); }), /disk-failed/);
  assert.equal(profile.lastManualCharacterIndex, 0);
});
