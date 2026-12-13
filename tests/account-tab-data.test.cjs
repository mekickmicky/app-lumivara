const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  accountTabDataScript,
  normalizeAccountTabData,
  updateSavedAccountTabData,
  liveAccountTabInfo,
  vitalPercent,
  parseHp,
} = require('../desktop/account-tab-data.cjs');

test('reads the profile card fields used by account tabs', () => {
  const values = {
    '#mm-avatar': { getAttribute: () => 'data:image/png;base64,aGVsbG8=' },
    '#mm-player-level': { textContent: 'Lv. 150' },
    '#mm-player-class': { textContent: 'Kensei' },
    '#mm-player-name': { textContent: 'LastLife' },
    '#mm-player-silver': {
      textContent: '1.54M',
      parentElement: { getAttribute: () => '1,545,410 Silver' },
    },
    '#mm-val-hp': { textContent: '19127 / 19854' },
    '#mm-val-sp': { textContent: '401 / 609' },
  };
  const card = { querySelector: (selector) => values[selector] || null };
  const document = { getElementById: (id) => id === 'mm-profile-card' ? card : null };
  const data = normalizeAccountTabData(vm.runInNewContext(accountTabDataScript, { document }));
  assert.deepEqual(data, {
    characterName: 'LastLife', className: 'Kensei', avatar: 'data:image/png;base64,aGVsbG8=',
    level: 'Lv. 150', silver: '1.54M', silverFull: '1,545,410 Silver',
    hp: '19127 / 19854', sp: '401 / 609',
  });
  const profile = { name: 'account-1' };
  assert.equal(updateSavedAccountTabData(profile, data), true);
  assert.equal(profile.characterName, 'LastLife');
  assert.equal(profile.avatar, data.avatar);
  assert.equal(updateSavedAccountTabData(profile, data), false);
  const info = liveAccountTabInfo('account-id', data);
  assert.equal(info.accountId, 'account-id');
  assert.equal(info.level, 'Lv. 150');
  assert.equal(info.silverFull, '1,545,410 Silver');
  assert.ok(Math.abs(info.hpPercent - 96.3383) < 0.01);
  assert.ok(Math.abs(info.spPercent - 65.8456) < 0.01);
  assert.equal(info.hp, undefined);
  assert.equal(profile.hp, undefined);
});

test('vital bars handle empty, zero, and oversized values', () => {
  assert.equal(vitalPercent('0 / 100'), 0);
  assert.equal(vitalPercent('150 / 100'), 100);
  assert.equal(vitalPercent('1,000 / 2,000'), 50);
  assert.equal(vitalPercent('0 / 0'), null);
  assert.equal(vitalPercent(''), null);
  assert.equal(vitalPercent('6,289 / 6,289 +4,220'), 100);
  const hp = parseHp('6,289 / 6,289 +4,220');
  assert.equal(hp.current, 6289);
  assert.equal(hp.maximum, 6289);
  assert.equal(hp.shield, 4220);
  assert.equal(hp.hpPercent, 100);
  assert.ok(Math.abs(hp.hpFillPercent - 59.844) < 0.01);
  assert.ok(Math.abs(hp.shieldPercent - 40.156) < 0.01);
  assert.equal(hp.display, '6,289 / 6,289 +4,220');
});

test('keeps the previous identity when the card is missing or an avatar URL is unsafe', () => {
  assert.equal(vm.runInNewContext(accountTabDataScript, {
    document: { getElementById: () => null },
  }), null);
  const data = normalizeAccountTabData({ characterName: '-', className: '', avatar: 'https://elsewhere.invalid/a.png' });
  const profile = { characterName: 'Saved', className: 'Archer' };
  assert.equal(data.avatar, '');
  assert.equal(updateSavedAccountTabData(profile, data), false);
  assert.equal(liveAccountTabInfo('account-id', data), null);
  assert.equal(profile.characterName, 'Saved');
});
