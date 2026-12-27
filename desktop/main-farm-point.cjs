// Reading and saving farm / buff points, minimap.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { randomUUID } = require('node:crypto');
const { normalizeFarmPoint } = require('./farm-point-data.cjs');
const { ACCOUNT_FARM_POINT_ID } = require('./farm-presets-store.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

handle('automation:read-current-location', async (event, accountId) => {
  core.assertDrawerAccountRequest(event, accountId);
  const profile = appState.profiles.find((item) => item.id === accountId);
  const view = appState.gameViews.get(accountId);
  const timestamp = new Date().toISOString();
  if (!profile || !view || view.webContents.isDestroyed()) return { accountId, action: 'readFarmPoint', phase: 'probe', success: false, reason: 'account-unavailable', timestamp };
  if (!core.isAllowedGameUrl(view.webContents.getURL())) return { accountId, action: 'readFarmPoint', phase: 'probe', success: false, reason: 'game-page-unavailable', timestamp };
  if (!appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return { accountId, action: 'readFarmPoint', phase: 'probe', success: false, reason: 'bridge-unavailable', timestamp };
  const generation = appState.pageGenerations.get(accountId) || 0;
  try {
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' });
    if ((appState.pageGenerations.get(accountId) || 0) !== generation) return { accountId, action: 'readFarmPoint', phase: 'read-location', success: false, reason: 'page-changed-during-command', timestamp: new Date().toISOString() };
    if (!result.success) return { ...result, accountId, timestamp: result.timestamp || timestamp };
    const point = await normalizeFarmPoint(result.point, 'game-read');
    return { ...result, accountId, point };
  } catch (error) {
    return { accountId, action: 'readFarmPoint', phase: 'read-location', success: false, reason: error.message || 'location-read-failed', timestamp };
  }
});
handle('drawer:set-farm-minimap-preview', (event, accountId, enabled) => {
  if (event.sender !== appState.drawerView?.webContents || accountId !== appState.visibleAccountId) return false;
  if (enabled === true && appState.drawerExpanded) appState.farmMinimapPreviewAccountId = accountId;
  else if (appState.farmMinimapPreviewAccountId === accountId) appState.farmMinimapPreviewAccountId = null;
  if (enabled !== true) appState.farmMinimapFrames.delete(accountId);
  return true;
});
handle('automation:read-farm-minimap', async (event, accountId) => {
  core.assertDrawerAccountRequest(event, accountId);
  if (!appState.drawerExpanded || appState.farmMinimapPreviewAccountId !== accountId) return { success: false, reason: 'minimap-preview-inactive' };
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'game-page-unavailable' };
  if (!appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'bridge-unavailable' };
  const generation = appState.pageGenerations.get(accountId) || 0;
  try {
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmMinimapFrame' }, 5000);
    if ((appState.pageGenerations.get(accountId) || 0) !== generation || accountId !== appState.visibleAccountId || appState.farmMinimapPreviewAccountId !== accountId) return { success: false, reason: 'minimap-frame-stale' };
    if (!result.success) return result;
    if (typeof result.dataUrl !== 'string' || result.dataUrl.length > 1_000_000) return { success: false, reason: 'minimap-frame-too-large' };
    const frameId = randomUUID();
    const frame = {
      frameId, accountId, pageGeneration: generation, capturedAt: Date.now(),
      mapKey: result.mapKey, mapName: result.mapName, signature: result.signature,
      playerX: result.playerX, playerY: result.playerY, zoom: result.zoom, zoomIndex: result.zoomIndex,
    };
    appState.farmMinimapFrames.set(accountId, frame);
    return { success: true, ...frame, dataUrl: result.dataUrl };
  } catch (error) { return { success: false, reason: error.message || 'minimap-frame-read-failed' }; }
});
handle('automation:click-farm-minimap', async (event, accountId, frameId, xFraction, yFraction) => {
  core.assertDrawerAccountRequest(event, accountId);
  if (!appState.drawerExpanded || appState.farmMinimapPreviewAccountId !== accountId) return { success: false, reason: 'minimap-preview-inactive' };
  if (![xFraction, yFraction].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return { success: false, reason: 'minimap-click-invalid' };
  const frame = appState.farmMinimapFrames.get(accountId);
  const generation = appState.pageGenerations.get(accountId) || 0;
  if (!frame || frame.frameId !== frameId || frame.pageGeneration !== generation || Date.now() - frame.capturedAt < 0 || Date.now() - frame.capturedAt > 2000) return { success: false, reason: 'minimap-frame-stale' };
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL()) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
  try {
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, {
      requestId: randomUUID(), action: 'farmMinimapClick', frame, xFraction, yFraction,
    }, 5000);
    if ((appState.pageGenerations.get(accountId) || 0) !== generation || accountId !== appState.visibleAccountId || appState.farmMinimapPreviewAccountId !== accountId) return { success: false, reason: 'minimap-frame-stale' };
    if (result.success) appState.farmMinimapFrames.delete(accountId);
    return result;
  } catch (error) { return { success: false, reason: error.message || 'minimap-click-failed' }; }
});
handle('automation:save-current-point', async (event, accountId) => {
  core.assertDrawerAccountRequest(event, accountId);
  const profile = appState.profiles.find((item) => item.id === accountId);
  const view = appState.gameViews.get(accountId);
  const timestamp = new Date().toISOString();
  if (!profile || !view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) {
    return { accountId, action: 'saveCurrentFarmPoint', phase: 'probe', success: false, reason: 'game-page-unavailable', timestamp };
  }
  if (appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) return { accountId, action: 'saveCurrentFarmPoint', phase: 'preflight', success: false, reason: 'world-boss-transaction-active', timestamp };
  if (!appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) {
    return { accountId, action: 'saveCurrentFarmPoint', phase: 'probe', success: false, reason: 'bridge-unavailable', timestamp };
  }
  const generation = appState.pageGenerations.get(accountId) || 0;
  try {
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' });
    if ((appState.pageGenerations.get(accountId) || 0) !== generation) return { accountId, action: 'saveCurrentFarmPoint', phase: 'read-location', success: false, reason: 'page-changed-during-command', timestamp: new Date().toISOString() };
    if (!result.success) return { ...result, accountId, action: 'saveCurrentFarmPoint' };
    const point = await normalizeFarmPoint(result.point, 'game-read');
    profile.automation = { ...(profile.automation || {}), farmPoint: point };
    // Saving the account's own point switches the Dashboard / strip selection to it.
    profile.dashboardFarmPresetId = ACCOUNT_FARM_POINT_ID;
    await core.saveProfiles();
    await appState.autoFarmControllers.get(accountId)?.update(point, profile.automation?.farmConfig || {});
    core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(accountId, profile));
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { accountId, action: 'saveCurrentFarmPoint', phase: 'persist', success: true, reason: 'saved-observed-game-location', timestamp: new Date().toISOString(), farmPoint: point, ...core.emptyAutomationSnapshot(accountId, profile) };
  } catch (error) {
    return { accountId, action: 'saveCurrentFarmPoint', phase: 'persist', success: false, reason: error.message || 'farm-point-save-failed', timestamp };
  }
});
handle('automation:save-point', async (event, accountId, rawPoint, target = 'farm') => {
  core.assertDrawerAccountRequest(event, accountId);
  const profile = appState.profiles.find((item) => item.id === accountId);
  const timestamp = new Date().toISOString();
  if (!profile) return { accountId, action: 'saveFarmPoint', phase: 'validate', success: false, reason: 'account-unavailable', timestamp };
  if (appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) return { accountId, action: 'saveFarmPoint', phase: 'preflight', success: false, reason: 'world-boss-transaction-active', timestamp };
  try {
    const point = await normalizeFarmPoint(rawPoint, rawPoint?.source === 'game-read' ? 'game-read' : 'manual');
    const key = target === 'buff' ? 'buffPoint' : 'farmPoint';
    profile.automation = { ...(profile.automation || {}), [key]: point };
    // Saving the account's own farm point switches the Dashboard / strip selection to it.
    if (key === 'farmPoint') profile.dashboardFarmPresetId = ACCOUNT_FARM_POINT_ID;
    await core.saveProfiles();
    if (key === 'farmPoint') await appState.autoFarmControllers.get(accountId)?.update(point, profile.automation?.farmConfig || {});
    core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(accountId, profile));
    if (key === 'farmPoint') core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { accountId, action: 'saveFarmPoint', phase: 'persist', success: true, reason: 'farm-point-saved', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  } catch (error) {
    return { accountId, action: 'saveFarmPoint', phase: 'validate', success: false, reason: error.message || 'farm-point-invalid', timestamp };
  }
});

define({});
