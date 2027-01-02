// Save Mode: unlock, restore, background upkeep, storage reads.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { WebContentsView } = require('electron');
const { randomUUID } = require('node:crypto');
const { batterySaverIdleScript } = require('./low-resource-settings.cjs');
const { createDashboardGameAccess } = require('./dashboard-game-access.cjs');
const { createDashboardMaintenanceController, dashboardMaintenanceScript } = require('./dashboard-maintenance-controller.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

// Save Mode as the game shows it right now: true/false, or null when the page cannot be read.
async function readLiveSaveMode(profile) {
  const view = appState.gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
    || !appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return null;
  try {
    const read = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'dashboardAccessState' }, 5000);
    const saver = read?.success ? read.state?.screenSaver : null;
    return saver === true || saver === false ? saver : null;
  } catch { return null; }
}
function showInputShield(view) {
  if (!appState.windowRef || appState.windowRef.isDestroyed?.() || !view || !view.getVisible()) return () => {};
  try {
    if (!appState.inputShieldView || appState.inputShieldView.webContents.isDestroyed()) {
      appState.inputShieldView = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      appState.inputShieldView.setBackgroundColor('#00000000');
      void appState.inputShieldView.webContents.loadURL('data:text/html,<html><body style="margin:0;background:transparent;cursor:default"></body></html>').catch(() => {});
    }
    appState.inputShieldView.setBounds(view.getBounds());
    appState.windowRef.contentView.addChildView(appState.inputShieldView); // (re)adding puts it on top
    appState.inputShieldView.setVisible(true);
  } catch { return () => {}; }
  return () => {
    try {
      if (!appState.inputShieldView || appState.inputShieldView.webContents.isDestroyed()) return;
      appState.inputShieldView.setVisible(false);
      appState.windowRef?.contentView.removeChildView(appState.inputShieldView);
    } catch { /* window closing */ }
  };
}
function unlockScreenSaverWithDebugger(profile, stillCurrent = () => true, options = {}) {
  if (options.fast) return core.unlockScreenSaverWithDebuggerNow(profile, stillCurrent, options);
  const run = appState.saveModeSwipeChain.then(() => core.unlockScreenSaverWithDebuggerNow(profile, stillCurrent, options));
  // A swipe that never settles must not hold every later swipe: the queue moves on after 8 s.
  appState.saveModeSwipeChain = Promise.race([run, new Promise((resolve) => setTimeout(resolve, 8000))]).catch(() => {});
  return run;
}
async function unlockScreenSaverWithDebuggerNow(profile, stillCurrent = () => true, options = {}) {
  // fast: used by the ESC shortcut so the slider unlocks without a visible wait.
  const holdMs = options.fast ? 16 : 100;
  const steps = options.fast ? 4 : 10;
  const stepMs = options.fast ? 16 : 60;
  const view = appState.gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())
    || !appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-not-ready' };
  const webContents = view.webContents;
  const generation = appState.pageGenerations.get(profile.id) || 0;
  const isCurrent = () => appState.gameViews.get(profile.id) === view && !webContents.isDestroyed()
    && (appState.pageGenerations.get(profile.id) || 0) === generation && stillCurrent();
  if (!options.fast && appState.visibleAccountId === profile.id) {
    // Right after a tab switch the view is still being shown/resized; a drag measured before
    // the resize lands short of the slider end. Wait (max ~1s) for two equal bounds reads.
    let previous = '';
    for (let i = 0; i < 10; i += 1) {
      const bounds = JSON.stringify(view.getBounds());
      if (bounds === previous && view.getVisible()) break;
      previous = bounds;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
  }
  let geometry;
  try {
    geometry = await core.evaluateBridgeRequest(webContents.debugger, { requestId: randomUUID(), action: 'farmScreenSaverUnlockGeometry' }, 5000);
  } catch (error) { return { success: false, reason: error.message || 'save-mode-slider-unavailable' }; }
  if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
  if (!geometry?.success) return { success: false, reason: geometry?.reason || 'save-mode-slider-unavailable' };
  if (geometry.active === false) return { success: true, reason: 'save-mode-already-unlocked' };
  const { startX, endX, y } = geometry;
  const { width, height } = geometry.viewport || {};
  if (![startX, endX, y, width, height].every(Number.isFinite)
    || width <= 0 || height <= 0 || startX < 0 || endX <= startX || endX >= width || y < 0 || y >= height) {
    return { success: false, reason: 'save-mode-slider-geometry-unavailable' };
  }
  let pressed = false;
  let lastX = startX;
  appState.automationMouseDispatches.add(webContents);
  const hideInputShield = core.showInputShield(view);
  try {
    await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y, button: 'none', buttons: 0 });
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
    await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y, button: 'left', buttons: 1, clickCount: 1 });
    pressed = true;
    await new Promise((resolve) => setTimeout(resolve, holdMs));
    for (let step = 1; step <= steps; step += 1) {
      if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
      lastX = startX + (endX - startX) * step / steps;
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lastX, y, button: 'left', buttons: 1 });
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
    // Push the knob onto the very end of the track and hold there so the slider registers
    // a full swipe before the button is released.
    const trackEnd = Number(geometry.track?.right);
    const finalX = Number.isFinite(trackEnd) ? Math.min(width - 1, Math.max(endX, trackEnd - 1)) : endX;
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
    if (finalX > lastX) {
      lastX = finalX;
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lastX, y, button: 'left', buttons: 1 });
    }
    await new Promise((resolve) => setTimeout(resolve, options.fast ? 32 : 150));
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
    return { success: true, reason: 'save-mode-drag-dispatched' };
  } catch (error) {
    return { success: false, reason: error.message || 'save-mode-drag-failed' };
  } finally {
    if (pressed && !webContents.isDestroyed()) {
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lastX, y, button: 'left', buttons: 0, clickCount: 1 }).catch(() => {});
    }
    hideInputShield();
    appState.automationMouseDispatches.delete(webContents);
  }
}
function dashboardAutomationBusy(accountId, reason = '') {
  const farm = appState.autoFarmControllers.get(accountId)?.snapshot();
  const buff = appState.buffControllers.get(accountId)?.snapshot();
  const stableFarm = ['AT_FARM', 'AT_FARM_CHANNEL_MISMATCH'].includes(farm?.phase);
  // mode-sync and the quick storage open/close may run while Auto Farm is settled at the farm point.
  const farmActive = farm?.enabled === true && !((reason === 'mode-sync' || reason === 'storage-refresh') && stableFarm);
  return appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId) || appState.dashboardGameAccess?.isActive(accountId) === true || appState.dashboardFarmPreflightInFlight.has(accountId)
    || appState.dashboardFarmCommandInFlight.has(accountId) || Boolean(farmActive || farm?.stopping || buff?.enabled || buff?.stopping);
}
function dashboardWantedSave(accountId) {
  if (appState.dashboardGameAccess?.isActive(accountId)) return false;
  if (core.accountInDungeon(accountId)) return false;
  if (appState.partySync?.isSynced(accountId)) return false;
  if (appState.partySyncViewOpen && appState.partySyncConfig.members.includes(accountId)) return false;
  return core.dashboardBaseWantedSave(accountId);
}
// Per-account option: when false, leaving this account's tab (or opening the
// dashboard) does not put it into Save Mode.
function saveModeOnTabSwitch(accountId) {
  return appState.profiles.find((profile) => profile.id === accountId)?.automation?.saveModeOnTabSwitch !== false;
}
// Dungeon maps: no account ever goes into Save Mode there (background tabs hide their canvas instead).
const DUNGEON_MAP_PATTERN = /forgotten\s*depths|the\s*last\s*lantern/i;
function accountInDungeon(accountId) {
  return core.labLoopBusy(accountId) || DUNGEON_MAP_PATTERN.test(String(appState.dashboardData.get(accountId)?.location?.mapName || ''));
}
function watchDungeonPresence(profile) {
  const inside = core.accountInDungeon(profile.id);
  const previous = appState.dungeonPresence.get(profile.id);
  if (previous === inside) return;
  appState.dungeonPresence.set(profile.id, inside);
  if (inside && appState.autoFarmControllers.get(profile.id)?.snapshot()?.enabled) {
    appState.dashboardFarmOneShot.delete(profile.id);
    void appState.autoFarmControllers.get(profile.id).stop();
    core.recordEvent(profile, 'warning', 'อยู่ในดันเจี้ยน: ปิดโหมดกลับจุดฟาม (ไม่ให้เดินออกจากดันเจี้ยน)');
  }
  if (previous === undefined && !inside) return;
  core.recordEvent(profile, 'info', inside ? 'อยู่ในดันเจี้ยน: ไม่เข้า Save Mode (ซ่อน canvas แทน)' : 'ออกจากดันเจี้ยน: กลับมาใช้ Save Mode ตามปกติ');
  const view = appState.gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed()) return;
  appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
  // The game's own idle Save Mode (1 minute) is turned off inside the dungeon too.
  const keepOff = inside || (appState.partySyncViewOpen && appState.partySyncConfig.members.includes(profile.id));
  void view.webContents.executeJavaScript(batterySaverIdleScript(keepOff ? 'never' : '1'), true).catch(() => {});
}
function dashboardBaseWantedSave(accountId) {
  if (core.accountInDungeon(accountId)) return false;
  // User 2026-12-22: an account in a World Boss round is never put (back) into Save Mode; its canvas is hidden
  // instead. Before this, a failed or renewed unlock in the room restored Save Mode because the dashboard was open.
  if (appState.worldBossTransactions.has(accountId)) return false;
  if (appState.partySync?.isSynced(accountId)) return false;
  // While the "ปาร์ตี้ sync" tab is shown, list accounts never go into Save Mode: their canvas is
  // hidden instead (background canvas suppression), so mirrored clicks are never blocked.
  if (appState.partySyncViewOpen && appState.partySyncConfig.members.includes(accountId)) return false;
  const wanted = appState.dashboardMaintenanceDesiredSave.has(accountId) ? appState.dashboardMaintenanceDesiredSave.get(accountId) : appState.dashboardIsOpen;
  return wanted === true && core.saveModeOnTabSwitch(accountId);
}
function publishDashboardMaintenance(status) {
  appState.dashboardMaintenanceStates.set(status.accountId, status);
  core.send('accounts:dashboard-maintenance', status);
  if (status.loginCheck || status.reason === 'storage-count-unavailable' || (status.status === 'complete' && status.task === 'storage-refresh')) {
    core.autoDebugLog(appState.profiles.find((item) => item.id === status.accountId), 'storage', `${status.status} ${status.reason || ''} ${status.storage ?? ''}`.trim());
  }
}
// First storage read after a login: unlock with the app's normal swipe, then open storage with the game's own V key.
// User 2026-12-22: V costs 500 silver and may be pressed once per login, so it is never pressed again after that; later tries use
// the menu button in the page script. `opened` = storage is open because of this press, and the page script must close it.
async function openStorageAtLogin(profile, view, generation, signal) {
  const samePage = () => appState.gameViews.get(profile.id) === view && !view.webContents.isDestroyed() && (appState.pageGenerations.get(profile.id) || 0) === generation;
  const current = () => samePage() && !signal.aborted;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const readAccess = async () => {
    if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return null;
    const access = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'dashboardAccessState' }, 5000).catch(() => null);
    return access?.success ? access : null;
  };
  let access = await readAccess();
  if (!current()) return { success: false, reason: 'cancelled' };
  if (!access) return { success: false, reason: 'game-page-not-ready' };
  if (access.state?.screenSaver === true) {
    if (!appState.dashboardIsOpen && appState.visibleAccountId === profile.id) return { success: false, reason: 'account-in-use' }; // the tab unlocks itself
    const swiped = await core.unlockScreenSaverWithDebugger(profile, current);
    if (!swiped?.success) return { success: false, reason: swiped?.reason || 'save-mode-unlock-failed' };
    const deadline = Date.now() + 5000;
    do { await pause(200); access = await readAccess(); } while (current() && access?.state?.screenSaver !== false && Date.now() < deadline);
    if (!current()) return { success: false, reason: 'cancelled' };
    if (access?.state?.screenSaver !== false) return { success: false, reason: 'save-mode-unlock-unconfirmed' };
  }
  if (access.gameReady !== true) return { success: false, reason: 'game-not-ready' };
  // A Party Sync leader's keys are copied to every member, and a shortcut set to V would run instead of opening storage.
  if (appState.dashboardStorageKeyUsed.has(profile.id) || appState.partySync?.isSynced(profile.id) || Object.values(appState.farmShortcutBindings).includes('V')) return { success: true, opened: false };
  const readPage = () => view.webContents.executeJavaScript(`(() => {
    const box = document.getElementById('storage-window') || document.querySelector('[data-window="storage-window"]');
    const style = box ? getComputedStyle(box) : null;
    const active = document.activeElement;
    return { open: Boolean(box && !box.hidden && box.getAttribute('aria-hidden') !== 'true' && style.display !== 'none' && style.visibility !== 'hidden'),
      typing: Boolean(active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) };
  })()`, true).catch(() => null);
  const page = await readPage();
  if (!current()) return { success: false, reason: 'cancelled' };
  if (!page) return { success: false, reason: 'game-page-not-ready' };
  if (page.open) return { success: true, opened: false };
  if (page.typing) return { success: false, reason: 'player-typing' };
  appState.dashboardStorageKeyUsed.add(profile.id);
  const key = { key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86 };
  try {
    await view.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text: 'v', unmodifiedText: 'v', ...key });
    await pause(60);
  } finally {
    if (samePage()) await view.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...key }).catch(() => {});
  }
  // The silver is spent now, so a cancel no longer stops the read: it only takes a moment and must close the window again.
  const deadline = Date.now() + 5000;
  let opened = false;
  while (samePage() && !opened && Date.now() < deadline) { await pause(100); opened = (await readPage())?.open === true; }
  core.autoDebugLog(profile, 'storage-key', `V pressed ${new Date().toISOString()} opened=${opened}`);
  return { success: true, opened };
}
function createDashboardMaintenance() {
  appState.dashboardMaintenance?.stop();
  appState.dashboardMaintenance = createDashboardMaintenanceController({
    getAccounts: () => appState.profiles.filter((profile) => !profile.gameOff),
    isEligible: async (profile, reason, { login = false } = {}) => {
      const view = appState.gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || view.webContents.isCrashed()) return { eligible: false, reason: 'page-unavailable' };
      if (!core.isAllowedGameUrl(view.webContents.getURL()) || view.webContents.isLoadingMainFrame()) return { eligible: false, reason: 'page-not-ready' };
      const backgroundModeSync = reason === 'mode-sync' && core.dashboardBaseWantedSave(profile.id) === true
        && (appState.dashboardIsOpen || appState.dashboardSelectedAccountId !== profile.id)
        && !appState.dashboardGameAccess?.isActive(profile.id) && !appState.worldBossTransactions.has(profile.id)
        && !appState.worldBossPreparations.has(profile.id) && !appState.dashboardFarmPreflightInFlight.has(profile.id)
        && !appState.dashboardFarmCommandInFlight.has(profile.id);
      if (core.dashboardAutomationBusy(profile.id, reason) && !backgroundModeSync) return { eligible: false, reason: 'automation-active' };
      const selectedUnlock = reason === 'mode-sync' && appState.dashboardSelectedAccountId === profile.id && !core.dashboardWantedSave(profile.id);
      const visible = !appState.dashboardIsOpen && appState.visibleAccountId === profile.id;
      if (login && reason === 'storage-refresh') {
        if (appState.dashboardStorageRefreshGeneration.get(profile.id) !== (appState.pageGenerations.get(profile.id) || 0)) return { eligible: false, reason: 'not-in-game' };
        if (appState.settingsInFlight.has(profile.id)) return { eligible: false, reason: 'game-settings-active' };
        // The login read also runs on the account being shown (it was just logged in there), but never swipes its Save Mode:
        // the tab's own unlock does that, and two swipes at once leave the slider stuck.
        if (visible && (appState.selectedUnlockInFlight.has(profile.id) || appState.dashboardData.get(profile.id)?.screenSaver === true)) return { eligible: false, reason: 'account-in-use' };
        return { eligible: true };
      }
      // Opening storage would stop the fight; it is read after the round.
      if (reason === 'storage-refresh' && core.labLoopBusy(profile.id)) return { eligible: false, reason: 'automation-active' };
      if (visible && !selectedUnlock) return { eligible: false, reason: 'account-in-use' };
      return { eligible: true };
    },
    runAccount: async (profile, { signal, reason, login = false }) => {
      if (appState.dashboardFarmCommandInFlight.has(profile.id)) return { success: false, reason: 'automation-active' };
      const view = appState.gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed()) return { success: false, reason: 'page-unavailable' };
      const generation = appState.pageGenerations.get(profile.id) || 0;
      const token = ++appState.dashboardOperationToken;
      let openedByKey = false;
      let canceledTask = false;
      const cancelPageOperation = () => {
        if (canceledTask || view.webContents.isDestroyed()) return;
        canceledTask = true;
        const desired = core.dashboardWantedSave(profile.id);
        void view.webContents.executeJavaScript(`(() => { window.__lumivaraMaintenanceDesiredSave = ${JSON.stringify(desired)}; window.__lumivaraMaintenanceToken = ${token + 1}; })()`, true).catch(() => {});
      };
      signal.addEventListener('abort', cancelPageOperation, { once: true });
      if (signal.aborted) cancelPageOperation();
      try {
        if (signal.aborted) return { success: false, reason: 'cancelled' };
        if (login && reason === 'storage-refresh') {
          const prepared = await core.openStorageAtLogin(profile, view, generation, signal);
          if (!prepared.success) return prepared;
          openedByKey = prepared.opened;
          if (signal.aborted && !openedByKey) return { success: false, reason: 'cancelled' };
        }
        const raw = await view.webContents.executeJavaScript(dashboardMaintenanceScript(reason, core.dashboardWantedSave(profile.id), token, openedByKey), true);
        if ((signal.aborted && !openedByKey) || view.webContents.isDestroyed() || appState.gameViews.get(profile.id) !== view
          || (appState.pageGenerations.get(profile.id) || 0) !== generation) return { success: false, reason: 'cancelled' };
        if (raw?.success && reason === 'storage-refresh') {
          const characterName = typeof raw.characterName === 'string' ? raw.characterName.trim().slice(0, 48) : '';
          const full = Number(raw.storageMax) > 0 && Number(raw.storage) >= Number(raw.storageMax);
          if (appState.telegramSettings.inventoryFull && characterName) {
            const transitionKey = `${profile.id}:${characterName}`;
            const state = appState.telegramTransitions.get(transitionKey) || { dead: false, storageFull: false };
            if (full && !state.storageFull) void core.sendTelegramMessage(`🎒 คลังเต็ม\nตัวละคร: ${characterName}\n${raw.storage} / ${raw.storageMax}`);
            state.storageFull = full;
            appState.telegramTransitions.set(transitionKey, state);
          }
          if (signal.aborted) appState.dashboardMaintenance?.markStorageRead(profile.id); // cancelled after V was paid for, but the count was read
          const previous = appState.dashboardData.get(profile.id) || {};
          const data = { ...previous, storage: raw.storage, storageMax: raw.storageMax, sampledAt: new Date().toISOString() };
          appState.dashboardData.set(profile.id, data);
          core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile, { data, maintenance: appState.dashboardMaintenanceStates.get(profile.id) || null }));
        }
        return raw;
      } catch (error) {
        if (signal.aborted) return { success: false, reason: 'cancelled' };
        return { success: false, reason: error.message || 'page-operation-failed' };
      } finally {
        signal.removeEventListener('abort', cancelPageOperation);
      }
    },
    onStatus: core.publishDashboardMaintenance,
  });
  appState.dashboardMaintenance.start();
}
function ensureDashboardGameAccess() {
  if (appState.dashboardGameAccess) return appState.dashboardGameAccess;
  // After a reset, steps of the old instance must not touch the reopened pages.
  const epoch = appState.resetEpoch;
  const stale = () => epoch !== appState.resetEpoch;
  appState.dashboardGameAccess = createDashboardGameAccess({
    // Swipes wait their turn in saveModeSwipeChain (one account at a time). The unlock limit must cover that
    // wait: with 6 accounts entering the boss room together, 15 s ran out in the queue and the failure path
    // restored Save Mode on accounts that were about to be unlocked.
    stepTimeoutMs: { maintenance: 20_000, readState: 10_000, unlock: 90_000, restore: 20_000 },
    isWantedSave: core.dashboardBaseWantedSave,
    waitForMaintenance: async (accountId) => {
      if (appState.dashboardMaintenance?.isRunning(accountId)) appState.dashboardMaintenance.invalidate(accountId);
      const deadline = Date.now() + 12_000;
      while (appState.dashboardMaintenance?.isRunning(accountId) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      return appState.dashboardMaintenance?.isRunning(accountId)
        ? { success: false, reason: 'dashboard-maintenance-cleanup-timeout' }
        : { success: true };
    },
    readState: async (accountId) => {
      if (stale()) return { success: false, reason: 'app-reset' };
      const profile = appState.profiles.find((item) => item.id === accountId);
      const view = appState.gameViews.get(accountId);
      if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
        || !core.isAllowedGameUrl(view.webContents.getURL()) || !appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) {
        return { success: false, reason: 'game-page-not-ready' };
      }
      try {
        const access = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'dashboardAccessState' }, 5000);
        if (!access.success) return { success: false, reason: access.reason || 'game-state-unavailable' };
        return { success: true, gameReady: access.gameReady === true, state: access.state };
      } catch (error) { return { success: false, reason: error.message || 'game-state-unavailable' }; }
    },
    unlock: async (accountId) => {
      if (stale()) return { success: false, reason: 'app-reset' };
      const view = appState.gameViews.get(accountId);
      if (!view || view.webContents.isDestroyed()) return { success: false, reason: 'game-page-unavailable' };
      return core.unlockScreenSaverWithDebugger(appState.profiles.find((item) => item.id === accountId) || { id: accountId });
    },
    restore: async (accountId, desiredSave) => {
      if (stale()) return { success: false, reason: 'app-reset' };
      const view = appState.gameViews.get(accountId);
      if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !core.isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'game-page-unavailable' };
      const token = ++appState.dashboardOperationToken;
      try {
        const raw = await view.webContents.executeJavaScript(dashboardMaintenanceScript('mode-sync', desiredSave, token), true);
        return raw?.success === true && raw.saveMode === desiredSave ? { success: true } : { success: false, reason: raw?.reason || 'save-mode-restore-not-confirmed' };
      } catch (error) { return { success: false, reason: error.message || 'save-mode-restore-not-confirmed' }; }
    },
    onStatus: (status) => {
      if (stale()) return;
      appState.dashboardAccessStates.set(status.accountId, status);
      const profile = appState.profiles.find((item) => item.id === status.accountId);
      if (profile) core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    },
  });
  return appState.dashboardGameAccess;
}
async function acquireDashboardGameAccess(profile, owner) {
  return core.ensureDashboardGameAccess().acquire(profile.id, owner);
}
async function unlockSelectedAccount(profile) {
  if (!profile || appState.selectedUnlockInFlight.has(profile.id) || appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id)) return;
  const selectedView = appState.gameViews.get(profile.id);
  if (!selectedView || selectedView.webContents.isDestroyed() || selectedView.webContents.isLoadingMainFrame()
    || !core.isAllowedGameUrl(selectedView.webContents.getURL()) || !appState.pageBridgeLifecycles.has(profile.id)) return;
  appState.selectedUnlockInFlight.add(profile.id);
  const generation = appState.pageGenerations.get(profile.id) || 0;
  try {
    // User's choice: let the tab settle ~1s after the click before swiping Save Mode open.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (appState.dashboardIsOpen || appState.dashboardSelectedAccountId !== profile.id || (appState.pageGenerations.get(profile.id) || 0) !== generation) return;
    const access = await core.acquireDashboardGameAccess(profile, `selected-tab:${randomUUID()}`);
    if (!access.success) {
      appState.dashboardAccessStates.set(profile.id, { accountId: profile.id, phase: 'error', error: access.reason || 'game-access-failed' });
      core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
      return;
    }
    if (appState.dashboardIsOpen || appState.dashboardSelectedAccountId !== profile.id || (appState.pageGenerations.get(profile.id) || 0) !== generation) {
      await access.release(); return;
    }
    const released = await access.release();
    if (!released.success) {
      appState.dashboardAccessStates.set(profile.id, { accountId: profile.id, phase: 'error', error: released.reason || 'save-mode-restore-failed' });
      core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    }
  } finally { appState.selectedUnlockInFlight.delete(profile.id); }
}
async function waitForGameAutoPolicy(profile, enabled, timeoutMs = 12_000) {
  const controller = core.ensureAutoControlController(profile);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = controller.snapshot();
    if (state.enabled === enabled && state.phase === 'SYNCED' && state.actual === enabled) return { success: true, state };
    if (state.enabled === enabled && state.phase === 'ERROR') return { success: false, reason: state.error || 'game-auto-not-applied', state };
    if (state.phase === 'WAITING_FOR_GAME') return { success: false, reason: 'game-page-not-ready', state };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { success: false, reason: 'game-auto-readback-timeout', state: controller.snapshot() };
}
handle('accounts:dashboard-maintenance', (event) => {
  if (event.sender !== appState.windowRef?.webContents) return [];
  return [...appState.dashboardMaintenanceStates.values()];
});
handle('accounts:set-save-mode-on-switch', async (event, accountId, enabled) => {
  core.assertDrawerAccountRequest(event, accountId);
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false };
  profile.automation = { ...(profile.automation || {}), saveModeOnTabSwitch: enabled === true };
  await core.saveProfiles();
  appState.backgroundSaveSyncRequestedAt.delete(accountId);
  appState.dashboardMaintenance?.request(accountId, 'mode-sync');
  if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
  return { success: true, enabled: profile.automation.saveModeOnTabSwitch };
});

define({
  readLiveSaveMode, showInputShield, unlockScreenSaverWithDebugger, unlockScreenSaverWithDebuggerNow,
  dashboardAutomationBusy, dashboardWantedSave, saveModeOnTabSwitch, accountInDungeon, watchDungeonPresence,
  dashboardBaseWantedSave, publishDashboardMaintenance, openStorageAtLogin, createDashboardMaintenance,
  ensureDashboardGameAccess, acquireDashboardGameAccess, unlockSelectedAccount, waitForGameAutoPolicy,
});
