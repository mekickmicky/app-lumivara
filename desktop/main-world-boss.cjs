// World Boss: enter, fight, return.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { ACCOUNT_FARM_POINT_ID, applyFarmPreset } = require('./farm-presets-store.cjs');
const { createWorldBossController, normalizeRangeRadius } = require('./world-boss-controller.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

const WORLD_BOSS_CLASS_IDS = new Set(['swordman', 'mage', 'archer', 'acolyte', 'merchant', 'thief', 'mamushi', 'nekobaku', 'kensei', 'ironfist', 'king', 'sinister', 'harvestknight']);
function startWorldBossJobWatch(profile, classId) {
  clearInterval(appState.worldBossJobWatches.get(profile.id)?.timer);
  const startedAt = Date.now();
  let busy = false; let okStreak = 0;
  const stop = () => { clearInterval(appState.worldBossJobWatches.get(profile.id)?.timer); appState.worldBossJobWatches.delete(profile.id); };
  const timer = setInterval(async () => {
    if (busy) return;
    if (Date.now() - startedAt > 15 * 60_000 || appState.worldBossTransactions.has(profile.id) && !profile.automation?.worldBossConfig?.transaction?.returnStartedAt) { stop(); return; }
    const view = appState.gameViews.get(profile.id);
    if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return;
    busy = true;
    try {
      const read = await core.readWorldBossClass(view).catch(() => null);
      if (!read?.success || !read.classId) return;
      if (read.classId === classId) { okStreak += 1; if (okStreak >= 3) { core.worldBossStep(profile, 'info', `เช็กอาชีพหลังบอส: ${classId} ถูกต้อง · หยุดเช็ก`); stop(); } return; }
      okStreak = 0;
      core.worldBossStep(profile, 'warning', `เช็กอาชีพหลังบอส: ตอนนี้ ${read.classId} ไม่ใช่ ${classId} · เปลี่ยนกลับ`);
      await core.switchWorldBossClass(profile, view, classId, 'เช็กซ้ำหลังบอส').catch(() => null);
    } finally { busy = false; }
  }, 20_000);
  appState.worldBossJobWatches.set(profile.id, { timer, classId });
}
async function readWorldBossClass(view) {
  const read = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000);
  if (!read?.success) return { success: false, reason: read?.reason || 'class-read-failed' };
  const readback = core.pkClassReadback(read.state, null);
  return { success: true, state: read.state, classId: readback.unreliable ? '' : (readback.actualId || '') };
}
// Switch class with the same packet PK uses, then confirm it from the game. Best effort: up to 3 sends.
async function switchWorldBossClass(profile, view, classId, label) {
  // Checklist key in the World Boss drawer: set on entering, restored before leaving.
  const stepKey = label === 'ในห้องบอส' ? 'job-set' : label === 'ก่อนออกจากห้องบอส' ? 'job-restored' : 'job';
  if (!classId || !WORLD_BOSS_CLASS_IDS.has(classId)) return { success: true, skipped: true };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let current;
    try { current = await core.readWorldBossClass(view); } catch (error) { current = { success: false, reason: error.message }; }
    if (current.success && current.classId === classId) {
      core.worldBossLog(profile, `${label}: อาชีพ ${classId} ยืนยันแล้ว`);
      core.worldBossStep(profile, 'info', `${label}: เปลี่ยนอาชีพเป็น ${classId} แล้ว (ยืนยันจากเกม)`, stepKey);
      return { success: true };
    }
    if (current.success && current.state?.lifeState === 'dead') {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      continue;
    }
    let sent;
    try { sent = await core.requestPkClassPacket(profile.id, classId); } catch (error) { sent = { success: false, reason: error.message }; }
    core.worldBossLog(profile, `${label}: ส่งคำสั่งเปลี่ยนอาชีพ ${classId} ครั้งที่ ${attempt} · ${sent?.success ? 'ส่งแล้ว' : sent?.reason || 'ส่งไม่ได้'} · ตอนนี้ ${current.classId || '?'}`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  try {
    const final = await core.readWorldBossClass(view);
    if (final.success && final.classId === classId) {
      core.worldBossLog(profile, `${label}: อาชีพ ${classId} ยืนยันแล้ว`);
      core.worldBossStep(profile, 'info', `${label}: เปลี่ยนอาชีพเป็น ${classId} แล้ว (ยืนยันจากเกม)`, stepKey);
      return { success: true };
    }
    if (final.success && !final.classId) {
      core.worldBossStep(profile, 'warning', `${label}: ส่งคำสั่งเปลี่ยนเป็น ${classId} แล้ว แต่อ่านอาชีพยืนยันไม่ได้ (ไม่แน่ใจ)`, stepKey);
      return { success: false, reason: 'world-boss-class-unverified' };
    }
  } catch {}
  core.worldBossStep(profile, 'error', `${label}: เปลี่ยนอาชีพเป็น ${classId} ไม่สำเร็จหลังลอง 3 ครั้ง`, stepKey);
  core.worldBossLog(profile, `${label}: เปลี่ยนอาชีพ ${classId} ไม่สำเร็จหลังลอง 3 ครั้ง · ทำขั้นต่อไปเลย`);
  core.recordEvent(profile, 'warning', `World Boss: ${label} เปลี่ยนอาชีพ ${classId} ไม่สำเร็จ`);
  return { success: false, reason: 'world-boss-class-unconfirmed' };
}
const WORLD_BOSS_RETURN_GIVE_UP_MS = 600_000; // user (2026-12-17): must get back to the farm spot
// A boss transaction persisted longer ago than this is from an earlier app run and is closed without walking.
const WORLD_BOSS_STALE_TRANSACTION_MS = 30 * 60_000;
const WORLD_BOSS_ENTRY_METHODS = ['socket', 'packet', 'button', 'pointer', 'trusted'];
const WORLD_BOSS_ENTRY_LABELS = { packet: 'packet ของเกม', socket: 'websocket ตรง', button: 'กดปุ่มหน้าต่าง', pointer: 'กดปุ่มแบบ pointer event', trusted: 'คลิกเมาส์จริง' };
// "trusted" entry: a real OS-level mouse click on the World Boss enter button (Electron sendInputEvent).
// User request (2026-12-16): in the boss room (on arrival and after revive) click the screen center every 200ms for 4s so the character walks there.
async function worldBossClickScreenCenter(view, isCurrent, profile) {
  // A background tab's canvas is visibility:hidden, and hidden elements take no clicks: show it for the 4s, then restore.
  const currentY = await core.worldBossReadY(view);
  if (currentY !== null && currentY <= WORLD_BOSS_CENTER_MAX_Y) return { success: true, clicks: 0, startY: currentY, endY: currentY, reason: 'world-boss-already-center' };
  const effects = profile ? core.ensureFarmEffectsController(profile) : null;
  await Promise.resolve(effects?.setBackgrounded(false)).catch(() => {});
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Auto is the in-room loop's next check (step 5), not part of walking.
    // Mark these clicks as automation: a real mouseDown on a game view closes the feature drawer (bug 2026-12-17:
    // the center-click burst kept closing the drawer, so no panel could be opened during the boss).
    appState.automationMouseDispatches.add(view.webContents);
    let clicked;
    try { clicked = await core.worldBossClickScreenCenterNow(view, isCurrent); }
    finally { appState.automationMouseDispatches.delete(view.webContents); }
    return clicked;
  } finally { core.syncBackgroundCanvases(); }
}
// User rule (2026-12-16): in the boss room y > 40 means the character must walk; click the screen center every 200ms until y <= 40 (max 15s).
const WORLD_BOSS_CENTER_MAX_Y = 40;
async function worldBossReadY(view) {
  const pos = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossPosition' }, 3000).catch(() => null);
  return Number.isFinite(pos?.y) ? pos.y : null;
}
async function worldBossClickScreenCenterNow(view, isCurrent) {
  const bounds = view.getBounds();
  if (!(bounds.width > 0) || !(bounds.height > 0)) return { success: false, reason: 'game-view-hidden' };
  const x = Math.round(bounds.width / 2); const y = Math.round(bounds.height / 2);
  const startY = await core.worldBossReadY(view);
  if (startY !== null && startY <= WORLD_BOSS_CENTER_MAX_Y) return { success: true, clicks: 0, startY, endY: startY, reason: 'world-boss-already-center' };
  let clicks = 0; let endY = startY;
  const started = Date.now();
  while (Date.now() - started < 15000) {
    if (view.webContents.isDestroyed() || (isCurrent && !isCurrent())) break;
    view.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    view.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    view.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    clicks += 1;
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (clicks % 5 === 0) {
      endY = await core.worldBossReadY(view);
      if (endY !== null && endY <= WORLD_BOSS_CENTER_MAX_Y) break;
      // Position unreadable: fall back to the plain 4s of clicks.
      if (endY === null && startY === null && clicks >= 20) break;
    }
  }
  return { success: clicks > 0, clicks, startY, endY, arrived: endY !== null && endY <= WORLD_BOSS_CENTER_MAX_Y, reason: 'world-boss-clicked-center' };
}
async function worldBossTrustedEnter(view, force = false) {
  if (!force) {
    const state = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000);
    const event = state?.status?.current;
    if (state?.status?.on !== true || event?.area !== 'breach' || Boolean(event?.fell) || event?.outcome) return { success: false, method: 'trusted', reason: 'world-boss-event-inactive' };
    if (state.room === true) return { success: true, method: 'trusted', moved: true, reason: 'world-boss-already-in-room' };
  }
  const rect = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossEnterButtonRect' }, 6000);
  if (!rect?.success) return { success: false, method: 'trusted', reason: rect?.reason || 'world-boss-enter-button-missing' };
  const zoom = view.webContents.getZoomFactor?.() || 1;
  const x = Math.round(rect.x * zoom); const y = Math.round(rect.y * zoom);
  view.webContents.sendInputEvent({ type: 'mouseMove', x, y });
  view.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  view.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  const moved = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossWaitMove', ms: 6000 }, 9000).catch(() => null);
  return { success: true, method: 'trusted', moved: moved?.moved === true, reason: moved?.moved ? 'world-boss-entry-moving' : 'world-boss-entry-sent-unconfirmed' };
}
function worldBossEntryOrder(profile) {
  const config = profile?.automation?.worldBossConfig || {};
  const stats = config.entryStats || {};
  const ranked = [...WORLD_BOSS_ENTRY_METHODS].sort((a, b) => (stats[b]?.ok || 0) - (stats[a]?.ok || 0));
  const preferred = WORLD_BOSS_ENTRY_METHODS.includes(config.preferredEntryMethod) ? config.preferredEntryMethod : null;
  return preferred ? [preferred, ...ranked.filter((method) => method !== preferred)] : ranked;
}
// World Boss step log shown on the drawer's World Boss page: max 200 entries per account, kept on disk.
const WORLD_BOSS_STEP_LIMIT = 200;
const worldBossStepsPath = () => path.join(app.getPath('userData'), 'world-boss-steps.json');
async function loadWorldBossSteps() {
  if (appState.worldBossStepsLoaded) return;
  appState.worldBossStepsLoaded = true;
  try {
    const parsed = JSON.parse(await fs.readFile(core.worldBossStepsPath(), 'utf8'));
    for (const [accountId, rows] of Object.entries(parsed || {})) if (Array.isArray(rows)) appState.worldBossSteps.set(accountId, [...rows, ...(appState.worldBossSteps.get(accountId) || [])].slice(-WORLD_BOSS_STEP_LIMIT));
  } catch {}
}
function worldBossStep(profile, level, message, key = '') {
  if (!profile) return;
  const rows = appState.worldBossSteps.get(profile.id) || [];
  rows.push({ at: new Date().toISOString(), level: ['info', 'warning', 'error'].includes(level) ? level : 'info', message: String(message), ...(key ? { key: String(key) } : {}) });
  appState.worldBossSteps.set(profile.id, rows.slice(-WORLD_BOSS_STEP_LIMIT));
  core.worldBossLog(profile, `STEP ${level}: ${message}`);
  if (appState.worldBossStepsSaveTimer) clearTimeout(appState.worldBossStepsSaveTimer);
  appState.worldBossStepsSaveTimer = setTimeout(() => {
    appState.worldBossStepsSaveTimer = null;
    void core.loadWorldBossSteps().then(() => fs.writeFile(core.worldBossStepsPath(), JSON.stringify(Object.fromEntries(appState.worldBossSteps)))).catch(() => {});
  }, 1000);
}
function worldBossLog(profile, message) {
  try {
    core.autoDebugLog(profile, 'world-boss', String(message));
    const line = `${new Date().toISOString()} [${profile?.name || profile?.id || '-'}] ${message}\n`;
    const file = path.join(app.getPath('userData'), 'world-boss.log');
    void fs.appendFile(file, line).catch(() => {});
    // Dev runs also keep a boss-only log inside the project folder (logs/ is git-ignored via *.log).
    if (!app.isPackaged) {
      const devDir = path.join(app.getAppPath(), 'logs');
      void fs.mkdir(devDir, { recursive: true }).then(() => fs.appendFile(path.join(devDir, 'world-boss.log'), line)).catch(() => {});
    }
    if (profile && !/^phase /.test(String(message))) appState.statsRecorder?.recordActivity({ accountId: profile.id, name: core.statsName(profile), cat: 'worldboss', text: `World Boss: ${message}` });
  } catch {}
}
// Holding a World Boss lease does not mean the screen is unlocked: the game re-enters Save Mode on its own
// after 1 idle minute (battery-saver-idle), and a reload brings it back too. Check the real screen and
// unlock again when Save Mode is back on.
async function ensureWorldBossAccess(profile, ownerPrefix) {
  const held = appState.worldBossAccessLeases.get(profile.id);
  if (held) {
    if (await core.readLiveSaveMode(profile) !== true) return { success: true, acquired: false };
    if (appState.worldBossAccessLeases.get(profile.id) === held) appState.worldBossAccessLeases.delete(profile.id);
    await held.release().catch(() => {});
    core.worldBossLog(profile, 'save mode came back on while the boss lease was held, unlocking again');
  }
  const access = await core.acquireDashboardGameAccess(profile, `${ownerPrefix}:${randomUUID()}`);
  if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
  const previous = appState.worldBossAccessLeases.get(profile.id);
  appState.worldBossAccessLeases.set(profile.id, access);
  if (previous && previous !== access) await previous.release().catch(() => {});
  return { success: true, acquired: true, relocked: Boolean(held) };
}
// A new main-page document starts with the game's own Save Mode state, so leases taken on the old page
// say nothing about the new one. Drop them (the release restore fails quietly while the page loads).
function dropStaleAccessLeases(profile) {
  for (const leases of [appState.worldBossAccessLeases, appState.farmTravelAccessLeases]) {
    const lease = leases.get(profile.id);
    if (!lease) continue;
    leases.delete(profile.id);
    void Promise.resolve().then(() => lease.release()).catch(() => {});
  }
}
function ensureWorldBossController(profile) {
  if (appState.worldBossControllers.has(profile.id)) return appState.worldBossControllers.get(profile.id);
  if (!appState.worldBossLowRenderTimer) appState.worldBossLowRenderTimer = setInterval(() => { void core.syncWorldBossLowRender().catch(() => {}); }, 2000);
  {
    // A transaction left in accounts.json from a run long ago (app closed mid-boss) must not walk the
    // character or restart the farm hours later: only put back range/job if they were changed, then close it.
    const stale = profile.automation?.worldBossConfig?.transaction;
    if (stale && stale.skipWalk !== true && Date.now() - (Number(stale.startedAt) || 0) >= WORLD_BOSS_STALE_TRANSACTION_MS) {
      const closed = { ...stale, stage: 'RETURNING', skipWalk: true, previousFarmEnabled: false, returnStartedAt: 0, channelAttempts: 0, classRestoreAttempts: 0 };
      profile.automation = { ...profile.automation, worldBossConfig: { ...profile.automation.worldBossConfig, transaction: closed } };
      core.recordEvent(profile, 'warning', 'World Boss: พบรายการบอสค้างจากรอบก่อน (เกิน 30 นาที) · ปิดรายการโดยไม่เดินกลับและไม่เปิดฟาร์มเอง');
      core.worldBossLog(profile, `stale transaction from ${new Date(Number(stale.startedAt) || 0).toISOString()} closed without walking`);
      void core.saveProfiles().catch(() => {});
    }
  }
  if (profile.automation?.worldBossConfig?.transaction) appState.worldBossTransactions.add(profile.id);
  const controller = createWorldBossController({
    initialState: profile.automation?.worldBossConfig || {},
    log: (message) => core.worldBossLog(profile, message),
    // World Boss turns Auto on in the room unless the player switched it off with F during this run.
    autoWanted: () => appState.worldBossPlayerAuto.get(profile.id) !== false,
    // Unlock Save Mode (once) for steps that need the game screen: UI entry methods and everything in the room.
    ensureAccess: async (why = '') => {
      const access = await core.ensureWorldBossAccess(profile, 'world-boss-room');
      if (!access.success || !access.acquired) return access;
      core.worldBossStep(profile, 'info', access.relocked
        ? `Save Mode กลับมาเปิดเอง · ปลดใหม่แล้ว${why ? ` (${why})` : ''}`
        : `ปลด Save Mode แล้ว${why ? ` (${why})` : ''}`);
      await new Promise((resolve) => setTimeout(resolve, 600));
      return { success: true, acquired: true };
    },
    step: (level, message, key) => core.worldBossStep(profile, level, message, key),
    // Last method that got into the room goes first; then the others by success count.
    entryOrder: () => core.worldBossEntryOrder(profile),
    recordEntry: (method, ok, reason) => {
      const config = profile.automation?.worldBossConfig || {};
      const stats = { ...(config.entryStats || {}) };
      const row = { ok: 0, fail: 0, ...(stats[method] || {}) };
      if (ok) { row.ok += 1; row.lastOkAt = new Date().toISOString(); } else { row.fail += 1; row.lastFailAt = new Date().toISOString(); row.lastFailReason = String(reason || ''); }
      stats[method] = row;
      profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...(profile.automation?.worldBossConfig || {}), entryStats: stats, ...(ok ? { preferredEntryMethod: method } : {}) } };
      void core.saveProfiles().catch(() => {});
    },
    configureInRoom: async (transaction) => {
      const bossClassId = profile.automation?.worldBossConfig?.bossClassId || '';
      const view = appState.gameViews.get(profile.id);
      if (!bossClassId || !view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return;
      // Save Mode was kept on before the room, so read the job to return to now (screen is unlocked here).
      if (!transaction.previousClassId) {
        try { transaction.previousClassId = (await core.readWorldBossClass(view)).classId || ''; } catch { transaction.previousClassId = ''; }
      }
      await core.switchWorldBossClass(profile, view, bossClassId, 'ในห้องบอส');
      await core.saveProfiles().catch(() => {});
    },
    restoreInRoom: async (transaction) => {
      const view = appState.gameViews.get(profile.id);
      if (transaction.classRestored === true || !view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return;
      const configured = profile.automation?.worldBossConfig?.returnClassId || '';
      const returnClassId = configured || (profile.automation?.worldBossConfig?.bossClassId ? transaction.previousClassId || '' : '');
      if (returnClassId) {
        // Only mark the job as restored when the game confirms it; otherwise restore() tries again
        // after leaving the room (screen unlocked, character alive).
        const switched = await core.switchWorldBossClass(profile, view, returnClassId, 'ก่อนออกจากห้องบอส');
        if (!switched?.success) {
          core.worldBossLog(profile, `class restore in room unconfirmed (${switched?.reason || 'unknown'}) · retry after leaving`);
          await core.saveProfiles().catch(() => {});
          return;
        }
      }
      transaction.classRestored = true;
      await core.saveProfiles().catch(() => {});
    },
    request: async (request) => {
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      const view = appState.gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = appState.pageGenerations.get(profile.id) || 0;
      const timeout = ['worldBossExit', 'worldBossRevive', 'worldBossWalkCenter'].includes(request.action) ? 30_000 : 10_000;
      const result = request.action === 'worldBossWalkCenter' ? await core.worldBossClickScreenCenter(view, request.isCurrent, profile)
        : request.action === 'worldBossEnter' && request.method === 'trusted'
        ? await core.worldBossTrustedEnter(view, request.force === true)
        : await core.evaluateBridgeRequest(view.webContents.debugger, request, timeout);
      if ((appState.pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      return result;
    },
    prepare: async () => {
      if (appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id)) return { success: false, reason: 'world-boss-transaction-active' };
      if (appState.buffControllers.get(profile.id)?.snapshot()?.enabled || appState.buffControllers.get(profile.id)?.snapshot()?.stopping) return { success: false, reason: 'buff-active' };
      appState.worldBossPreparations.add(profile.id);
      appState.worldBossPlayerAuto.delete(profile.id);
      try {
        // User rule (2026-12-15): never pull a character out of a dungeon or away from a Party Sync leader for the boss.
        if (core.accountInDungeon(profile.id)) return { success: false, reason: 'in-dungeon' };
        if (appState.partySync?.isSynced(profile.id)) return { success: false, reason: 'party-sync-active' };
        if (appState.dashboardMaintenance?.isRunning(profile.id)) {
          appState.dashboardMaintenance.invalidate(profile.id);
          const deadline = Date.now() + 5000;
          while (appState.dashboardMaintenance.isRunning(profile.id) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
          if (appState.dashboardMaintenance.isRunning(profile.id)) return { success: false, reason: 'maintenance-active' };
        }
        // The farm may be mid-walk or chasing mobs when the boss spawns; that must not block entry.
        // When farming, the saved farm point is used as the return point instead of the live position.
        const farm = appState.autoFarmControllers.get(profile.id)?.snapshot();
        const view = appState.gameViews.get(profile.id);
        if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'bridge-unavailable' };
        // User's choice (2026-12-16): stay in Save Mode until inside the boss room when the return point is
        // already known (dashboard preset, or the saved farm point while farming). Only a live-position
        // return needs the game screen now.
        const returnPreset = profile.dashboardFarmPresetId ? appState.sharedFarmPresets.find((item) => item.id === profile.dashboardFarmPresetId) : null;
        const presetPointOk = returnPreset?.point?.mapKey && Number.isFinite(Number(returnPreset.point.x)) && Number.isFinite(Number(returnPreset.point.y));
        const farmPoint = profile.automation?.farmPoint;
        // Farm mode still waiting to resume after a login (see farmWaitsForLoginStorage) counts as on.
        const farmOn = farm?.enabled === true || appState.farmResumeAfterReload.has(profile.id);
        // "จุดของบัญชี" chosen on the Dashboard: return to the account's own point even when farm mode is off.
        const accountPointSelected = profile.dashboardFarmPresetId === ACCOUNT_FARM_POINT_ID;
        const farmPointOk = (farmOn || accountPointSelected) && farmPoint?.mapKey && Number.isFinite(Number(farmPoint.x)) && Number.isFinite(Number(farmPoint.y));
        let access = null;
        const releaseAccess = async () => { if (access) await access.release().catch(() => {}); };
        let origin;
        if (presetPointOk) origin = { success: true, point: { ...returnPreset.point, x: Number(returnPreset.point.x), y: Number(returnPreset.point.y) } };
        else if (farmPointOk) origin = { success: true, point: { ...farmPoint, x: Number(farmPoint.x), y: Number(farmPoint.y) } };
        else {
          access = await core.acquireDashboardGameAccess(profile, `world-boss:${randomUUID()}`);
          if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
          let state;
          try {
            // Save mode freezes the HUD; give it a moment to refresh after access unlocks it.
            await new Promise((resolve) => setTimeout(resolve, 600));
            origin = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' }, 5000);
            state = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
          } catch (error) { await releaseAccess(); throw error; }
          if (!origin?.success || !origin.point?.mapKey || !Number.isFinite(Number(origin.point.x)) || !Number.isFinite(Number(origin.point.y))) { await releaseAccess(); return { success: false, reason: origin?.reason || 'origin-location-unavailable' }; }
          if (!state?.success || state.state?.lifeState !== 'alive') { await releaseAccess(); return { success: false, reason: state?.state?.lifeState === 'dead' ? 'character-dead' : 'farm-origin-not-stable' }; }
        }
        const farmConfig = { ...(profile.automation?.farmConfig || {}), ...(returnPreset?.farmConfig || {}) };
        let bossState;
        try { bossState = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000); }
        catch (error) { await releaseAccess(); throw error; }
        if (!bossState?.success) { await releaseAccess(); return { success: false, reason: 'world-boss-state-unavailable' }; }
        // Range inputs can be unreadable in Save Mode: fall back to the saved farm range.
        if (!Number.isFinite(bossState.rangeRadius)) bossState = { ...bossState, rangeRadius: Number(farmConfig.rangeRadius) || 300, rangeEnabled: farmConfig.rangeEnabled === true };
        const transaction = { originPoint: origin.point, farmPoint: { ...origin.point }, previousFarmEnabled: farmOn && !appState.dashboardFarmOneShot.has(profile.id),
          returnPresetId: returnPreset?.id || '', returnPresetName: returnPreset?.name || '',
          farmConfig, rangeEnabled: returnPreset ? returnPreset.farmConfig?.rangeEnabled === true : bossState.rangeEnabled === true,
          rangeRadius: normalizeRangeRadius(returnPreset && Number.isFinite(Number(returnPreset.farmConfig?.rangeRadius)) ? Number(returnPreset.farmConfig.rangeRadius) : bossState.rangeRadius),
          startedAt: Date.now() };
        appState.worldBossTransactions.add(profile.id);
        // Any failure from here on (farm stop mid-walk, PK release, saving accounts.json) must undo the hold,
        // or Auto/F, farm start and every later boss stay blocked until the app is restarted.
        try {
          appState.dashboardMaintenance?.invalidate(profile.id);
          await appState.autoFarmControllers.get(profile.id)?.stop();
          core.ensureAutoControlController(profile).setReady(false);
          await core.releasePkAccess(profile.id);
          profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...(profile.automation?.worldBossConfig || {}), enabled: true, transaction } };
          if (access) appState.worldBossAccessLeases.set(profile.id, access);
          await core.saveProfiles();
          core.worldBossStep(profile, 'info', access ? 'ปลด Save Mode แล้ว (ต้องอ่านตำแหน่งปัจจุบันเป็นจุดกลับ)' : 'คง Save Mode ไว้ระหว่างเข้าห้อง (ปลดเมื่ออยู่ในห้องบอส)');
          core.worldBossStep(profile, 'info', `เตรียมเข้าบอสแล้ว · จุดกลับ ${returnPreset?.name ? `Preset ${returnPreset.name}` : `${origin.point.mapName || origin.point.mapKey} ${origin.point.x},${origin.point.y}`}`);
          core.worldBossLog(profile, `prepared origin=${origin.point.mapKey} ${origin.point.x},${origin.point.y} preset=${returnPreset?.name || '-'} farm=${farm?.enabled === true ? farm.phase : 'off'}`);
          const bossClassId = profile.automation?.worldBossConfig?.bossClassId || '';
          if (bossClassId) {
            // Remember the job now; the switch itself happens inside the boss room.
            try { transaction.previousClassId = (await core.readWorldBossClass(view)).classId || ''; } catch { transaction.previousClassId = ''; }
            await core.saveProfiles();
          }
          return transaction;
        } catch (error) {
          const reason = error?.message || String(error);
          appState.worldBossTransactions.delete(profile.id);
          if (access && appState.worldBossAccessLeases.get(profile.id) === access) appState.worldBossAccessLeases.delete(profile.id);
          await releaseAccess();
          if (profile.automation?.worldBossConfig?.transaction === transaction) {
            profile.automation = { ...profile.automation, worldBossConfig: { ...profile.automation.worldBossConfig, transaction: null } };
            await core.saveProfiles().catch(() => {});
          }
          if (transaction.previousFarmEnabled && appState.autoFarmControllers.get(profile.id)?.snapshot()?.enabled !== true) {
            try { await core.ensureAutoFarmController(profile).start(transaction.farmPoint, farmConfig); } catch {}
          }
          core.ensureAutoControlController(profile).setReady(true);
          core.worldBossStep(profile, 'warning', `เตรียมเข้าบอสไม่สำเร็จ · คืน Auto/ฟาร์มแล้ว (${reason})`);
          core.worldBossLog(profile, `prepare failed, rolled back: ${reason}`);
          return { success: false, reason: 'world-boss-prepare-failed' };
        }
      } finally { appState.worldBossPreparations.delete(profile.id); }
    },
    restore: async (transaction) => {
      if (transaction?.enteredRoom === true) void Promise.resolve(core.ensureFarmEffectsController(profile).setBackgrounded(false)).catch(() => {});
      if (!transaction?.originPoint) return { success: false, pending: false, reason: 'world-boss-origin-unavailable' };
      const view = appState.gameViews.get(profile.id);
      const origin = transaction.originPoint;
      // Never got into the room and nothing was changed: the character is still where it was, so there is
      // nothing to walk back to. Just hand the account back (Save Mode, Auto, farm).
      if (transaction.enteredRoom !== true && transaction.rangeChanged !== true && transaction.roomConfigured !== true) {
        const lease = appState.worldBossAccessLeases.get(profile.id);
        if (lease) { await lease.release().catch(() => {}); appState.worldBossAccessLeases.delete(profile.id); }
        appState.worldBossTransactions.delete(profile.id);
        const config = profile.automation?.worldBossConfig || {};
        profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction: null } };
        await core.saveProfiles().catch(() => {});
        if (transaction.previousFarmEnabled) core.ensureAutoFarmController(profile).start(transaction.farmPoint || profile.automation?.farmPoint || origin, transaction.farmConfig || {});
        core.ensureAutoControlController(profile).setReady(true);
        core.worldBossStep(profile, 'info', 'ไม่ได้เข้าห้องบอส · คืนการควบคุมให้ฟาร์มต่อทันที (ไม่ต้องเดินกลับ)');
        return { success: true, arrived: true };
      }
      // The return must never hold the account forever: while a transaction is open the app keeps game
      // Auto off and ignores the Auto toggle (F). After 3 minutes of trying, or right away when World Boss
      // is switched off for this account, finish anyway and let Auto Farm (if on) walk the rest of the way.
      if (!transaction.returnStartedAt) {
        transaction.returnStartedAt = Date.now();
        const config = profile.automation?.worldBossConfig || {};
        profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction } };
        await core.saveProfiles().catch(() => {});
      }
      const worldBossOff = profile.automation?.worldBossConfig?.enabled !== true;
      const overdue = worldBossOff || Date.now() - transaction.returnStartedAt >= WORLD_BOSS_RETURN_GIVE_UP_MS;
      const pendingReturn = (reason) => {
        core.autoDebugLog(profile, 'world-boss-return', reason);
        return overdue ? null : { success: false, pending: true, reason };
      };
      if (overdue) core.autoDebugLog(profile, 'world-boss-return', worldBossOff ? 'world boss is off, dropping the return hold' : 'gave up waiting, finishing the return');
      // The 3-minute clock above starts before these checks, so an unavailable page or Save Mode cannot dodge it.
      let blocked = null;
      const gameOk = Boolean(view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached());
      if (!gameOk) { blocked = pendingReturn('bridge-unavailable'); if (blocked) return blocked; }
      if (gameOk) {
        // Re-check the real screen every round: the game turns Save Mode back on by itself after 1 idle minute.
        // Bug 2026-12-22: a Save Mode unlock that never answered held this return (and so the transaction and
        // "world-boss-transaction-active" for farm commands) forever, even with World Boss switched off.
        // Once overdue, wait at most 15 s for the screen and carry on without it.
        const access = overdue
          ? await Promise.race([core.ensureWorldBossAccess(profile, 'world-boss-return').catch((error) => ({ success: false, reason: error?.message })),
            new Promise((resolve) => setTimeout(() => resolve({ success: false, reason: 'game-access-timeout' }), 15_000))])
          : await core.ensureWorldBossAccess(profile, 'world-boss-return');
        if (!access.success && !overdue) return pendingReturn(access.reason || 'game-access-failed');
      }
      // Bug 2026-12-17 09:00: job/range were only put back after reaching the farm spot, and the walk never started
      // (scene unreadable), so characters farmed in the PK map with the boss job and no range and died. Do them first.
      // User (2026-12-17): getting the old job back matters most. Restore it first, every return round, before walking.
      if (transaction.classRestored !== true && transaction.roomConfigured === true) {
        const configured = profile.automation?.worldBossConfig?.returnClassId || '';
        const returnClassId = configured || (profile.automation?.worldBossConfig?.bossClassId ? transaction.previousClassId || '' : '');
        if (!returnClassId) transaction.classRestored = true;
        else if (gameOk) {
          transaction.classRestoreAttempts = (transaction.classRestoreAttempts || 0) + 1;
          const switched = await core.switchWorldBossClass(profile, view, returnClassId, 'หลังออกจากบอส');
          if (switched?.success) transaction.classRestored = true;
          else { blocked = pendingReturn(`class-restore-unconfirmed (${transaction.classRestoreAttempts})`); if (blocked) return blocked; }
        }
        if (transaction.classRestored !== true) {
          core.worldBossStep(profile, 'error', `คืนอาชีพ ${returnClassId} ยังไม่สำเร็จ · จะเช็กและเปลี่ยนซ้ำทุก 20 วินาทีหลังกลับฟาร์ม`);
          core.recordEvent(profile, 'warning', `World Boss: คืนอาชีพ ${returnClassId} ยังไม่สำเร็จ · กำลังลองซ้ำ`);
          transaction.classRestored = true;
        }
        if (returnClassId) core.startWorldBossJobWatch(profile, returnClassId);
      }
      // Put the range back only if it was changed in the boss room (user rule: restore only what was changed).
      const range = transaction.rangeChanged !== true || !gameOk || (overdue && worldBossOff) ? { success: true } : await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossSetRange', rangeEnabled: transaction.rangeEnabled === true, rangeRadius: normalizeRangeRadius(transaction.rangeRadius) }, 7000).catch(() => null);
      if (!range?.success) { blocked = pendingReturn(range?.reason || 'farm-range-restore-unconfirmed'); if (blocked) return blocked; }
      if (range?.success) transaction.rangeChanged = false;
      // Stale transaction from an earlier run: no walking, no channel change (see ensureWorldBossController).
      const noWalk = overdue || transaction.skipWalk === true;
      if (transaction.returnPrepared !== true && !noWalk && gameOk) {
        const prepared = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossPrepareReturn' }, 5000).catch((error) => ({ success: false, reason: error.message }));
        // Outside the room (round 2026-12-24): turning Auto off kept failing (world-boss-auto-disable-unconfirmed) and held
        // the walk back for minutes. After 3 tries walk back anyway; Auto Farm takes over Auto at the farm point.
        if (!prepared?.success) {
          transaction.returnPrepareAttempts = (transaction.returnPrepareAttempts || 0) + 1;
          if (transaction.returnPrepareAttempts < 3) return pendingReturn(prepared?.reason || 'world-boss-return-not-ready');
          core.autoDebugLog(profile, 'world-boss-return', `prepare failed ${transaction.returnPrepareAttempts}x (${prepared?.reason || '-'}), walking back anyway`);
        }
        core.autoDebugLog(profile, 'world-boss-return', `prepared: ${prepared.reason || 'ok'}`);
        transaction.returnPrepared = true;
        const config = profile.automation?.worldBossConfig || {};
        profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction } };
        await core.saveProfiles();
      }
      const nearOrigin = (state) => [state.mapKey, state.uiMapKey, state.sceneMapKey, state.uiMapName].some((value) => core.sameWorldBossMap(value, origin))
        && Math.abs(Number(state.x) - Number(origin.x)) <= 2 && Math.abs(Number(state.y) - Number(origin.y)) <= 2;
      const travel = noWalk || !gameOk ? { success: true } : await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmTravelStep', anchor: { ...origin, tolerance: 1 } }, 10_000).catch((error) => ({ success: false, reason: error.message }));
      if (!travel?.success && !travel?.deferred) blocked = pendingReturn(travel?.reason || 'return-to-origin-pending');
      if (blocked) return blocked;
      const readback = noWalk || !gameOk ? null : await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000).catch(() => null);
      if (!readback?.success && !noWalk) { blocked = pendingReturn('return-location-unavailable'); if (blocked) return blocked; }
      const state = readback?.state || {};
      if (!noWalk && !nearOrigin(state)) return pendingReturn('returning-to-origin');
      if (!noWalk && gameOk && origin.channel && (state.channel !== Number(origin.channel) || state.channelType !== (origin.channelType || 'normal'))
        && (transaction.channelAttempts || 0) < 3) {
        transaction.channelAttempts = (transaction.channelAttempts || 0) + 1;
        const channel = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'buffSelectChannel', channel: Number(origin.channel), channelType: origin.channelType || 'normal' }, 10_000).catch(() => null);
        if (!channel?.success) return pendingReturn(`return-channel-pending (${transaction.channelAttempts}/3)`);
      }
      if (!noWalk && gameOk) {
        const finalReadback = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000).catch(() => null);
        if (!finalReadback?.success || finalReadback.state.lifeState !== 'alive' || !nearOrigin(finalReadback.state)) return pendingReturn('return-location-unconfirmed');
      }
      const farmConfig = transaction.farmConfig || {};
      const accessLease = appState.worldBossAccessLeases.get(profile.id);
      if (accessLease) {
        const released = await accessLease.release().catch(() => ({ success: false }));
        if (!released.success) {
          // The lease is gone either way; let the background queue put Save Mode back if it should be on.
          if (core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
          blocked = pendingReturn(released.reason || 'screen-saver-restore-pending'); if (blocked) return blocked;
        }
        appState.worldBossAccessLeases.delete(profile.id);
      }
      appState.worldBossTransactions.delete(profile.id);
      const config = profile.automation?.worldBossConfig || {};
      profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction: null } };
      await core.saveProfiles();
      if (transaction.returnPresetId && appState.sharedFarmPresets.some((item) => item.id === transaction.returnPresetId)) {
        // Keep the farm point in step with the preset the character came back to.
        try { profile.automation = applyFarmPreset(profile.automation || {}, appState.sharedFarmPresets, transaction.returnPresetId); await core.saveProfiles(); } catch {}
      }
      core.worldBossLog(profile, overdue ? `return gave up before reaching ${transaction.returnPresetName || origin.mapKey} ${origin.x},${origin.y}` : `returned to ${transaction.returnPresetName || origin.mapKey} ${origin.x},${origin.y}`);
      if (transaction.previousFarmEnabled) core.ensureAutoFarmController(profile).start(transaction.farmPoint || profile.automation?.farmPoint || origin, farmConfig);
      core.ensureAutoControlController(profile).setReady(true);
      core.syncBackgroundCanvases(); // canvas was shown for the walk back; normal hide rules again
      // The round is over: Save Mode follows the normal dashboard rules again.
      if (core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
      return { success: true, arrived: true, gaveUp: overdue === true && !worldBossOff };
    },
    report: (status) => {
      const prior = profile.automation?.worldBossConfig || {};
      const nextPersistent = { ...prior, enabled: status.enabled, transaction: status.transaction ?? prior.transaction ?? null,
        completedEventKey: status.completedEventKey ?? prior.completedEventKey ?? '', completedAt: status.completedAt ?? prior.completedAt ?? 0 };
      if (Object.hasOwn(status, 'transaction')) nextPersistent.transaction = status.transaction;
      if (Object.hasOwn(status, 'completedEventKey')) nextPersistent.completedEventKey = status.completedEventKey;
      nextPersistent.eventWasActive = status.eventWasActive ?? prior.eventWasActive ?? false;
      const persistSignature = JSON.stringify(nextPersistent);
      const roomKey = `${nextPersistent.transaction?.enteredRoom === true}|${nextPersistent.transaction?.stage || ''}`;
      if (roomKey !== appState.worldBossCanvasRoomKeys.get(profile.id)) { appState.worldBossCanvasRoomKeys.set(profile.id, roomKey); setTimeout(() => core.syncBackgroundCanvases(), 0); }
      if (persistSignature !== appState.worldBossPersistSignatures.get(profile.id)) {
        profile.automation = { ...(profile.automation || {}), worldBossConfig: nextPersistent };
        appState.worldBossPersistSignatures.set(profile.id, persistSignature);
        void core.saveProfiles().catch(() => {});
      }
      if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
      core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    },
  });
  appState.worldBossControllers.set(profile.id, controller);
  return controller;
}
function setWorldBossEnabled(profile, enabled) {
  const previous = appState.worldBossToggleQueues.get(profile.id) || Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    const oldConfig = { ...(profile.automation?.worldBossConfig || {}) };
    const nextConfig = { ...oldConfig, enabled: enabled === true };
    profile.automation = { ...(profile.automation || {}), worldBossConfig: nextConfig };
    try {
      await core.saveProfiles();
    } catch (error) {
      profile.automation = { ...(profile.automation || {}), worldBossConfig: oldConfig };
      return { success: false, reason: 'world-boss-preference-save-failed', message: error.message || 'Could not save World Boss preference' };
    }
    const controller = core.ensureWorldBossController(profile);
    try {
      if (enabled === true) controller.start();
      else {
        await controller.stop();
        // The app-side hold must never outlive the controller's own transaction (user 2026-12-22: after
        // switching World Boss on and off outside boss time, farm return said world-boss-transaction-active).
        if (!controller.snapshot().transaction && !appState.worldBossPreparations.has(profile.id) && appState.worldBossTransactions.has(profile.id)) {
          appState.worldBossTransactions.delete(profile.id);
          const lease = appState.worldBossAccessLeases.get(profile.id);
          if (lease) { appState.worldBossAccessLeases.delete(profile.id); void lease.release().catch(() => {}); }
          core.worldBossLog(profile, 'world boss off with no open transaction: dropped the leftover transaction hold');
          core.ensureAutoControlController(profile).setReady(true);
          core.syncBackgroundCanvases();
        }
      }
    } catch (error) {
      profile.automation = { ...(profile.automation || {}), worldBossConfig: oldConfig };
      if (oldConfig.enabled === true) controller.start(); else await controller.stop().catch(() => {});
      await core.saveProfiles().catch(() => {});
      return { success: false, reason: 'world-boss-controller-update-failed', message: error.message || 'Could not update World Boss' };
    }
    const worldBossConfig = { enabled: enabled === true, ...(profile.automation?.worldBossConfig || {}) };
    const worldBoss = controller.snapshot();
    if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { success: true, worldBossConfig, worldBoss };
  });
  appState.worldBossToggleQueues.set(profile.id, operation);
  return operation.finally(() => {
    if (appState.worldBossToggleQueues.get(profile.id) === operation) appState.worldBossToggleQueues.delete(profile.id);
  });
}
// Saved farm points use catalog map ids while the game reports its own key/name, so compare loosely
// (same rule as the farm controller) instead of with strict equality.
function sameWorldBossMap(value, origin) {
  const normalized = String(value || '').trim().toLocaleLowerCase();
  return Boolean(normalized) && [origin?.mapKey, origin?.mapName].some((target) => {
    const wanted = String(target || '').trim().toLocaleLowerCase();
    return Boolean(wanted) && (normalized === wanted || normalized.includes(wanted) || wanted.includes(normalized));
  });
}
handle('accounts:set-world-boss', async (event, accountId, enabled) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof enabled !== 'boolean') return { success: false, reason: 'invalid-world-boss-preference' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  if (appState.dashboardFarmCommandInFlight.has(accountId)) return { success: false, reason: 'dashboard-command-in-progress' };
  return core.setWorldBossEnabled(profile, enabled);
});
// Boss-only log for the drawer's World Boss page: last 150 lines of world-boss.log for this account.
handle('world-boss:get-log', async (event, accountId) => {
  core.assertDrawerAccountRequest(event, accountId); const profile = appState.profiles.find((item) => item.id === accountId); if (!profile) return { success: false, steps: [] };
  await core.loadWorldBossSteps();
  const config = profile.automation?.worldBossConfig || {};
  return { success: true, steps: appState.worldBossSteps.get(accountId) || [], entryStats: config.entryStats || {}, entryTests: config.entryTests || {}, entryOrder: core.worldBossEntryOrder(profile) };
});
// Test one entry method for real (boss up or not). If it gets into the room, leave straight away.
handle('world-boss:test-enter', async (event, accountId, method) => {
  core.assertDrawerAccountRequest(event, accountId); const profile = appState.profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  if (!WORLD_BOSS_ENTRY_METHODS.includes(method)) return { success: false, reason: 'unknown-method' };
  if (appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) return { success: false, reason: 'World Boss กำลังทำงานอยู่ · รอให้จบก่อน' };
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'เปิดหน้าเกมของบัญชีนี้ก่อน' };
  const label = WORLD_BOSS_ENTRY_LABELS[method];
  const access = await core.acquireDashboardGameAccess(profile, `world-boss-test:${randomUUID()}`);
  if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
  let outcome = 'fail'; let detail = '';
  try {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const before = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000).catch(() => null);
    const bossOn = before?.status?.on === true;
    if (before?.room === true) return { success: false, reason: 'อยู่ในห้องบอสอยู่แล้ว' };
    const sent = method === 'trusted' ? await core.worldBossTrustedEnter(view, true)
      : await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossEnter', method, force: true }, 10_000);
    if (!sent?.success) { detail = `ส่งไม่ได้ (${sent?.reason || 'unknown'})`; }
    else {
      // Wait for the breach scene to finish loading, then confirm.
      let inRoom = false;
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const state = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000).catch(() => null);
        if (state?.room === true && state.sceneReady === true) { inRoom = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (inRoom) {
        outcome = 'ok';
        const exited = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossExit' }, 30_000).catch(() => null);
        detail = exited?.exited ? 'เข้าห้องได้ ✓ · ออกให้แล้ว' : `เข้าห้องได้ ✓ · แต่ออกเองไม่สำเร็จ (${exited?.reason || 'unknown'}) กรุณาออกเอง`;
      } else detail = bossOn ? 'ส่งแล้วแต่ไม่ได้เข้าห้อง' : 'ส่งได้ แต่ไม่ได้เข้าห้อง (บอสยังไม่เกิด เซิร์ฟเวอร์ไม่ให้เข้าอยู่แล้ว)';
    }
    const config = profile.automation?.worldBossConfig || {};
    const tests = { ...(config.entryTests || {}), [method]: { at: new Date().toISOString(), outcome, detail, bossOn } };
    profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, entryTests: tests,
      ...(outcome === 'ok' ? { preferredEntryMethod: method } : {}) } };
    await core.saveProfiles().catch(() => {});
    core.worldBossStep(profile, outcome === 'ok' ? 'info' : sent?.success ? 'warning' : 'error', `ทดสอบวิธี "${label}": ${detail}`);
    return { success: true, outcome, detail };
  } catch (error) {
    core.worldBossStep(profile, 'error', `ทดสอบวิธี "${label}": ผิดพลาด (${error.message})`);
    return { success: false, reason: error.message };
  } finally { await access.release().catch(() => {}); }
});
// Dry run of every World Boss entry method: does not enter, so it can be tested any time (no boss needed).
handle('world-boss:check-entry', async (event, accountId) => {
  core.assertDrawerAccountRequest(event, accountId); const profile = appState.profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'เปิดหน้าเกมของบัญชีนี้ก่อน' };
  const access = await core.acquireDashboardGameAccess(profile, `world-boss-check:${randomUUID()}`);
  if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
  let result;
  try {
    await new Promise((resolve) => setTimeout(resolve, 600));
    result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossEntryCheck' }, 10_000);
  } catch (error) { result = { success: false, reason: error.message }; }
  finally { await access.release().catch(() => {}); }
  if (!result?.success) { core.worldBossStep(profile, 'error', `ทดสอบวิธีเข้าห้อง: อ่านไม่ได้ (${result?.reason || 'unknown'})`); return { success: false, reason: result?.reason }; }
  const labels = WORLD_BOSS_ENTRY_LABELS;
  const parts = Object.entries(result.methods || {}).map(([method, row]) => `${labels[method] || method} ${row.ready ? '✓' : `✗ (${row.reason || '-'})`}`);
  const ready = Object.values(result.methods || {}).some((row) => row.ready);
  core.worldBossStep(profile, ready ? 'info' : 'warning', `ทดสอบวิธีเข้าห้อง: ${parts.join(' · ')} · บอส ${result.event?.on ? 'เปิดอยู่' : 'ยังไม่เกิด'} · โควตา ${result.quota || '?'} · แมพ ${result.scene?.uiMap || '-'}`);
  return { success: true, ...result };
});
handle('world-boss:save-jobs', async (event, accountId, raw = {}) => {
  core.assertDrawerAccountRequest(event, accountId); const profile = appState.profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  const bossClassId = String(raw.bossClassId || '');
  const returnClassId = String(raw.returnClassId || '');
  if ((bossClassId && !WORLD_BOSS_CLASS_IDS.has(bossClassId)) || (returnClassId && !WORLD_BOSS_CLASS_IDS.has(returnClassId))) return { success: false, reason: 'class-id-unsupported' };
  profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...(profile.automation?.worldBossConfig || {}), bossClassId, returnClassId } };
  await core.saveProfiles();
  if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
  return { success: true, bossClassId, returnClassId };
});

define({
  startWorldBossJobWatch, readWorldBossClass, switchWorldBossClass, worldBossClickScreenCenter, worldBossReadY,
  worldBossClickScreenCenterNow, worldBossTrustedEnter, worldBossEntryOrder, worldBossStepsPath, loadWorldBossSteps,
  worldBossStep, worldBossLog, ensureWorldBossAccess, dropStaleAccessLeases, ensureWorldBossController,
  setWorldBossEnabled, sameWorldBossMap,
});
