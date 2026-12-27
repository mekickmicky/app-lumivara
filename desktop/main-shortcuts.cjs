// Shortcut keys: bindings and what each key does.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { normalizeFarmPoint } = require('./farm-point-data.cjs');
const { gameAutoDesired } = require('./game-auto-preferences.cjs');
const { core, appState, handle, on, define } = require('./main-core.cjs');

const FARM_SHORTCUT_LEGACY_DEFAULTS = Object.freeze({
  previousChannel: 'Ctrl+[', nextChannel: 'Ctrl+]', toggleDash: 'Ctrl+G', openCharacter: 'Ctrl+T',
  toggleCanvas: 'Ctrl+Y', commandPreset: 'Ctrl+P', savePoint: 'Ctrl+S', toggleScreenSaver: 'Ctrl+V', toggleGameAuto: 'F',
  togglePartySync: 'Ctrl+B', passiveSet1: 'Ctrl+1', passiveSet2: 'Ctrl+2', passiveSet3: 'Ctrl+3',
});
// Wear set 1, 2 or 3 of the Preset in use. "1" is the number row; the numpad is "Num1".
const PASSIVE_SET_ACTIONS = ['passiveSet1', 'passiveSet2', 'passiveSet3'];
// Any key combination of 1-3 keys named by physical key (see game-shortcuts-preload.cjs),
// e.g. "F", "Ctrl+Z", "Ctrl+Shift+1", "Q+W". Needs at least one non-modifier key.
function isValidFarmShortcutBinding(value) {
  if (typeof value !== 'string' || !value || value.length > 40) return false;
  const parts = value.split('+');
  if (parts.length > 3 || parts.some((part) => !part || part.length > 12 || /\s/.test(part) || part === 'Escape')) return false;
  if (new Set(parts).size !== parts.length) return false;
  return parts.some((part) => !['Ctrl', 'Alt', 'Shift', 'Meta'].includes(part));
}
function publishFarmShortcutBindings() {
  for (const view of appState.gameViews.values()) {
    if (!view.webContents.isDestroyed()) view.webContents.send('accounts:farm-shortcut-bindings', core.isAllowedGameUrl(view.webContents.getURL())
      ? { ...appState.farmShortcutBindings, __gamePage: true } : {});
  }
}
handle('accounts:farm-shortcut-bindings:get', (event) => {
  const isGameView = [...appState.gameViews.values()].some((view) => view.webContents === event.sender);
  if (!isGameView || event.sender.isDestroyed() || !core.isAllowedGameUrl(event.sender.getURL())) return {};
  return { ...appState.farmShortcutBindings, __gamePage: true };
});
handle('accounts:farm-shortcuts:get', (event) => {
  if (event.sender !== appState.drawerView?.webContents && event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-farm-shortcuts' };
  return { success: true, bindings: { ...appState.farmShortcutBindings } };
});
handle('accounts:farm-shortcuts:save', async (event, rawBindings) => {
  if (event.sender !== appState.drawerView?.webContents && event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-farm-shortcuts' };
  if (!rawBindings || typeof rawBindings !== 'object' || Array.isArray(rawBindings)) return { success: false, reason: 'invalid-farm-shortcuts' };
  const bindings = Object.fromEntries(Object.keys(appState.FARM_SHORTCUT_DEFAULTS).map((action) => {
    const value = rawBindings[action];
    const valid = core.isValidFarmShortcutBinding(value);
    return [action, value === '' ? '' : valid ? value : null];
  }));
  if (Object.values(bindings).some((value) => value === null)) return { success: false, reason: 'invalid-farm-shortcut-binding' };
  const assigned = Object.values(bindings).filter(Boolean);
  if (new Set(assigned).size !== assigned.length) return { success: false, reason: 'duplicate-farm-shortcut-binding' };
  const previous = appState.farmShortcutBindings;
  appState.farmShortcutBindings = bindings;
  try {
    await fs.writeFile(appState.farmShortcutStorePath, JSON.stringify(bindings, null, 2));
    core.publishFarmShortcutBindings();
    return { success: true, bindings: { ...bindings } };
  } catch (error) {
    appState.farmShortcutBindings = previous;
    return { success: false, reason: error.message || 'farm-shortcuts-save-failed' };
  }
});
on('accounts:farm-shortcut:key', (event, action) => {
  const entry = [...appState.gameViews.entries()].find(([, view]) => view.webContents === event.sender);
  if (action === 'toggleGameAuto') core.autoDebugLog(entry ? appState.profiles.find((item) => item.id === entry[0]) : null, 'key-F-ipc', `visible=${entry?.[0] === appState.visibleAccountId} overlay=${appState.rendererOverlayOpen} focused=${event.sender.isFocused()} ${Date.now()}`);
  if (!entry || entry[0] !== appState.visibleAccountId || appState.rendererOverlayOpen || !event.sender.isFocused()
    || !core.isAllowedGameUrl(event.sender.getURL())) return;
  if (!['previousChannel', 'nextChannel', 'toggleDash', 'openCharacter', 'toggleCanvas', 'commandPreset', 'savePoint', 'toggleScreenSaver', 'toggleGameAuto', 'unlockSaveMode', 'togglePartySync', ...PASSIVE_SET_ACTIONS].includes(action)) return;
  const accountId = entry[0];
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return;
  if (action === 'togglePartySync') {
    void core.togglePartySync(profile).catch((error) => core.recordEvent(profile, 'warning', `Party Sync: ${error.message || 'toggle-failed'}`));
    return;
  }
  if (action === 'unlockSaveMode') {
    const view = entry[1];
    if (appState.saveModeShortcutUnlockInFlight.has(accountId)) return;
    appState.saveModeShortcutUnlockInFlight.add(accountId);
    const isSelectedAndFocused = () => appState.visibleAccountId === accountId && appState.gameViews.get(accountId) === view
      && !view.webContents.isDestroyed() && view.webContents.isFocused() && !appState.rendererOverlayOpen
      && core.isAllowedGameUrl(view.webContents.getURL());
    void (async () => {
      if (!isSelectedAndFocused() || !appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) {
        return { success: false, reason: 'selected-game-not-ready' };
      }
      // The preload already saw the Save Mode overlay; the geometry read inside the drag
      // re-checks it, so drag straight away instead of paying an extra state round trip.
      const readUnlocked = async (windowMs) => {
        const deadline = Date.now() + windowMs;
        let stableSamples = 0;
        while (Date.now() < deadline) {
          if (!isSelectedAndFocused()) return 'changed';
          const read = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'dashboardAccessState' }, 5000);
          if (!isSelectedAndFocused()) return 'changed';
          stableSamples = read?.success && read.state?.screenSaver === false ? stableSamples + 1 : 0;
          if (stableSamples >= 2) return 'unlocked';
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return 'locked';
      };
      const pressedAt = Date.now();
      const fast = await core.unlockScreenSaverWithDebugger(profile, isSelectedAndFocused, { fast: true });
      if (!fast.success) return fast;
      if (fast.reason === 'save-mode-already-unlocked') return { success: false, reason: 'save-mode-not-active' };
      const fastRead = await readUnlocked(600);
      if (fastRead === 'changed') return { success: false, reason: 'selected-account-changed' };
      if (fastRead === 'unlocked') return { success: true, reason: 'save-mode-unlocked-and-confirmed' };
      // The quick swipe did not take, most likely because the slider is still bouncing
      // (~2s) from a key event. Wait that out, then fall back to the original slower drag.
      const bounceWait = pressedAt + 2100 - Date.now();
      if (bounceWait > 0) await new Promise((resolve) => setTimeout(resolve, bounceWait));
      if (!isSelectedAndFocused()) return { success: false, reason: 'selected-account-changed' };
      const dragged = await core.unlockScreenSaverWithDebugger(profile, isSelectedAndFocused);
      if (!dragged.success) return dragged;
      if (dragged.reason === 'save-mode-already-unlocked') return { success: true, reason: 'save-mode-unlocked-and-confirmed' };
      const slowRead = await readUnlocked(5000);
      if (slowRead === 'changed') return { success: false, reason: 'selected-account-changed' };
      return slowRead === 'unlocked' ? { success: true, reason: 'save-mode-unlocked-slow-drag' } : { success: false, reason: 'save-mode-unlock-readback-failed' };
    })().then((result) => {
      core.recordEvent(profile, result.success ? 'info' : 'warning', `Farm shortcut: unlockSaveMode · ${result.reason || 'unlock-failed'}`);
    }).catch((error) => {
      core.recordEvent(profile, 'warning', `Farm shortcut: unlockSaveMode · ${error.message || 'unlock-failed'}`);
    }).finally(() => appState.saveModeShortcutUnlockInFlight.delete(accountId));
    return;
  }
  // Before the shared 500 ms limit, so one set can follow another quickly; a switch still running blocks the next one.
  if (PASSIVE_SET_ACTIONS.includes(action)) {
    void core.applyPassiveSet(profile, PASSIVE_SET_ACTIONS.indexOf(action)).catch((error) => core.recordEvent(profile, 'warning', `Passive: ${error.message || 'เปลี่ยนไม่สำเร็จ'}`));
    return;
  }
  const lastAt = appState.farmShortcutLastAtByAccount.get(accountId) || 0;
  if (Date.now() - lastAt < 500) return;
  appState.farmShortcutLastAtByAccount.set(accountId, Date.now());
  if (action === 'toggleGameAuto') {
    core.autoDebugLog(profile, 'key-F', `pressed pref=${gameAutoDesired(profile)} -> ${!gameAutoDesired(profile)} ${Date.now()}`);
    void core.applyGameAutoPreference(profile, !gameAutoDesired(profile)).then((result) => {
      core.autoDebugLog(profile, 'key-F-result', `${result.success} ${result.reason || ''} ${result.detail || ''} ${Date.now()}`);
      core.recordEvent(profile, result.success ? 'info' : 'warning', `Farm shortcut: toggleGameAuto · ${result.reason || 'auto-toggle-failed'}`);
    }).catch((error) => {
      core.recordEvent(profile, 'warning', `Farm shortcut: toggleGameAuto · ${error.message || 'auto-toggle-failed'}`);
    });
    return;
  }
  if (action === 'commandPreset' && !profile.dashboardFarmPresetId) {
    core.recordEvent(profile, 'warning', 'Farm shortcut: select a dashboard Farm preset before using Ctrl+P');
    return;
  }
  if (!appState.windowRef || appState.windowRef.webContents.isDestroyed()) return;
  appState.windowRef.webContents.send('accounts:farm-shortcut', { accountId, action, presetId: profile.dashboardFarmPresetId || '' });
});
handle('accounts:farm-shortcut', async (event, accountId, action) => {
  if (event.sender !== appState.windowRef?.webContents || accountId !== appState.visibleAccountId) return { success: false, reason: 'farm-shortcut-account-not-visible' };
  if (!['previousChannel', 'nextChannel', 'toggleDash', 'openCharacter', 'toggleCanvas', 'savePoint', 'toggleScreenSaver'].includes(action)) return { success: false, reason: 'unsupported-farm-shortcut' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  const view = appState.gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'game-page-unavailable' };
  if (appState.farmShortcutActionsInFlight.has(accountId)) return { success: false, reason: 'farm-shortcut-in-progress' };
  appState.farmShortcutActionsInFlight.add(accountId);
  try {
    let result;
    if (action === 'savePoint') {
      if (appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) result = { success: false, reason: 'world-boss-transaction-active' };
      else if (!appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) result = { success: false, reason: 'bridge-unavailable' };
      else {
        const generation = appState.pageGenerations.get(accountId) || 0;
        const read = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' });
        if ((appState.pageGenerations.get(accountId) || 0) !== generation) result = { success: false, reason: 'page-changed-during-command' };
        else if (!read.success) result = read;
        else {
          const point = await normalizeFarmPoint(read.point, 'game-read');
          profile.automation = { ...(profile.automation || {}), farmPoint: point };
          await core.saveProfiles();
          await appState.autoFarmControllers.get(accountId)?.update(point, profile.automation?.farmConfig || {});
          core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(accountId, profile));
          result = { success: true, reason: 'saved-observed-game-location', farmPoint: point };
        }
      }
    } else if (action === 'toggleCanvas' && accountId === appState.visibleAccountId && !appState.dashboardIsOpen) {
      // Open tab: Ctrl+C hides/shows this tab's canvas right now (not saved).
      const toggled = await core.ensureFarmEffectsController(profile).toggleForegroundCanvas();
      core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(accountId, profile));
      result = { success: toggled.success !== false, reason: toggled.enabled ? 'canvas-hidden-on-open-tab' : 'canvas-shown-on-open-tab', enabled: toggled.enabled };
    } else if (action === 'toggleDash' || action === 'toggleCanvas') {
      const config = { ...(profile.automation?.farmConfig || {}) };
      const key = action === 'toggleDash' ? 'dashEnabled' : 'canvasDisabled';
      config[key] = config[key] !== true;
      profile.automation = { ...(profile.automation || {}), farmConfig: config };
      await core.saveProfiles();
      await core.ensureFarmEffectsController(profile).configure(config);
      appState.autoFarmControllers.get(accountId)?.updateConfig(config);
      core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(accountId, profile));
      result = { success: true, reason: `${key}-${config[key] ? 'enabled' : 'disabled'}`, enabled: config[key] };
    } else {
      if (!appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) result = { success: false, reason: 'bridge-unavailable' };
      else {
        const request = action === 'previousChannel' || action === 'nextChannel'
          ? { action: 'farmShortcutAdjacentChannel', direction: action === 'previousChannel' ? -1 : 1 }
          : { action: 'farmToggleControl', name: action === 'openCharacter' ? 'character-selector' : 'screen-saver' };
        result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), ...request }, 20000);
      }
    }
    if (result?.success) core.recordEvent(profile, 'info', `Farm shortcut: ${action} · ${result.reason || 'completed'}`);
    else core.recordEvent(profile, 'warning', `Farm shortcut: ${action} · ${result?.reason || 'action-failed'}`);
    return { accountId, action, ...result };
  } catch (error) {
    core.recordEvent(profile, 'warning', `Farm shortcut: ${action} · ${error.message || 'action-failed'}`);
    return { accountId, action, success: false, reason: error.message || 'farm-shortcut-failed' };
  } finally { appState.farmShortcutActionsInFlight.delete(accountId); }
});

define({
  FARM_SHORTCUT_LEGACY_DEFAULTS, PASSIVE_SET_ACTIONS, isValidFarmShortcutBinding, publishFarmShortcutBindings,
});
