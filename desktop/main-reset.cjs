// Reset button.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { dialog } = require('electron');
const { core, appState, handle, define } = require('./main-core.cjs');

const settleWithin = (promises, ms) => Promise.race([Promise.allSettled(promises), new Promise((resolve) => setTimeout(resolve, ms))]);
// Called once the account is in the game again: farm mode that was on before the reset goes back on.
function resumeAfterReset(profile) {
  appState.resetEntryAccounts.delete(profile.id);
  if (!appState.resetFarmAccounts.delete(profile.id)) return;
  core.ensureAutoFarmController(profile);
  appState.farmResumeAfterReload.add(profile.id);
}
handle('app:reset-restore', (event) => {
  if (event.sender !== appState.windowRef?.webContents) return null;
  const pending = appState.resetRestore;
  appState.resetRestore = null;
  return pending;
});
async function resetRuntimeState() {
  appState.resetEpoch += 1; // answers still on their way for the old pages are ignored from here on
  appState.accountEntryGeneration += 1;
  appState.activeEntryAccountId = null;
  appState.dailyTasks?.stop(); appState.dailyTasks = null;
  appState.dashboardMaintenance?.stop();
  appState.partySync = null;
  for (const watch of appState.worldBossJobWatches.values()) clearInterval(watch.timer);
  // Pages are closing, so there is no Save Mode to hand back: drop the leases instead of waiting for them.
  for (const leases of [appState.pkAccessReleases, appState.worldBossAccessLeases, appState.dashboardFarmAccessLeases, appState.farmTravelAccessLeases]) leases.clear();
  for (const controller of appState.worldBossControllers.values()) controller.dispose();
  for (const controller of appState.autoControlControllers.values()) controller.dispose();
  for (const controller of appState.buffControllers.values()) controller.stop();
  const stopping = [...appState.autoFarmControllers.values(), ...appState.farmEffectsControllers.values()]
    .map((controller) => Promise.resolve().then(() => controller.dispose()));
  const views = [...appState.gameViews.values()];
  appState.gameViews.clear();
  for (const view of views) {
    const contents = view.webContents;
    try { appState.windowRef?.contentView.removeChildView(view); } catch { /* already removed */ }
    if (!contents || contents.isDestroyed()) continue;
    stopping.push(new Promise((resolve) => contents.once('destroyed', resolve)));
    contents.close();
  }
  await core.settleWithin(stopping, 2000);
  if (appState.inputShieldView) { try { appState.windowRef?.contentView.removeChildView(appState.inputShieldView); } catch { /* not shown */ } }

  for (const profile of appState.profiles) appState.pageGenerations.set(profile.id, (appState.pageGenerations.get(profile.id) || 0) + 1);
  for (const state of [
    appState.worldBossControllers, appState.autoControlControllers, appState.buffControllers, appState.autoFarmControllers, appState.farmEffectsControllers,
    appState.pkAccessReleases, appState.worldBossAccessLeases, appState.dashboardFarmAccessLeases, appState.farmTravelAccessLeases,
    appState.pageBridgeLifecycles, appState.pageBridgeInstalls, appState.accountStates, appState.accountInfos, appState.accountReadiness, appState.accountEntryStatuses,
    appState.worldBossTransactions, appState.worldBossPreparations, appState.worldBossPersistSignatures, appState.worldBossToggleQueues, appState.worldBossPlayerAuto,
    appState.worldBossCanvasRoomKeys, appState.worldBossJobWatches, appState.worldBossLowRenderApplied, appState.drawingPauseApplied, appState.equipmentReads, appState.gearReads, appState.mailClaims,
    appState.autoControlToggleGenerations, appState.autoControlToggleInFlight, appState.selectedUnlockInFlight, appState.saveModeShortcutUnlockInFlight,
    appState.dashboardFarmPreflightInFlight, appState.dashboardFarmCommandInFlight, appState.dashboardFarmMeterResetInFlight, appState.dashboardFarmOneShot,
    appState.farmResumeAfterReload, appState.farmDeadSince, appState.farmStuckReloadAt, appState.farmTravelAutoSuppressed, appState.farmChannelClaims, appState.farmEffectsRearmAt,
    appState.farmShortcutActionsInFlight, appState.farmShortcutLastAtByAccount, appState.farmMinimapFrames, appState.partyMemberAutoOverride, appState.partyIdleSaverApplied,
    appState.pkRuntime, appState.pkFarmDeaths, appState.pkAvoidChannels, appState.pkGuardRefreshAt, appState.pkGuardRefreshCheck, appState.pkGuardRefreshOffUntil,
    appState.pkBuffItemsInFlight, appState.pkBuffItemsLastCheck, appState.pkFastScanInFlight, appState.recentFoesByAccount,
    appState.buffLogs, appState.buffPointSessionBaselines, appState.buffSurfaceByAccount, appState.buffOverlayByAccount,
    appState.settingsInFlight, appState.identityRefreshInFlight, appState.manualSlotPersistInFlight, appState.marketSearchInFlight,
    appState.dashboardAccessStates, appState.dashboardData, appState.dashboardErrors, appState.dashboardPolls, appState.dashboardMaintenanceStates,
    appState.dashboardStorageRefreshGeneration, appState.dashboardStorageLoginAt, appState.dashboardStorageKeyUsed, appState.dashboardMaintenanceDesiredSave, appState.dashboardManagedSavers, appState.backgroundSaveSyncRequestedAt,
    appState.passiveInFlight, appState.passivePushed, appState.passiveEpochs,
    appState.dungeonPresence, appState.labLoopBusy, appState.labLoopChecks, appState.lanternStatus, appState.autoGameSettingsTries, appState.probeLastAt, appState.probeLastGeneration,
  ]) state.clear();
  appState.dashboardGameAccess = null;
  appState.saveModeSwipeChain = Promise.resolve();
  appState.worldBossLowRenderBusy = false;
  appState.memoryTrimInFlight = null;
  appState.equipmentReadChain = Promise.resolve();
  appState.dungeonSetupInFlight = false;
  appState.packetCaptureAccountId = null;
  appState.visibleAccountId = null;
  appState.gameViewport = null;
  appState.farmMinimapPreviewAccountId = null;
  appState.dashboardIsOpen = true;
  appState.dashboardSelectedAccountId = null;
  appState.drawerExpanded = false;
  appState.rendererOverlayOpen = false;
  appState.pkListOverlayOpen = false;
  appState.partySyncViewOpen = false;
  appState.selectionVersion += 1;
  // New profile objects: work left over from the old pages keeps the old ones and cannot change the settings any more.
  appState.profiles = structuredClone(appState.profiles);
  for (const profile of appState.profiles) {
    appState.dashboardManagedSavers.add(profile.id);
    appState.dashboardMaintenanceDesiredSave.set(profile.id, true);
    core.reportProfileState(profile, 'offline', 'รีเซ็ตแอปแล้ว · ออฟไลน์');
  }
  core.createDashboardMaintenance();
  core.ensureDailyTasks().start();
}
handle('app:reset', async (event) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'ไม่ได้รับอนุญาต' };
  if (appState.resetInProgress || appState.updateInProgress) return { success: false, message: appState.updateInProgress ? 'กำลังอัปเดตโปรแกรมอยู่' : 'กำลังรีเซ็ตอยู่' };
  appState.resetInProgress = true;
  try {
    // The button sits next to Dashboard, so a slip must not close every game. Enter and Esc both cancel.
    const choice = await dialog.showMessageBox(appState.windowRef, {
      type: 'warning',
      buttons: ['ยกเลิก', 'รีเซ็ต'],
      defaultId: 0,
      cancelId: 0,
      title: 'รีเซ็ตแอป',
      message: 'รีเซ็ตแอปหรือไม่?',
      detail: 'หน้าเกมทุกบัญชีที่เปิดอยู่จะถูกปิด แล้วกลับเข้าเกมเองทีละตัว\nโหมดกลับจุดฟาร์มจะทำงานต่อ ส่วน Party Sync ต้องกดเริ่มเอง\nบัญชี ล็อกอิน และการตั้งค่าไม่ถูกลบ',
    });
    if (choice.response !== 1) return { success: false, cancelled: true };
    const open = appState.profiles.filter((profile) => {
      if (profile.gameOff) return false;
      const view = appState.gameViews.get(profile.id);
      return (view && !view.webContents.isDestroyed()) || appState.resetEntryAccounts.has(profile.id);
    }).map((profile) => profile.id);
    // The account on screen goes last, so the user ends up back on it.
    const current = appState.dashboardIsOpen ? null : appState.visibleAccountId || appState.dashboardSelectedAccountId;
    const accountIds = [...open.filter((id) => id !== current), ...open.filter((id) => id === current)];
    const farmIds = accountIds.filter((id) => appState.farmResumeAfterReload.has(id) || appState.resetFarmAccounts.has(id)
      || (appState.autoFarmControllers.get(id)?.snapshot()?.enabled && !appState.dashboardFarmOneShot.has(id)));
    // Accounts switched off keep "farm mode was on" for when they are switched on again.
    farmIds.push(...appState.profiles.filter((profile) => profile.gameOff && appState.resetFarmAccounts.has(profile.id)).map((profile) => profile.id));
    const dashboard = appState.dashboardIsOpen;
    await core.settleWithin([core.flushAccountSessions()], 3000); // logins on disk before the pages close
    await core.resetRuntimeState();
    appState.resetEntryAccounts.clear(); appState.resetFarmAccounts.clear();
    for (const id of accountIds) appState.resetEntryAccounts.add(id);
    for (const id of farmIds) appState.resetFarmAccounts.add(id);
    appState.resetRestore = { accountIds, dashboard };
    // The app's own pages start clean too; the main page then asks for resetRestore and reopens the accounts.
    if (appState.drawerView && !appState.drawerView.webContents.isDestroyed()) { core.updateDrawerBounds(); appState.drawerView.webContents.reload(); }
    setImmediate(() => { if (appState.windowRef && !appState.windowRef.isDestroyed()) appState.windowRef.webContents.reload(); });
    return { success: true };
  } catch (error) {
    console.warn('[App Lumivara] Reset failed:', error);
    return { success: false, message: `รีเซ็ตแอปไม่สำเร็จ: ${error.message}` };
  } finally { appState.resetInProgress = false; }
});

define({
  settleWithin, resumeAfterReset, resetRuntimeState,
});
