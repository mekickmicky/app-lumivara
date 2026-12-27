// Quest / Daily / Arena.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { randomUUID } = require('node:crypto');
const { DAILY_TASK_KINDS, createDailyTasksController, dailyTaskScript } = require('./daily-tasks.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

// Quest / Daily / Arena (daily-tasks.cjs): one account at a time, each with its own Save Mode unlock.
const DAILY_TASK_TIMEOUT_MS = 200_000;
function dailyTaskEligibility(profile) {
  const id = profile.id;
  if (profile.gameOff) return { eligible: false, reason: 'ปิดเกมของบัญชีนี้อยู่' };
  const view = core.partySyncView(id);
  if (!view || view.webContents.isCrashed()) return { eligible: false, reason: 'รอเปิดหน้าเกมของบัญชีนี้' };
  if (view.webContents.isLoadingMainFrame() || !appState.pageBridgeLifecycles.has(id) || !view.webContents.debugger.isAttached()) return { eligible: false, reason: 'รอเกมโหลด' };
  if (appState.worldBossTransactions.has(id) || appState.worldBossPreparations.has(id)) return { eligible: false, reason: 'รอ World Boss จบ' };
  if (core.accountInDungeon(id)) return { eligible: false, reason: 'รอออกจากดันเจี้ยน' };
  if (appState.partySync?.isSynced(id)) return { eligible: false, reason: 'รอปิดปาร์ตี้ sync' };
  if (appState.equipmentReads.has(id) || appState.gearReads.has(id)) return { eligible: false, reason: 'รออ่านของสวมใส่' };
  if (appState.mailClaims.has(id)) return { eligible: false, reason: 'รอรับของจากจดหมาย' };
  if (appState.pkAccessReleases.has(id)) return { eligible: false, reason: 'รอหลบ PK เสร็จ' };
  if (appState.dashboardFarmPreflightInFlight.has(id) || appState.dashboardFarmCommandInFlight.has(id)) return { eligible: false, reason: 'รอคำสั่งกลับจุดฟาร์ม' };
  const buff = appState.buffControllers.get(id)?.snapshot();
  if (buff?.enabled === true && buff.config?.characterRotationEnabled === true) return { eligible: false, reason: 'รอปิดบัพสลับตัวละคร' };
  return { eligible: true };
}
async function openDailyTaskSession(profile) {
  let access = null;
  const ensureUnlocked = async () => {
    // The game goes back into Save Mode by itself after an idle minute, also while the lease is held.
    if (access && await core.readLiveSaveMode(profile) === false) return;
    const held = access; access = null;
    if (held) await held.release().catch(() => {});
    const next = await core.acquireDashboardGameAccess(profile, `daily-tasks:${randomUUID()}`);
    if (!next.success) throw new Error(`ปลด Save Mode ไม่ได้ (${next.reason || 'unknown'})`);
    access = next;
  };
  const run = async (kind) => {
    const view = core.partySyncView(profile.id);
    if (!view) throw new Error('หน้าเกมถูกปิด');
    const token = ++appState.dailyTaskToken;
    let timeout = null;
    try {
      return await Promise.race([
        view.webContents.executeJavaScript(dailyTaskScript(kind, token), true),
        new Promise((_resolve, reject) => { timeout = setTimeout(() => {
          if (!view.webContents.isDestroyed()) void view.webContents.executeJavaScript('window.__lumivaraDailyTaskToken = null;').catch(() => {});
          reject(new Error('หน้าเกมไม่ตอบสนอง'));
        }, DAILY_TASK_TIMEOUT_MS); }),
      ]);
    } finally { clearTimeout(timeout); }
  };
  const close = async () => {
    const held = access; access = null;
    if (!held) return;
    const released = await held.release();
    if (!released?.success && core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
  };
  return { ensureUnlocked, run, close };
}
function ensureDailyTasks() {
  if (appState.dailyTasks) return appState.dailyTasks;
  appState.dailyTasks = createDailyTasksController({
    getAccounts: () => appState.profiles,
    getTasks: (profile) => profile.automation?.dailyTasks || {},
    saveTask: async (profile, kind, patch) => {
      const tasks = profile.automation?.dailyTasks || {};
      profile.automation = { ...(profile.automation || {}), dailyTasks: { ...tasks, [kind]: { ...(tasks[kind] || {}), ...patch } } };
      await core.saveProfiles();
    },
    isEligible: async (profile) => core.dailyTaskEligibility(profile),
    openSession: core.openDailyTaskSession,
    onChange: (profile) => { if (appState.profiles.includes(profile)) core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile)); },
    log: core.recordEvent,
  });
  return appState.dailyTasks;
}
handle('accounts:set-daily-task', async (event, accountId, kind, enabled) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof enabled !== 'boolean' || !DAILY_TASK_KINDS.includes(kind)) return { success: false, reason: 'invalid-daily-task' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  try { await core.ensureDailyTasks().setEnabled(profile, kind, enabled); }
  catch (error) { return { success: false, reason: error?.message || 'daily-task-save-failed' }; }
  return { success: true, dailyTasks: core.ensureDailyTasks().snapshot(profile) };
});

define({
  dailyTaskEligibility, openDailyTaskSession, ensureDailyTasks,
});
