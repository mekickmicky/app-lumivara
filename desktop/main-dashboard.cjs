// Dashboard polling and account snapshots.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const fs = require('node:fs/promises');
const { gameAutoDesired } = require('./game-auto-preferences.cjs');
const { DASHBOARD_POLL_SCRIPT, normalizeDashboardData, updateDeathRecord } = require('./dashboard-data.cjs');
const { core, appState, handle, on, define } = require('./main-core.cjs');

async function saveDashboardDeaths() {
  const save = appState.dashboardSaveQueue.catch(() => {}).then(async () => {
    const tempPath = `${appState.dashboardStorePath}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(Object.fromEntries(appState.dashboardDeaths)), 'utf8');
    await fs.rename(tempPath, appState.dashboardStorePath);
  });
  appState.dashboardSaveQueue = save;
  return save;
}
async function pollDashboardProfile(profile) {
  const view = appState.gameViews.get(profile.id);
  if (appState.dashboardPolls.has(profile.id) || appState.dashboardFarmMeterResetInFlight.has(profile.id) || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
    || !core.isAllowedGameUrl(view.webContents.getURL())) return;
  appState.dashboardPolls.add(profile.id);
  const generation = appState.pageGenerations.get(profile.id) || 0;
  try {
    const raw = await view.webContents.executeJavaScript(DASHBOARD_POLL_SCRIPT, true);
    if (!appState.profiles.includes(profile) || appState.gameViews.get(profile.id) !== view || view.webContents.isDestroyed()
      || (appState.pageGenerations.get(profile.id) || 0) !== generation) return;
    const normalized = normalizeDashboardData(raw);
    const previousData = appState.dashboardData.get(profile.id);
    const data = normalized ? {
      ...normalized,
      storage: normalized.storage ?? previousData?.storage ?? null,
      storageMax: normalized.storageMax ?? previousData?.storageMax ?? null,
    } : null;
    if (!data) {
      const error = 'อ่านข้อมูลหน้าเกมไม่ได้';
      appState.dashboardErrors.set(profile.id, error);
      core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile, { error }));
      return;
    }
    await core.processTelegramTransitions(profile, normalized);
    await core.processPkWatch(profile, normalized);
    appState.dashboardErrors.delete(profile.id);
    appState.dashboardData.set(profile.id, data);
    core.junkObserveBag(profile, normalized);
    // User 2026-12-22: at every login read storage straight away, retry every 5 s until it is read, then every 2 hours.
    // Back at the character list counts as logged out, so entering again (same page load) reads it again.
    if (normalized.characterSelectorVisible) appState.dashboardStorageRefreshGeneration.delete(profile.id);
    else if (normalized.characterName && appState.dashboardStorageRefreshGeneration.get(profile.id) !== generation) {
      appState.dashboardStorageRefreshGeneration.set(profile.id, generation);
      appState.dashboardStorageLoginAt.set(profile.id, Date.now());
      appState.dashboardStorageKeyUsed.delete(profile.id);
      appState.dashboardMaintenance?.refreshAtLogin(profile.id);
    }
    // The player opened storage before the app did: the count is known, so don't pay to open it again.
    if (normalized.storage !== null && normalized.storageMax !== null) appState.dashboardMaintenance?.markStorageRead(profile.id);
    const previous = appState.dashboardDeaths.get(profile.id);
    const next = updateDeathRecord(previous, data);
    appState.dashboardDeaths.set(profile.id, next);
    if (JSON.stringify(previous || {}) !== JSON.stringify(next)) await core.saveDashboardDeaths();
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile, { data, deaths: next }));
  } catch (error) {
    if (!appState.profiles.includes(profile) || appState.gameViews.get(profile.id) !== view || view.webContents.isDestroyed()
      || (appState.pageGenerations.get(profile.id) || 0) !== generation) return;
    const message = error instanceof Error ? error.message : String(error);
    appState.dashboardErrors.set(profile.id, message.slice(0, 180));
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile, { error: appState.dashboardErrors.get(profile.id) }));
  } finally {
    appState.dashboardPolls.delete(profile.id);
  }
}
function pollDashboard() {
  core.syncBackgroundCanvases();
  const now = Date.now();
  for (const profile of appState.profiles) {
    const background = appState.dashboardIsOpen || appState.dashboardSelectedAccountId !== profile.id;
    const data = appState.dashboardData.get(profile.id);
    if (background && core.dashboardBaseWantedSave(profile.id) && core.dashboardWantedSave(profile.id)
      && data?.screenSaver !== true && !appState.worldBossTransactions.has(profile.id) && !appState.worldBossPreparations.has(profile.id)
      && !appState.dashboardMaintenance?.isRunning(profile.id) // a storage read unlocks for a moment; a request now would cancel it
      && now - (appState.backgroundSaveSyncRequestedAt.get(profile.id) || 0) >= 10_000) {
      appState.backgroundSaveSyncRequestedAt.set(profile.id, now);
      appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
    }
    void core.pollDashboardProfile(profile);
  }
}
function dashboardAccountSnapshot(profile, extra = {}) {
  return { accountId: profile.id, data: appState.dashboardData.get(profile.id) || null,
    deaths: appState.dashboardDeaths.get(profile.id) || updateDeathRecord(null, null),
    farmPoint: profile.automation?.farmPoint || null, farmPresets: appState.sharedFarmPresets,
    dashboardFarmPresetId: profile.dashboardFarmPresetId || '',
    worldBossConfig: { enabled: false, ...(profile.automation?.worldBossConfig || {}) },
    worldBoss: appState.worldBossControllers.get(profile.id)?.snapshot() || { enabled: profile.automation?.worldBossConfig?.enabled === true, phase: 'OFF', error: '' },
    gameAuto: { desired: gameAutoDesired(profile), ...(appState.autoControlControllers.get(profile.id)?.snapshot() || { actual: null, phase: 'WAITING_FOR_GAME', error: '' }) },
    gameAccess: appState.dashboardAccessStates.get(profile.id) || { phase: 'idle', error: '' },
    autoFarm: { ...(appState.autoFarmControllers.get(profile.id)?.snapshot() || { enabled: false, phase: 'OFF', error: '' }), oneShot: appState.dashboardFarmOneShot.has(profile.id) },
    pkWatch: core.pkWatchDashboardState(profile), dailyTasks: core.ensureDailyTasks().snapshot(profile), ...extra };
}
// PK job switching as shown on the dashboard toggle. The warning explains why an
// enabled toggle cannot switch jobs yet (no jobs chosen, or both the same).
function pkWatchDashboardState(profile) {
  const state = profile.automation?.pkWatch || {};
  const enabled = state.enabled === true;
  const threatClassId = state.threatClassId || '';
  const safeClassId = state.safeClassId || '';
  const warning = !enabled ? ''
    : !threatClassId || !safeClassId ? 'ยังไม่ได้เลือกอาชีพเตือนหรืออาชีพปลอดภัย (ตั้งในหน้า PK)'
      : threatClassId === safeClassId ? 'อาชีพเตือนกับอาชีพปลอดภัยเป็นอาชีพเดียวกัน (แก้ในหน้า PK)' : '';
  return { enabled, threatClassId, safeClassId, warning };
}
on('accounts:dashboard-mode', (event, payload = {}) => {
  if (event.sender !== appState.windowRef?.webContents) return;
  const show = payload.show === true;
  const selectedId = appState.profiles.some((profile) => profile.id === payload.selectedAccountId) ? payload.selectedAccountId : null;
  const previousSelected = appState.dashboardSelectedAccountId;
  appState.dashboardIsOpen = show;
  appState.dashboardSelectedAccountId = selectedId;
  core.syncBackgroundCanvases();
  if (show) {
    for (const profile of appState.profiles) {
      appState.dashboardManagedSavers.add(profile.id);
      appState.dashboardMaintenanceDesiredSave.set(profile.id, true);
    }
    void Promise.all(appState.profiles.filter((profile) => !appState.pkRuntime.get(profile.id)?.safeReturnTxn)
      .map((profile) => core.releasePkAccess(profile.id))).then(() => {
      for (const profile of appState.profiles) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
    });
  } else {
    for (const id of appState.dashboardManagedSavers) {
      const desired = id !== selectedId;
      appState.dashboardMaintenanceDesiredSave.set(id, desired);
      if (id !== selectedId) appState.dashboardMaintenance?.request(id, 'mode-sync');
    }
    if (previousSelected && previousSelected !== selectedId) {
      appState.dashboardMaintenanceDesiredSave.set(previousSelected, true);
      if (previousSelected !== selectedId) appState.dashboardMaintenance?.request(previousSelected, 'mode-sync');
    }
    if (selectedId) {
      appState.dashboardMaintenanceDesiredSave.set(selectedId, false);
      appState.dashboardManagedSavers.add(selectedId);
      const selectedProfile = appState.profiles.find((profile) => profile.id === selectedId);
      const pkSafeReturnRunning = Boolean(appState.pkRuntime.get(selectedId)?.safeReturnTxn);
      const accessRelease = pkSafeReturnRunning ? Promise.resolve({ success: true, reason: 'pk-safe-return-continues-in-background' })
        : core.releasePkAccess(selectedId);
      core.ensureGameView(selectedProfile);
      // Only one swipe at a time: a parallel in-page mode-sync drag that gets cancelled halfway
      // leaves the slider bouncing and the debugger swipe stops short.
      void accessRelease.then(() => core.unlockSelectedAccount(selectedProfile));
    }
  }
});
handle('accounts:diagnostics', () => ({
  states: appState.profiles.map((profile) => appState.accountStates.get(profile.id)).filter(Boolean),
  readiness: appState.profiles.map((profile) => appState.accountReadiness.get(profile.id)).filter(Boolean),
  events: appState.profiles.flatMap((profile) => appState.accountEvents.get(profile.id) || []),
  infos: appState.profiles.map((profile) => appState.accountInfos.get(profile.id)).filter(Boolean),
  dashboard: appState.profiles.map((profile) => ({ accountId: profile.id, data: appState.dashboardData.get(profile.id) || null,
    deaths: appState.dashboardDeaths.get(profile.id) || updateDeathRecord(null, null), farmPoint: profile.automation?.farmPoint || null, farmPresets: appState.sharedFarmPresets,
    dashboardFarmPresetId: profile.dashboardFarmPresetId || '',
    worldBossConfig: { enabled: false, ...(profile.automation?.worldBossConfig || {}) },
    worldBoss: appState.worldBossControllers.get(profile.id)?.snapshot() || { enabled: profile.automation?.worldBossConfig?.enabled === true, phase: 'OFF', error: '' },
    gameAuto: { desired: gameAutoDesired(profile), ...(appState.autoControlControllers.get(profile.id)?.snapshot() || { actual: null, phase: 'WAITING_FOR_GAME', error: '' }) },
    gameAccess: appState.dashboardAccessStates.get(profile.id) || { phase: 'idle', error: '' },
    dailyTasks: core.ensureDailyTasks().snapshot(profile),
    error: appState.dashboardErrors.get(profile.id) || null,
    maintenance: appState.dashboardMaintenanceStates.get(profile.id) || null })),
  buffOverlays: appState.profiles.map((profile) => appState.buffOverlayByAccount.get(profile.id) || {
    accountId: profile.id, enabled: false, rotationEnabled: false, phase: 'OFF', nextActionAt: null,
    selectorVisible: false, gameReady: false, characterSlots: 0,
  }),
}));

define({
  saveDashboardDeaths, pollDashboardProfile, pollDashboard, dashboardAccountSnapshot, pkWatchDashboardState,
});
