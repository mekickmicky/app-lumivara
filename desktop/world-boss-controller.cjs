const { randomUUID } = require('node:crypto');

const INTERVAL_MS = 1200;
const QUALIFY_MS = 10_000;
// A completed-event latch older than this is never treated as the same event. Protects against
// servers that reuse the same event id for every daily spawn.
const COMPLETED_EVENT_TTL_MS = 3 * 60 * 60 * 1000;

function normalizeWorldBossQuota(mine) {
  const count = mine?.count;
  const limit = mine?.limit;
  if (!Number.isInteger(count) || count < 0 || !Number.isInteger(limit) || limit < 0) return null;
  return { count, limit, remaining: Math.max(0, limit - Math.min(count, limit)) };
}

function createWorldBossController({ request, report = () => {}, log = () => {}, configureInRoom = async () => {}, restoreInRoom = async () => {}, step = () => {}, prepare = async () => null, restore = async () => {}, initialState = {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let enabled = initialState.enabled === true;
  let disposed = false;
  let generation = 0;
  let timer = null;
  let busy = false;
  let phase = enabled ? 'CHECKING' : 'OFF';
  let error = '';
  let transaction = initialState.transaction || null;
  if (transaction?.stage === 'ENTRY') {
    if (!Number.isFinite(transaction.entryRequestedAt)) transaction.entryRequestedAt = 0;
    if (!Number.isInteger(transaction.entryAttempts)) transaction.entryAttempts = 1;
  }
  let completedEventKey = initialState.completedEventKey || '';
  let completedAt = Number.isFinite(initialState.completedAt) ? initialState.completedAt : 0;
  let lastLogged = '';
  // Step log for the World Boss page: each step once per round (key), plus uncertain checks and failures.
  const stepsDone = new Set();
  const stepOnce = (key, level, message) => {
    if (key && stepsDone.has(key)) return;
    if (key) stepsDone.add(key);
    try { step(level, message); } catch {}
  };
  let lastEventLogged = '';
  let eventWasActive = initialState.eventWasActive === true;
  let reviveRequested = false;
  // Qualification must be continuous within this live process. Reloads start a fresh timer.
  let qualifyingSince = 0;
  let qualifyingLastReadAt = 0;
  let quotaState = null;
  let contributionPercent = null;

  const snapshot = () => ({ enabled, phase, error, quota: quotaState, contributionPercent, qualifyingSince: qualifyingSince || null,
    transaction, completedEventKey, completedAt, eventWasActive, updatedAt: now() });
  const publish = (next, reason = '') => {
    phase = next; error = reason;
    const line = `${next}${reason ? ` (${reason})` : ''}`;
    if (line !== lastLogged) {
      lastLogged = line; try { log(`phase ${line}`); } catch {}
      if (['ERROR', 'RECOVERING', 'WAITING_FOR_EXIT', 'WAITING_FOR_EXIT_CONTROL'].includes(next) && reason) stepOnce('', next === 'ERROR' ? 'error' : 'warning', `ติดขัด: ${reason}`);
      if (next === 'WAITING_FOR_FARM_POINT' && reason) stepOnce(`farm-point:${reason}`, 'warning', `ยังเข้าบอสไม่ได้: ${reason}`);
    }
    report(snapshot());
  };
  const live = (token) => !disposed && generation === token;
  const continuing = (token) => live(token) && (enabled || Boolean(transaction));
  const call = async (action, fields = {}, token = generation) => {
    if (!live(token)) return { success: false, reason: 'cancelled' };
    const result = await request({ requestId: randomUUID(), action, ...fields, isCurrent: () => live(token) });
    return live(token) ? result : { success: false, reason: 'cancelled' };
  };
  const schedule = (token, delay = INTERVAL_MS) => {
    if (!continuing(token)) return;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => { timer = null; void tick(token); }, delay);
  };
  const action = async (name, token, fields) => {
    const result = await call(name, fields, token);
    if (!result?.success) throw new Error(result?.reason || `${name}-failed`);
    return result;
  };
  const eventIdentity = (event) => {
    if (event?.id != null) return `id:${event.id}`;
    if (event?.spawnedAt != null) return `spawn:${event.spawnedAt}`;
    if (event?.startedAt != null) return `start:${event.startedAt}`;
    // The API does not always return an event id. In that case the persisted active/inactive
    // latch prevents a reload from treating the same continuously active breach as new.
    return '';
  };
  const tick = async (token) => {
    if (!continuing(token) || busy) return;
    busy = true;
    try {
      const state = await call('worldBossState', {}, token);
      if (!state?.success) throw new Error(state?.reason || 'world-boss-state-unavailable');
      const event = state.status?.current;
      const quota = normalizeWorldBossQuota(state.mine);
      quotaState = quota;
      contributionPercent = Number.isFinite(state.contributionPercent) ? state.contributionPercent : null;
      const active = state.status?.on === true && event?.area === 'breach' && event.fell !== true && !event.outcome;
      const eventKey = eventIdentity(event);
      const eventLine = `status on=${state.status?.on} area=${event?.area ?? '-'} fell=${event?.fell ?? '-'} outcome=${event?.outcome ?? '-'} key=${eventKey || '-'} active=${active} quota=${quota ? `${quota.count}/${quota.limit}` : '-'} scene=${state.sceneReady === true} room=${state.room === true}`;
      if (eventLine !== lastEventLogged) { lastEventLogged = eventLine; try { log(eventLine); } catch {} }

      if (transaction) {
        await advanceTransaction(state, token);
        return;
      }
      if (!state.statusAvailable || !state.quotaAvailable || !quota) throw new Error('world-boss-data-unavailable');

      if (!active) {
        if (eventWasActive) stepOnce('', 'info', 'World Boss จบรอบแล้ว');
        stepsDone.clear();
        eventWasActive = false;
        // Any inactive reading ends the previous event, so the next spawn is always new even when
        // the server reuses the same event id every day.
        if (completedEventKey) { completedEventKey = ''; completedAt = 0; }
        publish(enabled ? 'WAITING_FOR_EVENT' : 'OFF');
        return;
      }
      if (!eventKey && !eventWasActive) {
        // A fresh inactive -> active edge is the identity for events without server identifiers.
        completedEventKey = '';
      }
      stepOnce('spawned', 'info', `พบ World Boss เกิดแล้ว · โควตา ${quota ? `${quota.count}/${quota.limit}` : '?'}`);
      eventWasActive = true;
      if (completedEventKey && now() - completedAt > COMPLETED_EVENT_TTL_MS) { completedEventKey = ''; completedAt = 0; }
      if (!enabled) { publish('STOPPED_WAITING_FOR_RETURN'); return; }
      if (!quota || quota.remaining <= 0) { stepOnce('no-quota', 'warning', 'โควตาหมด · ไม่เข้าบอส'); publish('WAITING_FOR_QUOTA'); return; }
      if (eventKey && eventKey === completedEventKey) { stepOnce('already-done', 'info', 'รอบนี้ทำไปแล้ว · รอรอบถัดไป'); publish('WAITING_FOR_NEXT_EVENT'); return; }
      if (!eventKey && completedEventKey === 'latch:completed') { publish('WAITING_FOR_NEXT_EVENT'); return; }
      if (state.exitCapability !== true) { publish('WAITING_FOR_EXIT_CONTROL', 'world-boss-exit-control-unverified'); return; }
      // Only the boss room itself blocks here. An unreadable scene (e.g. Save Mode) is fine: prepare()
      // unlocks Save Mode first and the bridge re-checks the scene before clicking enter.
      if (state.room === true) {
        publish('WAITING_FOR_FARM_POINT', 'world-boss-origin-not-confirmed');
        return;
      }
      if (state.sceneReady !== true) log('scene not readable (save mode?) · continuing to prepare');

      publish('PREPARING');
      const prepared = await prepare(event);
      if (!prepared || prepared.success === false || !prepared.originPoint) {
        publish('WAITING_FOR_FARM_POINT', prepared?.reason || 'world-boss-origin-unavailable');
        return;
      }
      if (!live(token)) {
        transaction = { ...prepared, eventKey: eventKey || 'latch:active', event, stage: 'RETURNING' };
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        publish('STOPPING', 'world-boss-stop-requested');
        return;
      }
      transaction = { ...prepared, eventKey: eventKey || 'latch:active', event, stage: 'ENTRY', entryRequestedAt: 0, entryAttempts: 0 };
      if (!enabled) {
        transaction.stage = 'RETURNING';
        return;
      }
      qualifyingSince = 0;
      qualifyingLastReadAt = 0;
      // Enter first; range and job are changed inside the boss room (see advanceTransaction).
      publish('ENTERING');
      transaction.entryRequestedAt = now();
      transaction.entryAttempts = 1;
      const entered = await action('worldBossEnter', token, {});
      log(`enter: ${entered.reason || 'sent'}`);
      stepOnce('enter-1', entered.reason === 'world-boss-enter-packet-sent-unconfirmed' ? 'warning' : 'info',
        entered.reason === 'world-boss-enter-packet-sent-unconfirmed' ? 'ส่งคำสั่งเข้าห้องบอสแล้ว แต่ยังไม่เห็นแมพเปลี่ยน (ไม่แน่ใจ)' : 'ส่งคำสั่งเข้าห้องบอสแล้ว');
      transaction.stage = 'ENTRY';
    } catch (failure) {
      if (live(token)) {
        if (transaction) { qualifyingSince = 0; qualifyingLastReadAt = 0; }
        const reason = failure?.message || 'world-boss-failed';
        const exitControlUnavailable = reason === 'world-boss-exit-control-unavailable' || reason === 'world-boss-exit-window-unavailable';
        const phase = transaction?.stage === 'EXITING'
          ? (exitControlUnavailable ? 'WAITING_FOR_EXIT_CONTROL' : 'WAITING_FOR_EXIT')
          : transaction ? 'RECOVERING' : 'ERROR';
        publish(phase, reason);
      }
    } finally {
      busy = false;
      schedule(continuing(generation) ? generation : token);
    }
  };

  // Put the farm range and job back while still inside the boss room, once, right before leaving.
  const exitRoom = async (token) => {
    // Only put back what was actually changed inside the confirmed boss room.
    if (transaction && transaction.roomSettingsRestored !== true && (transaction.rangeChanged === true || transaction.roomConfigured === true)) {
      transaction.roomSettingsRestored = true;
      log('restoring range and job inside the boss room before leaving');
      const range = await call('worldBossSetRange', { rangeEnabled: transaction.rangeEnabled === true, rangeRadius: transaction.rangeRadius || 300 }, token);
      if (!range?.success) log(`range restore in room failed: ${range?.reason || 'unknown'}`);
      stepOnce('range-restored', range?.success ? 'info' : 'error', range?.success
        ? `คืนระยะในห้องบอสแล้ว (${transaction.rangeEnabled === true ? `เปิด ${transaction.rangeRadius}` : 'ปิด'})` : `คืนระยะไม่สำเร็จ: ${range?.reason || 'unknown'}`);
      try { await restoreInRoom(transaction); } catch (failure) { log(`restore in room failed: ${failure?.message || failure}`); }
    }
    const exited = await action('worldBossExit', token, {});
    if (exited?.exited === true && exited.room !== true) stepOnce('left-room', 'info', 'ออกจากห้องบอสแล้ว');
    return exited;
  };
  const advanceTransaction = async (state, token) => {
    const inRoom = state.room === true;
    if (!state.success || state.localReadAvailable === false || state.sceneReady !== true || !state.statusAvailable || !state.quotaAvailable) {
      qualifyingSince = 0;
      qualifyingLastReadAt = 0;
    }
    if (transaction.stage === 'RETURNING') {
      await restoreTransaction(token);
      return;
    }
    if (transaction.stage === 'EXITING') {
      if (inRoom) {
        const exited = await exitRoom(token);
        if (exited.room === true || exited.exited !== true) {
          publish('WAITING_FOR_EXIT', exited.reason || 'world-boss-exit-unconfirmed');
          return;
        }
      } else if (state.sceneReady !== true) {
        publish('WAITING_FOR_EXIT', 'world-boss-exit-unconfirmed');
        return;
      }
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    }
    if (inRoom) {
      transaction.enteredRoom = true;
      const eventEnded = state.statusAvailable && (state.status?.on === false
        || state.status?.current?.fell === true || Boolean(state.status?.current?.outcome));
      if (eventEnded) {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        transaction.stage = 'EXITING';
        publish('EXITING');
        const exited = await exitRoom(token);
        if (exited.room === true || exited.exited !== true) {
          publish('WAITING_FOR_EXIT', exited.reason || 'world-boss-exit-unconfirmed');
          return;
        }
        transaction.stage = 'RETURNING';
        await restoreTransaction(token);
        return;
      }
      if (!enabled) {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        transaction.stage = 'EXITING';
        publish('EXITING', 'world-boss-stop-requested');
        const exited = await exitRoom(token);
        if (exited.room === true || exited.exited !== true) {
          publish('WAITING_FOR_EXIT', exited.reason || 'world-boss-exit-unconfirmed');
          return;
        }
        transaction.stage = 'RETURNING';
        await restoreTransaction(token);
        return;
      }
      // Safety: only touch range/job when both the game scene and the map name in the UI say "boss room".
      if (state.roomConfirmed !== true) {
        stepOnce('room-unconfirmed', 'warning', `อยู่ในฉากห้องบอส แต่ชื่อแมพบนจอยังไม่ใช่ห้องบอส (ui=${state.uiMap || '-'}) · ยังไม่เปลี่ยนระยะ/อาชีพ`);
        publish('WAITING_FOR_ROOM_READBACK', `world-boss-map-name-unconfirmed ui=${state.uiMap || '-'}`);
        return;
      }
      stepOnce('room-confirmed', 'info', 'ยืนยันแล้วว่าอยู่ในห้องบอส (ฉากเกม + ชื่อแมพ)');
      await action('worldBossSetRange', token, { rangeEnabled: false, rangeRadius: transaction.rangeRadius });
      if (transaction.rangeChanged !== true) stepOnce('range-off', 'info', 'ปิดระยะในห้องบอสแล้ว');
      transaction.rangeChanged = true;
      if (state.lifeState === 'dead') {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        if (!reviveRequested) {
          publish('REVIVING');
          stepOnce('', 'warning', 'ตัวละครตายในห้องบอส · กดฟื้น');
          await action('worldBossRevive', token, {});
          reviveRequested = true;
        } else publish('REVIVING', 'waiting-for-revive');
        return;
      }
      reviveRequested = false;
      if (transaction.stage === 'ENTRY') {
        transaction.stage = 'FIGHTING';
      }
      if (transaction.roomConfigured !== true) {
        transaction.roomConfigured = true;
        publish('CONFIGURING');
        try { await configureInRoom(transaction); } catch (failure) { log(`configure in room failed: ${failure?.message || failure}`); }
        if (!live(token)) return;
      }
      // Reassert combat policy after a revive or UI interruption.
      await action('worldBossEnsureAuto', token, {});
      await action('worldBossApproach', token, {});
      // The combat and navigation actions may take time; only start/continue the timer
      // from a fresh, fully readable state after they finish.
      const fresh = await call('worldBossState', {}, token);
      if (!fresh?.success || fresh.sceneReady !== true || fresh.room !== true) {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        publish('FIGHTING', 'world-boss-state-unavailable');
        return;
      }
      if (fresh.lifeState === 'dead') {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        publish('REVIVING');
        await action('worldBossRevive', token, {});
        reviveRequested = true;
        return;
      }
      if (!fresh.statusAvailable || !fresh.quotaAvailable) {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        publish('FIGHTING', 'world-boss-data-unavailable');
        return;
      }
      const eventEndedFresh = fresh.status?.on === false || fresh.status?.current?.fell === true || Boolean(fresh.status?.current?.outcome);
      const percent = fresh.contributionPercent;
      const qualifies = fresh.lifeState === 'alive' && fresh.rewardEligible === true && Number.isFinite(percent) && percent >= 2;
      if (eventEndedFresh) {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        transaction.stage = 'EXITING';
        publish('EXITING');
        const exited = await exitRoom(token);
        if (exited.room === true || exited.exited !== true) {
          publish('WAITING_FOR_EXIT', exited.reason || 'world-boss-exit-unconfirmed');
          return;
        }
        transaction.stage = 'RETURNING';
      }
      if (transaction.stage === 'RETURNING') {
        await restoreTransaction(token);
        return;
      }
      if (qualifies) {
        if (qualifyingLastReadAt && now() - qualifyingLastReadAt > INTERVAL_MS * 3) qualifyingSince = 0;
        if (!qualifyingSince) qualifyingSince = now();
        qualifyingLastReadAt = now();
        publish('QUALIFYING');
        stepOnce('qualifying', 'info', `ได้สิทธิ์รับรางวัลแล้ว (${percent}%) · รอยืนยัน 10 วินาที`);
        if (now() - qualifyingSince < QUALIFY_MS) return;
        stepOnce('qualified', 'info', 'ยืนยันสิทธิ์รับรางวัลครบ 10 วินาที');
      } else {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        publish('FIGHTING');
        return;
      }
      transaction.stage = 'EXITING';
      publish('EXITING');
      const exited = await exitRoom(token);
      if (exited.room === true || exited.exited !== true) {
        publish('WAITING_FOR_EXIT', exited.reason || 'world-boss-exit-unconfirmed');
        return;
      }
    } else if (transaction.stage === 'ENTRY' && enabled && state.sceneReady === true && state.statusAvailable && state.status?.on === true) {
      // Avoid spending quota on repeated clicks while the scene transition is pending.
      if (now() - transaction.entryRequestedAt >= 20_000 && transaction.entryAttempts < 3) {
        publish('ENTERING');
        transaction.entryRequestedAt = now();
        transaction.entryAttempts += 1;
        const retried = await action('worldBossEnter', token, {});
        log(`enter: ${retried.reason || 'sent'}`);
        stepOnce(`enter-${transaction.entryAttempts}`, 'warning', `ยังไม่เข้าห้อง · ส่งคำสั่งเข้าใหม่ครั้งที่ ${transaction.entryAttempts}`);
      } else if (now() - transaction.entryRequestedAt >= 20_000 && transaction.entryAttempts >= 3) {
        stepOnce('enter-failed', 'error', 'เข้าห้องบอสไม่สำเร็จหลังลอง 3 ครั้ง · ยกเลิกและกลับจุดฟาร์ม (ไม่ได้เปลี่ยนระยะ/อาชีพ)');
        transaction.stage = 'RETURNING';
        await restoreTransaction(token);
        return;
      } else publish('WAITING_FOR_BREACH', 'world-boss-entry-pending');
      qualifyingSince = 0;
      return;
    } else if (transaction.enteredRoom && state.sceneReady === true) {
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    } else if (transaction.stage === 'ENTRY' && enabled && state.sceneReady === true
      && now() - transaction.entryRequestedAt >= 20_000 && transaction.entryAttempts >= 3) {
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    } else if (transaction.stage === 'ENTRY' && !enabled) {
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    } else if (transaction.stage === 'RETURNING' || (state.sceneReady === true && (state.statusAvailable && (state.status?.on === false
      || state.status?.current?.fell === true || Boolean(state.status?.current?.outcome))))) {
      transaction.stage = 'RETURNING';
    } else if (transaction.stage !== 'RETURNING') {
      qualifyingSince = 0;
      publish('WAITING_FOR_ROOM_READBACK', 'world-boss-room-state-unconfirmed');
      return;
    }
    if (transaction.stage === 'EXITING') transaction.stage = 'RETURNING';
    if (transaction.stage === 'RETURNING') {
      await restoreTransaction(token);
    }
  };

  const restoreTransaction = async (token) => {
    publish('RETURNING');
    const result = await restore(transaction);
    if (!live(token)) return;
    if (!result?.success || result.arrived === false || result.waiting === true) {
      publish('RETURNING', result?.reason || 'returning-to-origin');
      return;
    }
    stepOnce('complete', 'info', 'กลับถึงจุดฟาร์มแล้ว · จบรอบ World Boss');
    completedEventKey = transaction.eventKey === 'latch:active' ? 'latch:completed' : (transaction.eventKey || 'latch:completed');
    completedAt = now();
    eventWasActive = true;
    transaction = null;
    qualifyingSince = 0;
    qualifyingLastReadAt = 0;
    publish(enabled ? 'COMPLETE' : 'OFF');
  };

  const start = () => {
    if (disposed) return snapshot();
    if (enabled) { if (!busy) void tick(generation); return snapshot(); }
    enabled = true;
    generation += 1;
    const token = generation;
    publish(transaction ? 'RETURNING' : 'CHECKING');
    void tick(token);
    return snapshot();
  };
  const stop = async () => {
    enabled = false;
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (!transaction) { generation += 1; qualifyingSince = 0; qualifyingLastReadAt = 0; publish('OFF'); }
    else publish('STOPPING', 'world-boss-stop-requested');
    // Continue the persisted transaction through exit and the verified farm return.
    if (transaction && !busy) {
      const token = generation;
      if (disposed) return snapshot();
      void tick(token);
    }
    return snapshot();
  };
  const dispose = () => {
    disposed = true;
    enabled = false;
    generation += 1;
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  if (enabled || transaction) queueMicrotask(() => { if (!disposed) void tick(generation); });
  return { start, stop, dispose, snapshot };
}

module.exports = { createWorldBossController, normalizeWorldBossQuota, INTERVAL_MS };
