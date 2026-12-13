const test = require('node:test');
const assert = require('node:assert/strict');

test('Buff countdown labels the 25-second selector gate and clears on stop or expiry', async () => {
  const { buffCountdownLabel, formatBuffCountdown } = await import('../src/domain/buff-presentation.mjs');
  assert.equal(formatBuffCountdown(25_000, 0), '00:25');
  assert.equal(formatBuffCountdown(1_001, 0), '00:02');
  assert.equal(buffCountdownLabel({ status: 'ON', phase: 'WAIT_SELECTOR_COOLDOWN', nextRunAt: 25_000 }, 0), 'เลือกตัวละครใน 00:25');
  assert.equal(buffCountdownLabel({ status: 'ON', phase: 'WAIT_POST_LOGIN_IMMUNITY', nextRunAt: 25_000 }, 0), 'เริ่มรอบบัพใน 00:25');
  assert.equal(buffCountdownLabel({ status: 'OFF', phase: 'WAIT_SELECTOR_COOLDOWN', nextRunAt: 25_000 }, 0), null);
  assert.equal(buffCountdownLabel({ status: 'ON', phase: 'WAIT_SELECTOR_COOLDOWN', nextRunAt: 0 }, 0), null);
});
