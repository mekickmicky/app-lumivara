// Hiding and pausing game drawing for accounts that are not on screen.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { randomUUID } = require('node:crypto');
const { batterySaverIdleScript } = require('./low-resource-settings.cjs');
const { createFarmEffectsController } = require('./farm-effects-controller.cjs');
const { core, appState, define } = require('./main-core.cjs');

function ensureFarmEffectsController(profile) {
  if (appState.farmEffectsControllers.has(profile.id)) return appState.farmEffectsControllers.get(profile.id);
  let lastDashLogKey = '';
  const controller = createFarmEffectsController({
    initialConfig: profile.automation?.farmConfig || {},
    request: async (request) => {
      if ((appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id)) && request.action !== 'farmSetCanvasBackgrounded') throw new Error('world-boss-transaction-active');
      const view = appState.gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = appState.pageGenerations.get(profile.id) || 0;
      const result = await core.evaluateBridgeRequest(view.webContents.debugger, request, 10000);
      if ((appState.pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      return result;
    },
    report: () => {
      // Dash diagnostics: log every change of Dash state/reason so a non-working Auto Dash can be traced.
      try {
        const snap = controller.snapshot();
        const dashKey = snap.dashEnabled ? `${snap.dashStatus}|${snap.dashError || ''}` : 'OFF';
        if (dashKey !== lastDashLogKey) {
          lastDashLogKey = dashKey;
          core.recordEvent(profile, snap.dashError ? 'warning' : 'info', `Auto Dash: ${snap.dashEnabled ? snap.dashStatus : 'ปิด'}${snap.dashError ? ` · ${snap.dashError}` : ''}`);
        }
      } catch { /* report during controller creation */ }
      if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
    },
  });
  appState.farmEffectsControllers.set(profile.id, controller);
  return controller;
}
function syncBackgroundCanvases() {
  const foregroundAccountId = !appState.dashboardIsOpen
    ? (appState.dashboardSelectedAccountId || (appState.gameViewport ? appState.visibleAccountId : null))
    : null;
  const suppressBackground = appState.dashboardIsOpen || appState.rendererOverlayOpen || Boolean(foregroundAccountId);
  for (const profile of appState.profiles) {
    const controller = core.ensureFarmEffectsController(profile);
    // User (2026-12-17): in the boss room Save Mode stays off but the canvas stays hidden; it is shown only during the center-click burst.
    void controller.setBackgrounded(suppressBackground && profile.id !== foregroundAccountId);
  }
  void core.syncWorldBossLowRender().catch(() => {});
  appState.drawingPauseTimer ??= setInterval(core.syncBackgroundDrawing, 2000); // pages that opened or reloaded since
  core.syncBackgroundDrawing();
}
function syncBackgroundDrawing() {
  const foregroundAccountId = !appState.dashboardIsOpen ? (appState.dashboardSelectedAccountId || (appState.gameViewport ? appState.visibleAccountId : null)) : null;
  const suppress = appState.dashboardIsOpen || appState.rendererOverlayOpen || Boolean(foregroundAccountId);
  for (const { id } of appState.profiles) {
    const view = appState.gameViews.get(id);
    if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !core.isAllowedGameUrl(view.webContents.getURL())
      || !appState.pageBridgeLifecycles.has(id) || !view.webContents.debugger.isAttached()) { appState.drawingPauseApplied.delete(id); continue; }
    const paused = suppress && id !== foregroundAccountId;
    const generation = appState.pageGenerations.get(id) || 0;
    const applied = appState.drawingPauseApplied.get(id);
    if (applied?.generation === generation ? applied.paused === paused : !paused) continue;
    const next = { paused, generation };
    appState.drawingPauseApplied.set(id, next);
    // A failed request is forgotten, so the timer sends it again. A failed resume is remembered as still paused.
    const failed = () => { if (appState.drawingPauseApplied.get(id) === next) appState.drawingPauseApplied.set(id, { paused: !paused, generation }); };
    core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'setDrawingPaused', paused }, 5000)
      .then((result) => { if (!result?.success) failed(); }, failed);
  }
}
// Boss room accounts that are not on screen run the game at a low frame rate (user 2026-12-22: open boss
// screens lag the machine). The account whose tab is open always runs at full speed.
const WORLD_BOSS_BACKGROUND_FPS = 15;
async function syncWorldBossIdleSaver(profile, view) {
  const generation = appState.pageGenerations.get(profile.id) || 0;
  const inBoss = appState.worldBossTransactions.has(profile.id);
  const applied = appState.worldBossIdleApplied.get(profile.id);
  if (!inBoss && (!applied || applied.mode !== 'never')) return;
  if (inBoss && applied?.mode === 'never' && applied.generation === generation) return;
  // Dungeon and the party tab own the idle setting while they apply.
  const keepOff = core.accountInDungeon(profile.id) || (appState.partySyncViewOpen && appState.partySyncConfig.members.includes(profile.id));
  const mode = inBoss || keepOff ? 'never' : '1';
  try {
    const result = await view.webContents.executeJavaScript(batterySaverIdleScript(mode), true);
    if (result?.success) {
      if (inBoss) appState.worldBossIdleApplied.set(profile.id, { mode, generation }); else appState.worldBossIdleApplied.delete(profile.id);
      if (result.changed) core.worldBossLog(profile, `game idle Save Mode ${mode === 'never' ? 'off (boss room)' : 'back to 1 minute'}`);
    }
  } catch {}
}
async function syncWorldBossLowRender() {
  if (appState.worldBossLowRenderBusy) return;
  appState.worldBossLowRenderBusy = true;
  try {
    const foregroundAccountId = !appState.dashboardIsOpen ? (appState.dashboardSelectedAccountId || (appState.gameViewport ? appState.visibleAccountId : null)) : null;
    for (const profile of appState.profiles) {
      const view = appState.gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
        || !appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) { appState.worldBossLowRenderApplied.delete(profile.id); continue; }
      await core.syncWorldBossIdleSaver(profile, view);
      const want = appState.worldBossTransactions.has(profile.id) && profile.id !== foregroundAccountId;
      const generation = appState.pageGenerations.get(profile.id) || 0;
      const applied = appState.worldBossLowRenderApplied.get(profile.id);
      if (applied && applied.generation !== generation) { appState.worldBossLowRenderApplied.delete(profile.id); if (!want) continue; }
      else if (!applied && !want) continue;
      else if (applied && applied.enabled === want) continue;
      try {
        const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossLowRender', enabled: want, fps: WORLD_BOSS_BACKGROUND_FPS }, 3000);
        // Remember the attempt even when it failed, so an unsupported game build is not retried every 2 s.
        appState.worldBossLowRenderApplied.set(profile.id, { enabled: want, generation });
        core.worldBossLog(profile, want
          ? (result?.success ? `background low render on (${result.fps} fps)` : `background low render unavailable (${result?.reason || 'unknown'})`)
          : 'background low render off');
      } catch (error) { core.worldBossLog(profile, `background low render failed: ${error?.message || error}`); }
    }
  } finally { appState.worldBossLowRenderBusy = false; }
}

define({
  ensureFarmEffectsController, syncBackgroundCanvases, syncBackgroundDrawing, syncWorldBossIdleSaver,
  syncWorldBossLowRender,
});
