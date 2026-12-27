const { randomUUID } = require('node:crypto');

const INTERVAL_MS = 1000;
const QUALIFY_MS = 10_000;
// A completed-event latch older than this is never treated as the same event. Protects against
// servers that reuse the same event id for every daily spawn.
const COMPLETED_EVENT_TTL_MS = 3 * 60 * 60 * 1000;
// World Boss spawns every 3 hours from 00:00 Bangkok time (UTC+7), often a minute or so late.
// Outside the spawn window the status is polled slowly; inside it, every INTERVAL_MS.
const SPAWN_PERIOD_MS = 3 * 60 * 60 * 1000;
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const IDLE_INTERVAL_MS = 30_000;
// User rule (2026-12-16): only start entering in the first minutes of a round (e.g. 21:00-21:05; +1 min
// because the boss spawns about a minute late), and never enter the same round twice, even after a restart.
const ENTRY_WINDOW_MS = 6 * 60 * 1000;
const spawnRound = (at) => Math.floor((at + BANGKOK_OFFSET_MS) / SPAWN_PERIOD_MS);
const msIntoRound = (at) => ((at + BANGKOK_OFFSET_MS) % SPAWN_PERIOD_MS + SPAWN_PERIOD_MS) % SPAWN_PERIOD_MS;
const inSpawnWindow = (at) => {
  const cycle = ((at + BANGKOK_OFFSET_MS) % SPAWN_PERIOD_MS + SPAWN_PERIOD_MS) % SPAWN_PERIOD_MS;
  return cycle < 20 * 60 * 1000 || cycle > SPAWN_PERIOD_MS - 2 * 60 * 1000;
};
// Never sit outside the room holding the account: give up entering after this long and go back to farming.
const ENTRY_GIVE_UP_MS = 150_000;
const MAX_ENTRY_ATTEMPTS = 50; // socket only, resent every ENTRY_RESEND_MS until ENTRY_GIVE_UP_MS
const ENTRY_RESEND_MS = 3000;
const BOSS_HP_STALL_MS = 15_000;
const REVIVE_SETTLE_MS = 3000;
const QUALIFY_READ_GAP_MS = 15_000;
const CLASS_RESTORE_WAIT_MS = 45_000; // game refuses changeClass while in combat (~30 s after the last hit, round 2026-12-24)
const BOSS_GONE_EXIT_MS = 20_000; // user 2026-12-22: boss gone from the room this long = round over, even if the API still says active

const BOSS_CENTRE_MAX_Y = 37; // user 2026-12-22: room centre is minimap Y ~35 (spawn ~56); W lowers Y; at most 37 counts as there
// While the game is loading a map (likely the boss room) the entry give-up waits, up to this much longer.
const ENTRY_LOADING_GRACE_MS = 60_000;
// An event whose entry failed (never got into the room) is tried this many more times before it is latched as done.
const ENTRY_RETRY_ROUNDS = 1;
const ENTRY_METHOD_LABELS = { packet: 'packet ของเกม', socket: 'ส่ง packet ตรงทาง websocket', button: 'กดปุ่มในหน้าต่าง World Boss', pointer: 'กดปุ่มแบบ pointer event', trusted: 'คลิกเมาส์จริง' };
// In the breach scene but the room cannot be confirmed: leave instead of standing idle.
const ROOM_CONFIRM_GIVE_UP_MS = 30_000;
// Dead in the boss room: press revive again this long after the previous attempt finished, rotating the press method.
const REVIVE_RETRY_MS = 8_000;
// Room state unreadable (Save Mode re-locked, page loading) or the screen cannot be unlocked: stop waiting after this
// long so the account is not held (Auto/F locked) forever. Outside the room -> return; in the room -> leave.
const READBACK_GIVE_UP_MS = 90_000;

// The game's range input only takes 50..2000 in steps of 10 (the bridge rejects anything else), so a value
// read in Save Mode or from an old preset (e.g. 255) is snapped to the nearest valid one.
function normalizeRangeRadius(value, fallback = 300) {
  let radius = Number(value);
  if (!Number.isFinite(radius)) radius = Number(fallback);
  if (!Number.isFinite(radius)) radius = 300;
  radius = Math.min(2000, Math.max(50, radius));
  return 50 + Math.round((radius - 50) / 10) * 10;
}

function normalizeWorldBossQuota(mine) {
  const count = mine?.count;
  const limit = mine?.limit;
  if (!Number.isInteger(count) || count < 0 || !Number.isInteger(limit) || limit < 0) return null;
  return { count, limit, remaining: Math.max(0, limit - Math.min(count, limit)) };
}

function createWorldBossController({ request, report = () => {}, log = () => {}, configureInRoom = async () => {}, restoreInRoom = async () => {}, step = () => {}, entryOrder = () => ['socket', 'packet', 'button', 'pointer', 'trusted'], recordEntry = () => {}, ensureAccess = async () => ({ success: true }), autoWanted = () => true, prepare = async () => null, restore = async () => {}, initialState = {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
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
  let nextDelay = INTERVAL_MS;
  let dataFailures = 0;
  // Step log for the World Boss page: each step once per round (key), plus uncertain checks and failures.
  const stepsDone = new Set();
  const stepOnce = (key, level, message) => {
    if (key && stepsDone.has(key)) return;
    if (key) stepsDone.add(key);
    // The key lets the drawer build the per-round checklist from the log.
    try { step(level, message, key); } catch (failure) { log(`world boss step log failed: ${failure?.message || failure}`); }
  };
  let lastEventLogged = '';
  let eventWasActive = initialState.eventWasActive === true;
  // eventKey -> rounds that ended without getting into the room (in memory only).
  const failedEntryRounds = new Map();
  let lastReviveAt = 0;
  let reviveAttempts = 0;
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
      // A single failed status/quota fetch is normal network noise: only record it when it repeats.
      const transientData = reason === 'world-boss-data-unavailable' && dataFailures < 3;
      if (['ERROR', 'RECOVERING', 'WAITING_FOR_EXIT', 'WAITING_FOR_EXIT_CONTROL'].includes(next) && reason && !transientData) stepOnce('', next === 'ERROR' ? 'error' : 'warning', `ติดขัด: ${reason}`);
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
    // No server id: the 3-hour spawn round (Bangkok time) is the identity of the event.
    if (event) return `round:${spawnRound(now())}`;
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
      const active = state.status?.on === true && event?.area === 'breach' && !event.fell && !event.outcome;
      const eventKey = eventIdentity(event);
      const eventLine = `status on=${state.status?.on} area=${event?.area ?? '-'} fell=${event?.fell ?? '-'} outcome=${event?.outcome ?? '-'} key=${eventKey || '-'} active=${active} quota=${quota ? `${quota.count}/${quota.limit}` : '-'} scene=${state.sceneReady === true} room=${state.room === true} confirmed=${state.roomConfirmed === true} sceneArea=${state.sceneArea || '-'} ui=${state.uiMap || '-'}`;
      if (eventLine !== lastEventLogged) { lastEventLogged = eventLine; try { log(eventLine); } catch {} }

      if (transaction) {
        await advanceTransaction(state, token);
        return;
      }
      if (!state.statusAvailable || !state.quotaAvailable || !quota) { dataFailures += 1; throw new Error('world-boss-data-unavailable'); }
      dataFailures = 0;

      // In the boss room (by the on-screen map name) with no round of ours running: the round is over or was
      // already done. Leave the room instead of standing there (user 2026-12-22).
      if (state.room === true && state.roomConfirmed === true && (!active || (eventKey && eventKey === completedEventKey) || completedEventKey === 'latch:completed')) {
        stepOnce('leftover-room-exit', 'warning', 'อยู่ในห้องบอสแต่ไม่มีรอบที่ต้องตีแล้ว · ออกจากห้อง');
        const exited = await call('worldBossExit', {}, token).catch((failure) => ({ success: false, reason: failure?.message }));
        publish('WAITING_FOR_EXIT', exited?.exited === true ? 'leftover-room-exited' : (exited?.reason || 'leftover-room-exit-pending'));
        return;
      }
      if (!active) {
        if (eventWasActive) stepOnce('', 'info', 'World Boss จบรอบแล้ว');
        stepsDone.clear();
        eventWasActive = false;
        // Any inactive reading ends the previous event, so the next spawn is always new even when
        // the server reuses the same event id every day.
        if (completedEventKey && !completedEventKey.startsWith('round:')) { completedEventKey = ''; completedAt = 0; }
        publish(enabled ? 'WAITING_FOR_EVENT' : 'OFF');
        if (!inSpawnWindow(now())) nextDelay = IDLE_INTERVAL_MS;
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
      if (eventKey && eventKey === completedEventKey) { stepOnce('already-done', 'info', 'รอบนี้ทำไปแล้ว · รอรอบถัดไป'); publish('WAITING_FOR_NEXT_EVENT'); if (!inSpawnWindow(now())) nextDelay = IDLE_INTERVAL_MS; return; }
      if (!eventKey && completedEventKey === 'latch:completed') { publish('WAITING_FOR_NEXT_EVENT'); if (!inSpawnWindow(now())) nextDelay = IDLE_INTERVAL_MS; return; }
      if (msIntoRound(now()) > ENTRY_WINDOW_MS) {
        stepOnce('window-passed', 'warning', `เลยช่วงเวลาเข้าบอสของรอบนี้แล้ว (เข้าได้ ${Math.round(ENTRY_WINDOW_MS / 60000)} นาทีแรกหลังบอสเกิด) · รอรอบถัดไป`);
        publish('WAITING_FOR_NEXT_EVENT', 'entry-window-passed');
        if (!inSpawnWindow(now())) nextDelay = IDLE_INTERVAL_MS;
        return;
      }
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
      transaction = { ...prepared, eventKey: eventKey || 'latch:active', event, stage: 'ENTRY', entryRequestedAt: 0, entryAttempts: 0, entryStartedAt: now() };
      if (!enabled) {
        transaction.stage = 'RETURNING';
        return;
      }
      qualifyingSince = 0;
      qualifyingLastReadAt = 0;
      // Enter first; range and job are changed inside the boss room (see advanceTransaction).
      publish('ENTERING');
      await tryEnter(token);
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
      const delay = transaction ? INTERVAL_MS : nextDelay;
      nextDelay = INTERVAL_MS;
      schedule(continuing(generation) ? generation : token, delay);
    }
  };

  // Continuous-wait timer for WAITING_FOR_ROOM_READBACK. A gap of a few ticks without waiting restarts it.
  const readbackWaitExpired = () => {
    if (!transaction.readbackWaitLastAt || now() - transaction.readbackWaitLastAt > INTERVAL_MS * 5) transaction.readbackWaitSince = now();
    transaction.readbackWaitLastAt = now();
    return now() - transaction.readbackWaitSince >= READBACK_GIVE_UP_MS;
  };

  // Dead in the boss room: press revive, and again every REVIVE_RETRY_MS while still dead (the bridge rotates
  // the press method per attempt). A failed press is not an error: the next tick simply tries again.
  let bossHpSince = 0;
  // Walk to the boss after entering, after a revive, when our % stalls, or when Auto drags the character away.
  let needCenter = true;
  let reviveSettleUntil = 0; let centreReadyHits = 0; let bossGoneSince = 0;
  let walkLeg = 1; let walkStalls = 0; let walkLastDistance = null; let walkNote = ''; let lastTargetName = ''; let walkSentAt = 0;
  let bossHpLast = -Infinity; // last seen contribution %
  const checkStates = new Map();
  // Log a loop check only when its result changes.
  const check = (name, ok, badMessage, okMessage) => {
    if (checkStates.get(name) === ok) return;
    checkStates.set(name, ok);
    const message = ok ? okMessage : badMessage;
    if (message) { try { step(ok ? 'info' : 'warning', message, `check-${name}`); } catch (failure) { log(`world boss step log failed: ${failure?.message || failure}`); } }
  };
  const reviveInRoom = async (token) => {
    if (lastReviveAt && now() - lastReviveAt < REVIVE_RETRY_MS) {
      publish('REVIVING', `waiting-for-revive attempt=${reviveAttempts}`);
      return;
    }
    const attempt = reviveAttempts;
    reviveAttempts += 1;
    publish('REVIVING', `revive-attempt=${reviveAttempts}`);
    if (attempt === 0) stepOnce('', 'warning', 'ตัวละครตายในห้องบอส · กดฟื้น');
    const result = await call('worldBossRevive', { attempt }, token).catch((failure) => ({ success: false, reason: failure?.message || 'world-boss-revive-failed' }));
    if (!live(token)) return;
    lastReviveAt = now();
    if (result?.success) {
      if (attempt > 0) stepOnce('', 'info', `ฟื้นในห้องบอสสำเร็จ (ครั้งที่ ${reviveAttempts})`);
      stepOnce('', 'info', 'ข้อ 2: ฟื้นแล้ว · ลูปจะเช็กตำแหน่ง (ข้อ 4) และ Auto (ข้อ 5) ต่อเอง');
      // Revive puts the character back at the room's start point: give the HUD time to show the new spot,
      // then walk to the centre again (a stale Y read right after revive used to count as "already there").
      reviveSettleUntil = now() + REVIVE_SETTLE_MS; centreReadyHits = 0;
      checkStates.delete('position'); checkStates.delete('auto'); bossHpSince = 0; needCenter = true; walkLastDistance = null; walkStalls = 0; walkLeg = 1; walkNote = ''; walkSentAt = 0;
      publish('REVIVING', result.reason || 'world-boss-revived');
      return;
    }
    const reason = result?.reason || 'world-boss-revive-failed';
    try { log(`revive attempt ${reviveAttempts} failed: ${reason}`); } catch {}
    if (reviveAttempts === 1 || reviveAttempts % 5 === 0) stepOnce('', 'warning', `กดฟื้นยังไม่ติด (ครั้งที่ ${reviveAttempts}: ${reason}) · จะกดซ้ำทุก ${Math.round(REVIVE_RETRY_MS / 1000)} วินาที`);
    publish('REVIVING', `${reason} attempt=${reviveAttempts}`);
  };

  // One entry attempt. Attempts rotate through the methods (best one first) and every result is recorded.
  const tryEnter = async (token) => {
    // User decision (2026-12-17): only the websocket packet ever worked reliably; the UI methods are gone.
    const order = ['socket'];
    if (transaction.entryMethod && transaction.entryResultRecorded !== true && transaction.entryAttempts > 0) {
      try { recordEntry(transaction.entryMethod, false, 'no-room-after-send'); } catch {}
      if (transaction.entryAttempts === 1 || transaction.entryAttempts % 10 === 0) stepOnce(`enter-noroom-${transaction.entryAttempts}`, 'warning', `ส่ง packet เข้าห้องแล้ว ${transaction.entryAttempts} ครั้ง ยังไม่เข้า · ส่งซ้ำทุก ${ENTRY_RESEND_MS / 1000} วินาที`);
    }
    transaction.entryAttempts = (transaction.entryAttempts || 0) + 1;
    transaction.entryResultRecorded = false;
    const method = order[(transaction.entryAttempts - 1) % order.length];
    transaction.entryMethod = method;
    transaction.entryRequestedAt = now();
    publish('ENTERING', method);
    const result = await call('worldBossEnter', { method }, token);
    log(`enter attempt ${transaction.entryAttempts} via ${method}: ${result?.reason || 'no-result'}`);
    if (!result?.success) {
      try { recordEntry(method, false, result?.reason || 'not-sent'); } catch {}
      transaction.entryResultRecorded = true;
      // Could not even send: move on to the next method soon instead of waiting the full window.
      transaction.entryRequestedAt = now() - ENTRY_RESEND_MS;
      stepOnce(`enter-${transaction.entryAttempts}`, 'warning', `ครั้งที่ ${transaction.entryAttempts}: วิธี "${ENTRY_METHOD_LABELS[method]}" ใช้ไม่ได้ (${result?.reason || 'unknown'})`);
      return;
    }
    if (transaction.entryAttempts === 1 || result.moved) stepOnce(`enter-${transaction.entryAttempts}`, result.moved ? 'info' : 'warning', `ครั้งที่ ${transaction.entryAttempts}: เข้าห้องด้วยวิธี "${ENTRY_METHOD_LABELS[method]}"${result.moved ? ' · เกมเริ่มย้ายแมพ' : ' · ส่งแล้วแต่ยังไม่เห็นแมพเปลี่ยน (ไม่แน่ใจ)'}`);
  };

  // Put the job and farm range back while still inside the boss room, once, right before leaving.
  const exitRoom = async (token) => {
    // Only put back what was actually changed inside the confirmed boss room.
    if (transaction && transaction.roomSettingsRestored !== true && (transaction.rangeChanged === true || transaction.roomConfigured === true)) {
      // Round 2026-12-24 00:03: the game refuses a class change while the character is in combat (Auto still
      // hitting), so the switch back failed 3 times and only worked ~30 s later outside. Turn Auto off first,
      // then keep trying the class each tick for up to CLASS_RESTORE_WAIT_MS before leaving.
      if (!transaction.exitAutoOffAt) {
        transaction.exitAutoOffAt = now();
        await call('worldBossAutoOff', {}, token).catch(() => null);
        stepOnce('exit-auto-off', 'info', 'ปิด Auto ก่อนสลับอาชีพกลับ (เกมไม่ให้เปลี่ยนอาชีพระหว่างต่อสู้)');
      }
      if (transaction.classRestored !== true && now() - transaction.exitAutoOffAt < CLASS_RESTORE_WAIT_MS) {
        try { await restoreInRoom(transaction); } catch (failure) { log(`restore in room failed: ${failure?.message || failure}`); }
        if (transaction.classRestored !== true) return { success: true, exited: false, room: true, reason: 'waiting-out-of-combat-for-class-switch' };
      }
      transaction.roomSettingsRestored = true;
      // User order (2026-12-19): job back first, then range, then leave the room.
      log('restoring range inside the boss room before leaving');
      const range = await call('worldBossSetRange', { rangeEnabled: transaction.rangeEnabled === true, rangeRadius: normalizeRangeRadius(transaction.rangeRadius) }, token);
      if (!range?.success) log(`range restore in room failed: ${range?.reason || 'unknown'}`);
      stepOnce('range-restored', range?.success ? 'info' : 'error', range?.success
        ? `คืนระยะในห้องบอสแล้ว (${transaction.rangeEnabled === true ? `เปิด ${transaction.rangeRadius}` : 'ปิด'})` : `คืนระยะไม่สำเร็จ: ${range?.reason || 'unknown'}`);
    }
    const exited = await action('worldBossExit', token, {});
    if (exited?.exited === true && exited.room !== true) stepOnce('left-room', 'info', 'ออกจากห้องบอสแล้ว');
    return exited;
  };
  const advanceTransaction = async (state, token) => {
    const inRoom = state.room === true;
    // Round 2026-12-24 03:05: the game scene is never readable any more (and the status API often fails), and
    // this reset the 10 s reward wait on every tick, so accounts never left after the reward. Only a failed
    // state read starts the wait over; the reward mark itself is read from the screen.
    if (!state.success) {
      qualifyingSince = 0;
      qualifyingLastReadAt = 0;
    }
    if (transaction.stage === 'RETURNING') {
      if (inRoom) {
        // Gave up entering but the game put the character in the boss room after all: leave it before walking back.
        stepOnce('returning-in-room', 'warning', 'พบว่าอยู่ในห้องบอสระหว่างกลับจุดฟาร์ม · ออกจากห้องก่อน');
        transaction.stage = 'EXITING';
        publish('EXITING', 'world-boss-in-room-while-returning');
        const exited = await exitRoom(token);
        if (exited.room === true || exited.exited !== true) { publish('WAITING_FOR_EXIT', exited.reason || 'world-boss-exit-unconfirmed'); return; }
        transaction.stage = 'RETURNING';
      }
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
      } else if (state.sceneReady !== true && !(state.uiMap && !/breach/i.test(state.uiMap))) {
        // Out of the room is read from the on-screen map name; the scene is often unreadable (user 2026-12-22:
        // left the room, transaction stayed in EXITING and the tab would not unlock).
        publish('WAITING_FOR_EXIT', 'world-boss-exit-unconfirmed');
        return;
      }
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    }
    if (!inRoom && transaction.stage === 'ENTRY' && transaction.enteredRoom !== true) {
      if (!Number.isFinite(transaction.entryStartedAt)) transaction.entryStartedAt = now();
      const entryElapsed = now() - transaction.entryStartedAt;
      if (entryElapsed >= ENTRY_GIVE_UP_MS && state.mapLoading === true && entryElapsed < ENTRY_GIVE_UP_MS + ENTRY_LOADING_GRACE_MS) {
        // The game is loading a map right now (most likely the boss room): do not give up mid-load.
        publish('WAITING_FOR_BREACH', 'world-boss-map-loading');
        return;
      }
      if (entryElapsed >= ENTRY_GIVE_UP_MS) {
        stepOnce('enter-timeout', 'error', `ไม่ได้เข้าห้องบอสภายใน ${Math.round(ENTRY_GIVE_UP_MS / 1000)} วินาที · ยกเลิกและกลับไปฟาร์ม (ไม่ได้เปลี่ยนระยะ/อาชีพ)`);
        transaction.stage = 'RETURNING';
        await restoreTransaction(token);
        return;
      }
    }
    if (inRoom) {
      // Save Mode stayed on for the packet entry; the room needs the game screen (range, job, revive, fighting).
      const access = await ensureAccess('อยู่ในห้องบอสแล้ว');
      if (!access?.success) {
        if (readbackWaitExpired()) {
          stepOnce('room-unlock-timeout', 'error', `ปลด Save Mode ในห้องบอสไม่ได้นาน ${Math.round(READBACK_GIVE_UP_MS / 1000)} วินาที · ออกจากห้องและกลับจุดฟาร์ม`);
          transaction.stage = 'EXITING';
          publish('EXITING', 'world-boss-room-unlock-timeout');
          return;
        }
        publish('WAITING_FOR_ROOM_READBACK', `save-mode-unlock-failed ${access?.reason || ''}`.trim());
        return;
      }
      if (access.acquired) return; // read the room again on the next tick with the screen unlocked
      transaction.enteredRoom = true;
      if (!Number.isFinite(transaction.roomSeenAt)) transaction.roomSeenAt = now();
      if (transaction.entryMethod && transaction.entryResultRecorded !== true) {
        transaction.entryResultRecorded = true;
        try { recordEntry(transaction.entryMethod, true, ''); } catch {}
        stepOnce('enter-ok', 'info', `เข้าห้องบอสสำเร็จด้วยวิธี "${ENTRY_METHOD_LABELS[transaction.entryMethod] || transaction.entryMethod}" (ครั้งที่ ${transaction.entryAttempts}) · จำวิธีนี้ไว้ใช้ก่อนรอบหน้า`);
      }
      const eventEnded = state.statusAvailable && (state.status?.on === false
        || Boolean(state.status?.current?.fell) || Boolean(state.status?.current?.outcome));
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
      // The status API can stay "active" after the boss died (user 2026-12-22), and a character that never got
      // the reward would then stay in the room. At the centre the boss is always in the scene: if it has been
      // gone for BOSS_GONE_EXIT_MS, the round is over, so leave.
      const atCentre = Number.isFinite(state.y) && state.y <= BOSS_CENTRE_MAX_Y && state.lifeState !== 'dead';
      // Only when the game scene is readable: an unreadable scene has no mobs at all (00:02 round: false exit, job
      // switched back before the reward).
      if (state.roomConfirmed === true && atCentre && state.sceneReady === true && state.bossInScene === false) {
        if (!bossGoneSince) bossGoneSince = now();
      } else bossGoneSince = 0;
      if (bossGoneSince && now() - bossGoneSince >= BOSS_GONE_EXIT_MS) {
        bossGoneSince = 0;
        stepOnce('boss-gone-exit', 'warning', `ไม่เห็นตัวบอสในห้อง ${BOSS_GONE_EXIT_MS / 1000} วินาที · ถือว่าจบรอบ ออกจากห้องและกลับจุดฟาร์ม`);
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        transaction.stage = 'EXITING';
        publish('EXITING', 'world-boss-not-in-room');
        const exited = await exitRoom(token);
        if (exited.room === true || exited.exited !== true) { publish('WAITING_FOR_EXIT', exited.reason || 'world-boss-exit-unconfirmed'); return; }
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
      if (state.roomConfirmed !== true && transaction.rangeChanged !== true && now() - transaction.roomSeenAt >= ROOM_CONFIRM_GIVE_UP_MS) {
        stepOnce('room-unconfirmed-exit', 'error', `ยืนยันห้องบอสไม่ได้ภายใน ${Math.round(ROOM_CONFIRM_GIVE_UP_MS / 1000)} วินาที (ui=${state.uiMap || '-'}) · ออกจากห้องโดยไม่เปลี่ยนระยะ/อาชีพ`);
        transaction.stage = 'EXITING';
        publish('EXITING', 'world-boss-room-unconfirmed');
        const exited = await exitRoom(token);
        if (exited.room === true || exited.exited !== true) { publish('WAITING_FOR_EXIT', exited.reason || 'world-boss-exit-unconfirmed'); return; }
        transaction.stage = 'RETURNING';
        await restoreTransaction(token);
        return;
      }
      if (state.roomConfirmed !== true && transaction.rangeChanged !== true) {
        stepOnce('room-unconfirmed', 'warning', `อยู่ในฉากห้องบอส แต่ชื่อแมพบนจอยังไม่ใช่ห้องบอส (ui=${state.uiMap || '-'}) · ยังไม่เปลี่ยนระยะ/อาชีพ`);
        publish('WAITING_FOR_ROOM_READBACK', `world-boss-map-name-unconfirmed ui=${state.uiMap || '-'}`);
        return;
      }
      stepOnce('room-confirmed', 'info', 'ยืนยันแล้วว่าอยู่ในห้องบอส (ฉากเกม + ชื่อแมพ)');
      await action('worldBossSetRange', token, { rangeEnabled: false, rangeRadius: normalizeRangeRadius(transaction.rangeRadius) });
      if (transaction.rangeChanged !== true) stepOnce('range-off', 'info', 'ปิดระยะในห้องบอสแล้ว');
      transaction.rangeChanged = true;
      if (state.lifeState === 'dead') {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        await reviveInRoom(token);
        return;
      }
      lastReviveAt = 0;
      reviveAttempts = 0;
      if (transaction.stage === 'ENTRY') {
        transaction.stage = 'FIGHTING';
      }
      if (transaction.roomConfigured !== true) {
        transaction.roomConfigured = true;
        publish('CONFIGURING');
        try { await configureInRoom(transaction); } catch (failure) { log(`configure in room failed: ${failure?.message || failure}`); }
        if (!live(token)) return;
        checkStates.clear(); bossHpSince = 0; needCenter = true; walkLastDistance = null; walkStalls = 0; walkLeg = 1; walkNote = ''; walkSentAt = 0;
        check('job', true, '', 'ข้อ 3: ตั้งอาชีพ/ระยะในห้องบอสแล้ว');
        return; // next tick reads a fresh state
      }
      // In-room loop (user plan 2026-12-17): one ordered check per tick, act on the first one that fails.
      // 4. Position (user 2026-12-22): hold W while the minimap Y is above BOSS_CENTRE_MAX_Y (the room centre); checked every tick.
      //    The minimap/navigation walk never reached the centre. W stays held while Auto is on, and the Auto
      //    check (step 5) still runs every tick, so walking does not end the tick.
      const walkingToCentre = needCenter || !(Number.isFinite(state.y) && state.y <= BOSS_CENTRE_MAX_Y);
      let holdingW = false;
      if (now() < reviveSettleUntil) {
        publish('FIGHTING', 'revived-waiting-for-respawn-position');
        return;
      }
      if (walkingToCentre) {
        const walk = await call('worldBossHoldW', { maxY: BOSS_CENTRE_MAX_Y }, token).catch((failure) => ({ success: false, reason: failure?.message || 'world-boss-hold-w-failed' }));
        if (!live(token)) return;
        if (walk?.success && walk.ready === true && reviveSettleUntil && centreReadyHits < 1) {
          // First Y >= centre read after a revive: confirm it on the next tick before trusting it.
          centreReadyHits += 1;
          publish('FIGHTING', `revived-confirming-position y=${walk.y ?? '?'}`);
          return;
        }
        if (walk?.success && walk.ready === true) {
          needCenter = false; walkNote = ''; reviveSettleUntil = 0; centreReadyHits = 0;
          check('position', true, '', `ข้อ 4: ถึงจุดกลางห้องแล้ว (Y ${walk.y ?? '?'} ≤ ${BOSS_CENTRE_MAX_Y})`);
          try { step('info', `ข้อ 4 · ถึงจุดกลางห้องแล้ว · Y ${walk.y ?? '?'}`, 'walk-center'); } catch (failure) { log(`world boss step log failed: ${failure?.message || failure}`); }
        } else {
          holdingW = walk?.success === true;
          checkStates.set('position', false);
          const note = walk?.success ? `ข้อ 4 · กด W เดินไปจุดกลางห้อง · Y ${walk.y ?? '?'} (ต้อง ≤ ${BOSS_CENTRE_MAX_Y})`
            : `ข้อ 4 · กด W เดินไปจุดกลางห้องไม่ได้ (${walk?.reason || 'unknown'})`;
          // Log when what is happening changes, not every tick.
          const noteKey = note.replace(/Y [\d.?]+ /, '');
          if (noteKey !== walkNote) { walkNote = noteKey; try { step(walk?.success ? 'info' : 'warning', note, walk?.success ? 'walk-progress' : 'walk-center'); } catch (failure) { log(`world boss step log failed: ${failure?.message || failure}`); } }
          log(`walk-w ${JSON.stringify({ ok: walk?.success, x: walk?.x, y: walk?.y, holding: walk?.holding, reason: walk?.reason })}`);
          bossHpSince = 0;
          publish('FIGHTING', `walking-w y=${walk?.y ?? '?'}`);
          // No return: keep checking/turning on Auto while W is held.
        }
      } else {
        check('position', true, '', 'ข้อ 4: อยู่จุดกลางห้อง');
        const probe = await call('worldBossWalkToBoss', { leg: 0 }, token).catch(() => null);
        if (!live(token)) return;
        if (probe?.target?.name && probe.target.name !== lastTargetName) { lastTargetName = probe.target.name; log(`target frame: ${probe.target.name} (monster=${probe.target.monster}) boss=${probe.bossName || '?'}`); }
      }
      // 5. Auto on (unless the player turned it off with F).
      if (autoWanted() && state.autoOn !== true) {
        const auto = await call('worldBossEnsureAuto', {}, token).catch(() => null);
        if (!live(token)) return;
        // While W is held the game drops Auto again (manual move), so an unconfirmed Auto then is expected, not a
        // failure: it is turned on for good once the centre is reached.
        if (auto?.success !== true && holdingW) log(`auto not confirmed while walking (${auto?.reason || state.autoOn})`);
        else check('auto', auto?.success === true, `ข้อ 5: เปิด Auto ไม่ติด (${auto?.reason || state.autoOn})`, 'ข้อ 5: เปิด Auto แล้ว');
        bossHpSince = 0;
        publish('FIGHTING', auto?.success ? 'auto-enabled' : (auto?.reason || 'auto-unconfirmed'));
        return;
      }
      if (autoWanted()) check('auto', true, '', 'ข้อ 5: Auto เปิดอยู่');
      // 6. (removed 2026-12-22, user: ignore our %, only the reward mark matters)
      // The combat and navigation actions may take time; only start/continue the timer
      // from a fresh, fully readable state after they finish.
      const fresh = await call('worldBossState', {}, token);
      if (!fresh?.success || fresh.room !== true) {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        publish('FIGHTING', 'world-boss-state-unavailable');
        return;
      }
      if (fresh.lifeState === 'dead') {
        qualifyingSince = 0;
        qualifyingLastReadAt = 0;
        await reviveInRoom(token);
        return;
      }
      // The status/quota API fails often with many accounts (00:02 round 2026-12-22: every other second), and
      // each failure restarted the 10 s reward wait so it never finished. The reward mark is read from the
      // screen, so the API is only needed to see the event end.
      const eventEndedFresh = fresh.statusAvailable === true && (fresh.status?.on === false || Boolean(fresh.status?.current?.fell) || Boolean(fresh.status?.current?.outcome));
      const percent = fresh.contributionPercent;
      // User 2026-12-22: no 2% minimum any more; the game's "✓ ได้รับรางวัล" mark is enough.
      const qualifies = fresh.lifeState === 'alive' && fresh.rewardEligible === true;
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
        // Round 2026-12-24 00:03: a tick in the room takes a few seconds with many accounts, so the old 3 s gap
        // limit restarted the 10 s wait on every tick and the accounts fought until the boss died. Only a read
        // that is not qualifying (else branch) or a really long gap starts it over.
        if (qualifyingLastReadAt && now() - qualifyingLastReadAt > QUALIFY_READ_GAP_MS) qualifyingSince = 0;
        if (!qualifyingSince) qualifyingSince = now();
        qualifyingLastReadAt = now();
        publish('QUALIFYING');
        stepOnce('qualifying', 'info', 'ได้สิทธิ์รับรางวัลแล้ว · ตีต่อ 10 วินาทีแล้วออกจากห้อง');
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
    } else if (transaction.stage === 'ENTRY' && transaction.enteredRoom !== true && state.statusAvailable
      && (state.status?.on === false || Boolean(state.status?.current?.fell) || Boolean(state.status?.current?.outcome))) {
      // Round 2026-12-24 03:06: the boss had died but the status still said on=true, so entry kept being sent
      // (attempt 22, 23, ... world-boss-event-inactive). A fallen boss ends the entry: go back to the farm.
      stepOnce('enter-event-ended', 'warning', 'บอสตายแล้วก่อนเข้าห้อง · เลิกเข้าและกลับจุดฟาร์ม');
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    } else if (transaction.stage === 'ENTRY' && enabled && state.statusAvailable && state.status?.on === true) {
      // Avoid spending quota on repeated clicks while the scene transition is pending.
      if (state.mapLoading === true) publish('WAITING_FOR_BREACH', 'world-boss-map-loading');
      else if (now() - transaction.entryRequestedAt >= ENTRY_RESEND_MS && transaction.entryAttempts < MAX_ENTRY_ATTEMPTS) {
        await tryEnter(token);
      } else if (now() - transaction.entryRequestedAt >= ENTRY_RESEND_MS && transaction.entryAttempts >= MAX_ENTRY_ATTEMPTS) {
        if (transaction.entryMethod && transaction.entryResultRecorded !== true) { try { recordEntry(transaction.entryMethod, false, 'no-room-after-send'); } catch {} transaction.entryResultRecorded = true; }
        stepOnce('enter-failed', 'error', `เข้าห้องบอสไม่สำเร็จหลังส่ง ${MAX_ENTRY_ATTEMPTS} ครั้ง · ยกเลิกและกลับจุดฟาร์ม (ไม่ได้เปลี่ยนระยะ/อาชีพ)`);
        transaction.stage = 'RETURNING';
        await restoreTransaction(token);
        return;
      } else publish('WAITING_FOR_BREACH', 'world-boss-entry-pending');
      qualifyingSince = 0;
      return;
    } else if (transaction.enteredRoom && (state.sceneReady === true || (state.uiMap && !/breach/i.test(state.uiMap)))) {
      // Bug 2026-12-17 09:00: after the boss the game moved everyone out, the hidden canvas made the scene unreadable,
      // and the bot waited 90s. The on-screen map name is enough to know we are out of the room.
      stepOnce('out-of-room', 'info', `ออกจากห้องบอสแล้ว (ui=${String(state.uiMap).split('|')[0].slice(0, 40)}) · เริ่มคืนอาชีพ/ระยะ และกลับจุดฟาร์ม`);
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    } else if (transaction.stage === 'ENTRY' && enabled && state.sceneReady === true
      && now() - transaction.entryRequestedAt >= ENTRY_RESEND_MS && transaction.entryAttempts >= MAX_ENTRY_ATTEMPTS) {
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    } else if (transaction.stage === 'ENTRY' && !enabled) {
      transaction.stage = 'RETURNING';
      await restoreTransaction(token);
      return;
    } else if (transaction.stage === 'RETURNING' || (state.sceneReady === true && (state.statusAvailable && (state.status?.on === false
      || Boolean(state.status?.current?.fell) || Boolean(state.status?.current?.outcome))))) {
      transaction.stage = 'RETURNING';
    } else if (transaction.stage !== 'RETURNING') {
      qualifyingSince = 0;
      if (readbackWaitExpired()) {
        stepOnce('readback-timeout', 'error', `อ่านสถานะห้องบอสไม่ได้นาน ${Math.round(READBACK_GIVE_UP_MS / 1000)} วินาที · กลับจุดฟาร์ม`);
        transaction.stage = 'RETURNING';
        await restoreTransaction(token);
        return;
      }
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
    const roundKey = transaction.eventKey || 'latch:active';
    const failedRounds = failedEntryRounds.get(roundKey) || 0;
    if (transaction.enteredRoom !== true && transaction.skipWalk !== true && failedRounds < ENTRY_RETRY_ROUNDS) {
      // Never got into the room: try this same boss once more instead of waiting for the next spawn.
      failedEntryRounds.set(roundKey, failedRounds + 1);
      stepOnce('', 'warning', 'กลับถึงจุดฟาร์มแล้ว แต่รอบนี้ยังไม่ได้เข้าห้อง · จะลองเข้าบอสรอบนี้อีก 1 ครั้ง');
      stepsDone.clear();
    } else {
      // A return that ran out of time ends the round too, but must not read as "arrived" in the checklist.
      if (result.gaveUp === true) stepOnce('complete', 'error', 'เดินกลับจุดฟาร์มไม่สำเร็จในเวลาที่กำหนด · จบรอบ World Boss (ให้ Auto Farm เดินต่อ)');
      else stepOnce('complete', 'info', 'กลับถึงจุดฟาร์มแล้ว · จบรอบ World Boss');
      completedEventKey = transaction.eventKey === 'latch:active' ? 'latch:completed' : (transaction.eventKey || 'latch:completed');
      completedAt = now();
    }
    eventWasActive = true;
    transaction = null;
    lastReviveAt = 0;
    reviveAttempts = 0;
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

module.exports = { createWorldBossController, normalizeWorldBossQuota, normalizeRangeRadius, INTERVAL_MS, REVIVE_RETRY_MS, READBACK_GIVE_UP_MS };
