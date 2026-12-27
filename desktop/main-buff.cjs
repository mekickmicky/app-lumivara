// Buff rotation.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { randomUUID } = require('node:crypto');
const { dispatchLoginAndConfirm, dispatchSelectorAndConfirm } = require('./game-page-bridge.cjs');
const { normalizeFarmPoint } = require('./farm-point-data.cjs');
const { createBuffController } = require('./buff-controller.cjs');
const { core, appState, define } = require('./main-core.cjs');

function appendBuffLog(accountId, item) {
  const rows = appState.buffLogs.get(accountId) || [];
  rows.push({ at: new Date().toISOString(), phase: item.phase || '', message: String(item.message || item.reason || ''), level: item.level || 'info' });
  if (rows.length > 100) rows.splice(0, rows.length - 100);
  appState.buffLogs.set(accountId, rows);
  const profile = appState.profiles.find((row) => row.id === accountId);
  if (profile) core.recordEvent(profile, item.level === 'error' ? 'error' : 'info', `Buff: ${item.phase ? `${item.phase} · ` : ''}${String(item.message || item.reason || '')}`);
  if (profile?.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(accountId, profile));
}
function buffPointSignature(point) {
  if (!point || typeof point !== 'object') return '';
  return JSON.stringify({ mapKey: point.mapKey, mapName: point.mapName, x: Number(point.x), y: Number(point.y), channel: point.channel ?? null, channelType: point.channelType || 'normal' });
}
function publishBuffOverlay(profile) {
  if (!profile) return;
  const controller = appState.buffControllers.get(profile.id);
  const live = controller?.snapshot() || { enabled: false, phase: 'OFF', nextRunAt: null, config: profile.automation?.buffConfig || {} };
  const surface = appState.buffSurfaceByAccount.get(profile.id) || {};
  const overlay = {
    accountId: profile.id,
    enabled: live.enabled === true,
    rotationEnabled: live.enabled === true && live.config?.characterRotationEnabled === true && live.config?.screenSaverEnabled !== true,
    phase: live.phase || 'OFF',
    nextActionAt: live.nextRunAt || null,
    selectorVisible: surface.selectorVisible === true,
    gameReady: surface.gameReady === true,
    characterSlots: Number(surface.characterSlots) || 0,
  };
  appState.buffOverlayByAccount.set(profile.id, overlay);
  core.send('accounts:buff-overlay', overlay);
}
function updateBuffSurface(profile, state) {
  if (!profile) return;
  appState.buffSurfaceByAccount.set(profile.id, {
    selectorVisible: state?.selectorVisible === true,
    gameReady: state?.gameReady === true,
    characterSlots: Number(state?.characterSlots) || 0,
  });
  core.publishBuffOverlay(profile);
}
function clearBuffSurface(profile) {
  if (!profile) return;
  appState.buffSurfaceByAccount.set(profile.id, { selectorVisible: false, gameReady: false, characterSlots: 0 });
  core.publishBuffOverlay(profile);
}
function ensureBuffController(profile) {
  if (appState.buffControllers.has(profile.id)) return appState.buffControllers.get(profile.id);
  const controller = createBuffController({
    request: async (request) => {
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      if (appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id)) throw new Error('world-boss-transaction-active');
      const view = appState.gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      if (request.action === 'buffClick' && request.name === 'character-selector') {
        const result = await dispatchSelectorAndConfirm({
          dispatch: () => core.evaluateBridgeRequest(view.webContents.debugger, request, 20000),
          readState: async () => {
            if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
            if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
            const state = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'buffState' }, 5000);
            if (!state.success) throw new Error(state.reason || 'game-state-unavailable');
            return state.state;
          },
          characterIndex: Number(request.index) || 0,
          isCurrent: request.isCurrent,
        });
        if (result.success) core.updateBuffSurface(profile, result.state);
        return result;
      }
      if (request.action === 'buffDoubleClickCharacter') {
        const result = await dispatchLoginAndConfirm({
          dispatch: () => core.evaluateBridgeRequest(view.webContents.debugger, request, 20000),
          readState: async () => {
            if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
            if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
            const state = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'buffState' }, 5000);
            if (!state.success) throw new Error(state.reason || 'game-state-unavailable');
            return state.state;
          },
          isCurrent: request.isCurrent,
        });
        if (result.success) core.updateBuffSurface(profile, result.state);
        return result;
      }
      const generation = appState.pageGenerations.get(profile.id) || 0;
      const result = await core.evaluateBridgeRequest(view.webContents.debugger, request, 20000);
      if ((appState.pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      return result;
    },
    report: (status) => {
      const live = appState.accountStates.get(profile.id) || {};
      live.buff = status;
      appState.accountStates.set(profile.id, live);
      if (status.status === 'OFF') core.clearBuffSurface(profile);
      else core.publishBuffOverlay(profile);
      if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
    },
    log: (item) => core.appendBuffLog(profile.id, item),
    onFarmPointChange: async (point, token) => {
      const runtime = appState.buffControllers.get(profile.id)?.snapshot();
      const baseline = appState.buffPointSessionBaselines.get(profile.id);
      if (!runtime?.enabled || runtime.generation !== token || !baseline || baseline.generation !== token
        || core.buffPointSignature(profile.automation?.buffPoint) !== baseline.signature) return;
      profile.automation = { ...(profile.automation || {}), buffPoint: await normalizeFarmPoint(point, point?.source === 'game-read' ? 'game-read' : 'manual') };
      baseline.signature = core.buffPointSignature(profile.automation.buffPoint);
      await core.saveProfiles();
      core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
    },
  });
  appState.buffControllers.set(profile.id, controller);
  return controller;
}

define({
  appendBuffLog, buffPointSignature, publishBuffOverlay, updateBuffSurface, clearBuffSurface, ensureBuffController,
});
