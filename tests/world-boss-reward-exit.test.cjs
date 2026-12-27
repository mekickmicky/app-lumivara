const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorldBossController } = require('../desktop/world-boss-controller.cjs');

// Round 2026-12-24 03:05: game scene unreadable (sceneReady false) and the status API failing now and then.
// After the reward mark the controller must still wait 10 s, turn Auto off, switch the class back, then leave.
test('World Boss leaves 10 s after the reward even when the game scene cannot be read', async () => {
  let clock = 1_000_000;
  let flaky = 0;
  const actions = [];
  const timers = [];
  let inRoom = true;
  const state = () => {
    flaky += 1;
    const statusOk = flaky % 2 === 0;
    return { success: true, sceneReady: false, localReadAvailable: false, room: inRoom, roomConfirmed: inRoom,
      uiMap: inRoom ? 'shattered breach' : 'town', lifeState: 'alive', y: 36, autoOn: true, rewardEligible: true,
      statusAvailable: statusOk, quotaAvailable: statusOk, status: statusOk ? { on: true, current: { id: 7, area: 'breach' } } : null,
      mine: statusOk ? { count: 1, limit: 3 } : null, contributionPercent: 0.5 };
  };
  const controller = createWorldBossController({
    request: async (request) => {
      actions.push(request.action);
      if (request.action === 'worldBossState') return state();
      if (request.action === 'worldBossHoldW') return { success: true, ready: true, y: 36 };
      if (request.action === 'worldBossExit') { inRoom = false; return { success: true, exited: true, room: false }; }
      return { success: true };
    },
    restoreInRoom: async (transaction) => { actions.push('restoreInRoom'); transaction.classRestored = true; },
    restore: async () => ({ success: true, arrived: true }),
    now: () => clock,
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
    initialState: { enabled: true, transaction: { stage: 'FIGHTING', enteredRoom: true, roomSeenAt: clock, rangeChanged: true, roomConfigured: true, rangeRadius: 300, eventKey: 'id:7' } },
  });
  const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise((r) => setImmediate(r)); };
  await settle();
  for (let i = 0; i < 14 && !actions.includes('worldBossExit'); i += 1) {
    clock += 1200;
    const fn = timers.shift(); assert.ok(fn, 'a tick is scheduled'); fn(); await settle();
  }
  const autoOff = actions.indexOf('worldBossAutoOff');
  const classBack = actions.indexOf('restoreInRoom');
  const exit = actions.indexOf('worldBossExit');
  assert.ok(exit > 0, 'left the room');
  assert.ok(autoOff >= 0 && autoOff < classBack && classBack < exit, 'Auto off, then class back, then leave');
  controller.dispose();
});
