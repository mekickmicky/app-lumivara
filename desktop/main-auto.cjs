// Game Auto: wanted state per account and its sync.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { createAutoControlController } = require('./auto-control-controller.cjs');
const { gameAutoDesired, setGameAutoDesired } = require('./game-auto-preferences.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

// Only while that account's Auto Farm is really running: a stale entry must never keep Auto off.
function farmTravelSuppressesAuto(accountId) {
  if (!appState.farmTravelAutoSuppressed.has(accountId)) return false;
  if (appState.autoFarmControllers.get(accountId)?.snapshot()?.enabled === true) return true;
  appState.farmTravelAutoSuppressed.delete(accountId);
  return false;
}
function effectiveGameAuto(profile) {
  // Party Sync member: its own Auto preference is set aside and it follows the leader's Auto,
  // otherwise the app re-enables Auto on a member every 1.2s and the mirrored walk stops.
  const syncLeaderId = appState.partySync?.snapshot().leaderId;
  if (syncLeaderId && syncLeaderId !== profile.id && appState.partySync.isSynced(profile.id)) {
    // User rule (2026-12-16): F works everywhere. A member that pressed F keeps its own choice until the leader toggles Auto or Sync restarts.
    if (appState.partyMemberAutoOverride.has(profile.id)) return appState.partyMemberAutoOverride.get(profile.id) === true && !core.farmTravelSuppressesAuto(profile.id);
    const leader = appState.profiles.find((item) => item.id === syncLeaderId);
    if (leader) return gameAutoDesired(leader) && !core.farmTravelSuppressesAuto(leader.id);
  }
  return gameAutoDesired(profile) && !core.farmTravelSuppressesAuto(profile.id);
}
// Push the current effective Auto to every account (after Party Sync starts/stops or the leader's Auto changes).
function accountFollowsPartyLeader(accountId) {
  const syncLeaderId = appState.partySync?.snapshot().leaderId;
  return Boolean(syncLeaderId && syncLeaderId !== accountId && appState.partySync.isSynced(accountId));
}
function refreshPartyAutoDesired() {
  appState.partyMemberAutoOverride.clear();
  for (const profile of appState.profiles) appState.autoControlControllers.get(profile.id)?.setDesired(core.effectiveGameAuto(profile));
}
function ensureAutoControlController(profile) {
  if (appState.autoControlControllers.has(profile.id)) return appState.autoControlControllers.get(profile.id);
  const controller = createAutoControlController({
    request: async (request) => {
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      if ((appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id)) && request.action !== 'farmStop') throw new Error('world-boss-transaction-active');
      const view = appState.gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = appState.pageGenerations.get(profile.id) || 0;
      let result;
      if (request.action === 'farmSetAuto') {
        const access = await core.acquireDashboardGameAccess(profile, `auto-control:${randomUUID()}`);
        if (!access.success) throw new Error(access.reason || 'game-access-failed');
        try {
          result = await core.evaluateBridgeRequest(view.webContents.debugger, request, 5000);
          if (!result?.success) throw new Error(result?.reason || 'auto-control-unavailable');
          const verified = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
          if (!verified?.success || verified.state?.auto !== String(request.enabled === true)) throw new Error(verified?.reason || 'auto-readback-failed');
          result = { ...result, state: verified.state };
        } finally {
          const released = await access.release();
          if (!released.success) throw new Error(released.reason || 'save-mode-restore-failed');
        }
      } else {
        result = await core.evaluateBridgeRequest(view.webContents.debugger, request, 5000);
      }
      if ((appState.pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      return result;
    },
    report: (status) => {
      core.autoDebugLog(profile, 'auto-sync', `want=${status.enabled} actual=${status.actual} phase=${status.phase} error=${status.error || '-'} pref=${gameAutoDesired(profile)} suppressed=${appState.farmTravelAutoSuppressed.has(profile.id)} wb=${appState.worldBossTransactions.has(profile.id)}`);
      core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    },
  });
  appState.autoControlControllers.set(profile.id, controller);
  controller.setDesired(core.effectiveGameAuto(profile));
  return controller;
}
function autoDebugLog(profile, kind, message) {
  try {
    const key = `${profile?.id || '-'}:${kind}`;
    if (appState.autoDebugLast.get(key) === message) return;
    appState.autoDebugLast.set(key, message);
    const dir = app.isPackaged ? app.getPath('userData') : path.join(__dirname, '..', 'builds');
    const line = `${new Date().toISOString()} [${profile?.name || profile?.id || '-'}] ${kind} ${message}\n`;
    void fs.appendFile(path.join(dir, 'auto-debug.log'), line).catch(() => {});
  } catch {}
}
async function applyGameAutoPreference(profile, enabled) {
  const accountId = profile.id;
  if (typeof enabled !== 'boolean') return { success: false, reason: 'invalid-auto-preference' };
  if (appState.autoControlToggleInFlight.has(accountId)) return { success: false, reason: 'game-auto-toggle-in-progress', enabled: gameAutoDesired(profile) };
  // User rule (2026-12-16): F / the Auto toggle must always work, World Boss included. During a World Boss run
  // the player's choice is applied to the game straight away and World Boss stops forcing Auto on.
  if (appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) {
    setGameAutoDesired(profile, enabled);
    appState.worldBossPlayerAuto.set(accountId, enabled);
    await core.saveProfiles().catch(() => {});
    const view = appState.gameViews.get(accountId);
    let applied = null;
    if (view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
      applied = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch((error) => ({ success: false, reason: error.message }));
    }
    core.worldBossStep(profile, 'info', `ผู้เล่นกด ${enabled ? 'เปิด' : 'ปิด'} Auto ระหว่าง World Boss · ${applied?.success ? 'ใช้แล้ว' : `ส่งไม่สำเร็จ (${applied?.reason || 'game-page-unavailable'})`}`);
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { success: applied?.success === true, reason: applied?.success ? 'game-auto-synced' : (applied?.reason || 'game-page-not-ready'), enabled: gameAutoDesired(profile) };
  }
  // While Lab Loop plays, the app does not hold Auto: press it once in the game and keep the choice for afterwards.
  if (core.labLoopBusy(accountId)) {
    setGameAutoDesired(profile, enabled);
    await core.saveProfiles().catch(() => {});
    const view = appState.gameViews.get(accountId);
    const applied = view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()
      ? await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch((error) => ({ success: false, reason: error.message })) : null;
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { success: applied?.success === true, reason: applied?.success ? 'game-auto-synced' : (applied?.reason || 'game-page-not-ready'), enabled: gameAutoDesired(profile) };
  }
  // Party Sync member: F still works (user rule 2026-12-16). The member's own choice wins until the leader toggles Auto or Sync changes.
  if (core.accountFollowsPartyLeader(accountId)) appState.partyMemberAutoOverride.set(accountId, enabled);
  // The player's own toggle wins over the walk-back hold (Auto off while walking to the farm spot).
  appState.farmTravelAutoSuppressed.delete(accountId);
  appState.autoControlToggleInFlight.add(accountId);
  try {
  const generation = (appState.autoControlToggleGenerations.get(accountId) || 0) + 1;
  appState.autoControlToggleGenerations.set(accountId, generation);
  const previous = gameAutoDesired(profile);
  setGameAutoDesired(profile, enabled);
  const controller = core.ensureAutoControlController(profile);
  controller.setDesired(core.effectiveGameAuto(profile));
  if (appState.partySync?.isLeader(accountId)) core.refreshPartyAutoDesired();
  if (['enabled', 'stopping'].some((key) => appState.buffControllers.get(accountId)?.snapshot()?.[key])) {
    appState.buffControllers.get(accountId)?.stop();
  }
  core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
  try {
    await core.saveProfiles();
    const applied = await core.waitForGameAutoPolicy(profile, core.effectiveGameAuto(profile));
    const gameAuto = { desired: gameAutoDesired(profile), ...controller.snapshot() };
    if (!applied.success && applied.reason !== 'game-page-not-ready') {
      return { success: false, reason: 'game-auto-not-applied', detail: applied.reason, enabled: gameAutoDesired(profile), gameAuto };
    }
    return { success: true, reason: applied.success ? 'game-auto-synced' : 'preference-saved-waiting-for-game', enabled: gameAutoDesired(profile), gameAuto };
  } catch (error) {
    if (appState.autoControlToggleGenerations.get(accountId) === generation) {
      setGameAutoDesired(profile, previous);
      controller.setDesired(core.effectiveGameAuto(profile));
      core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    }
    return { success: false, reason: 'preference-save-failed', message: error.message || 'Could not save Auto preference' };
  }
  } finally { appState.autoControlToggleInFlight.delete(accountId); }
}
handle('accounts:set-game-auto', async (event, accountId, enabled) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  return core.applyGameAutoPreference(profile, enabled);
});

define({
  farmTravelSuppressesAuto, effectiveGameAuto, accountFollowsPartyLeader, refreshPartyAutoDesired,
  ensureAutoControlController, autoDebugLog, applyGameAutoPreference,
});
