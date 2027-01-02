// Farm mode: walk back to the farm spot, channels, presets, settings.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { randomUUID } = require('node:crypto');
const { normalizeFarmPoint } = require('./farm-point-data.cjs');
const { normalizeBuffPresets, applyBuffPreset } = require('./buff-presets.cjs');
const { ACCOUNT_FARM_POINT_ID, normalizeSharedFarmPresets, applyFarmPreset } = require('./farm-presets-store.cjs');
const { executeDashboardFarmCommand } = require('./dashboard-farm-command.cjs');
const { normalizeBuffConfig } = require('./buff-controller.cjs');
const { createAutoFarmController } = require('./auto-farm-controller.cjs');
const { gameAutoDesired } = require('./game-auto-preferences.cjs');
const { normalizeDashboardData } = require('./dashboard-data.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');
// Accounts whose one-time walk just arrived and is being stopped.
const oneShotArriving = new Set();

// Stuck-dead watchdog (2026-12-17): characters lay dead for hours when town revive never went through.
// Dead for 3 min with farm on -> reload the game page once (farm restarts by itself) and tell Telegram.
const FARM_DEAD_PHASES = new Set(['WAITING_DEAD', 'DEATH_DETECTED', 'WAITING_FOR_TOWN_REVIVE', 'WAITING_FOR_REVIVE_READBACK', 'RETURNING_TO_TOWN', 'RECOVERING']);
const FARM_STUCK_DEAD_MS = 3 * 60_000;
function watchFarmStuckDead(profile, status) {
  if (!status.enabled || !FARM_DEAD_PHASES.has(status.phase)) { appState.farmDeadSince.delete(profile.id); return; }
  if (!appState.farmDeadSince.has(profile.id)) { appState.farmDeadSince.set(profile.id, Date.now()); return; }
  if (Date.now() - appState.farmDeadSince.get(profile.id) < FARM_STUCK_DEAD_MS) return;
  appState.farmDeadSince.set(profile.id, Date.now());
  const name = profile.automation?.characterName || profile.name || profile.id;
  const lastReload = appState.farmStuckReloadAt.get(profile.id) || 0;
  if (Date.now() - lastReload < 15 * 60_000) {
    core.recordEvent(profile, 'error', 'ตายค้างเกิน 3 นาทีอีกครั้งหลังรีเฟรช · รอให้กดเกิดเอง');
    void core.sendTelegramMessage(`⚠️ ${name} ตายค้างเกิน 3 นาที (รีเฟรชไปแล้วไม่หาย) · ${status.phase} ${status.error || ''}`).catch(() => {});
    return;
  }
  appState.farmStuckReloadAt.set(profile.id, Date.now());
  core.recordEvent(profile, 'warning', `ตายค้างเกิน 3 นาที (${status.phase} ${status.error || ''}) · รีเฟรชหน้าเกม 1 ครั้ง`);
  core.autoDebugLog(profile, 'farm', `stuck dead ${status.phase} ${status.error || ''} -> reload page`);
  void core.sendTelegramMessage(`⚠️ ${name} ตายค้างเกิน 3 นาที · รีเฟรชหน้าเกมแล้ว · ${status.phase} ${status.error || ''}`).catch(() => {});
  const view = appState.gameViews.get(profile.id);
  if (view && !view.webContents.isDestroyed()) {
    if (!appState.dashboardFarmOneShot.has(profile.id)) appState.farmResumeAfterReload.add(profile.id);
    view.webContents.reload();
  }
}
function sameFarmSpot(a, b) {
  if (!a || !b) return false;
  const mapA = String(a.mapKey || '').trim().toLocaleLowerCase(); const mapB = String(b.mapKey || '').trim().toLocaleLowerCase();
  return Boolean(mapA) && mapA === mapB && Math.floor(Number(a.x)) === Math.floor(Number(b.x)) && Math.floor(Number(a.y)) === Math.floor(Number(b.y));
}
function chooseFarmChannel(profile, current) {
  if (current.channelType !== 'normal') { appState.farmChannelClaims.delete(profile.id); return null; }
  const used = new Set();
  for (const other of appState.profiles) {
    if (other.id === profile.id || !core.sameFarmSpot(other.automation?.farmPoint, current.point)) continue;
    const snapshot = appState.autoFarmControllers.get(other.id)?.snapshot();
    if (!snapshot?.enabled) { appState.farmChannelClaims.delete(other.id); continue; }
    const claim = appState.farmChannelClaims.get(other.id);
    const channel = claim ?? (snapshot.channelType === 'normal' ? snapshot.channel : null);
    if (Number.isSafeInteger(channel)) used.add(channel);
  }
  const avoid = appState.pkAvoidChannels.get(profile.id);
  if (avoid && avoid.until <= Date.now()) appState.pkAvoidChannels.delete(profile.id);
  // Only a death in a normal channel blocks that normal channel; PK channel N is not normal channel N.
  else if (avoid && Number.isSafeInteger(avoid.channel) && (avoid.channelType || 'normal') === 'normal') used.add(avoid.channel);
  if (!used.has(current.channel)) { appState.farmChannelClaims.set(profile.id, current.channel); return null; }
  // Least crowded free channel first (player counts from the game's channel list), then lowest number.
  const online = Array.isArray(current.channelOnline) ? current.channelOnline : [];
  const count = online.length || Math.max(current.channel, ...used) + 1;
  const candidates = [];
  for (let channel = 1; channel <= count; channel += 1) {
    if (used.has(channel) || channel === current.channel) continue;
    const players = Number(online[channel - 1]);
    candidates.push({ channel, players: Number.isFinite(players) ? players : Number.POSITIVE_INFINITY });
  }
  candidates.sort((a, b) => a.players - b.players || a.channel - b.channel);
  if (!candidates.length) return null;
  appState.farmChannelClaims.set(profile.id, candidates[0].channel);
  return { channel: candidates[0].channel, channelType: 'normal' };
}
function ensureAutoFarmController(profile) {
  if (appState.autoFarmControllers.has(profile.id)) return appState.autoFarmControllers.get(profile.id);
  const controller = createAutoFarmController({
    chooseChannel: async (current) => core.chooseFarmChannel(profile, current),
    onWalkAuto: async (on) => {
      // On the farm map: let Auto fight while walking to the spot; crossing maps: hold it off again.
      if (on) appState.farmTravelAutoSuppressed.delete(profile.id); else appState.farmTravelAutoSuppressed.add(profile.id);
      // Walking on the farm map: the game drops Auto when the walk command lands; re-forcing it would stop the walk.
      // Hold re-enabling until the walk ends (onTraveling(false) releases it and switches Auto back on).
      appState.autoControlControllers.get(profile.id)?.setHeld(on);
      appState.autoControlControllers.get(profile.id)?.setDesired(core.effectiveGameAuto(profile));
      core.autoDebugLog(profile, 'farm', `walk Auto ${on ? 'on (farm map), auto re-enable held while walking' : 'held off'}`);
      const view = appState.gameViews.get(profile.id);
      if (gameAutoDesired(profile) && !appState.worldBossTransactions.has(profile.id) && view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
        await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch(() => {});
      }
    },
    onTraveling: async (traveling) => {
      if (traveling && !appState.farmTravelAccessLeases.has(profile.id)) {
        const access = await core.acquireDashboardGameAccess(profile, `farm-travel:${randomUUID()}`);
        if (!access.success) throw new Error(access.reason || 'game-access-failed');
        appState.farmTravelAccessLeases.set(profile.id, access);
      }
      if (traveling && !appState.farmTravelAutoSuppressed.has(profile.id)) {
        appState.farmTravelAutoSuppressed.add(profile.id);
        appState.autoControlControllers.get(profile.id)?.setDesired(core.effectiveGameAuto(profile));
        // Turn Auto off right away (not on the next Auto-sync tick) so the walk is not interrupted.
        const view = appState.gameViews.get(profile.id);
        if (gameAutoDesired(profile) && !appState.worldBossTransactions.has(profile.id) && view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
          await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch(() => {});
        }
      }
      if (!traveling && appState.autoControlControllers.get(profile.id)?.snapshot()?.held) {
        // Walk ended: release the hold; setHeld reconciles at once, so Auto comes back on now.
        appState.autoControlControllers.get(profile.id).setHeld(false);
        core.autoDebugLog(profile, 'farm', 'walk ended, auto re-enable hold released');
      }
      if (!traveling && appState.farmTravelAutoSuppressed.has(profile.id)) {
        appState.farmTravelAutoSuppressed.delete(profile.id);
        appState.autoControlControllers.get(profile.id)?.setDesired(core.effectiveGameAuto(profile));
        // Arrived (or stopped): switch Auto back on right away instead of waiting for the Auto-sync loop,
        // otherwise the character can stand at the farm spot without fighting back and die.
        const view = appState.gameViews.get(profile.id);
        if (gameAutoDesired(profile) && !appState.worldBossTransactions.has(profile.id) && view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
          await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch(() => {});
        }
      }
      if (!traveling && appState.farmTravelAccessLeases.has(profile.id)) {
        const access = appState.farmTravelAccessLeases.get(profile.id);
        appState.farmTravelAccessLeases.delete(profile.id);
        // Do not throw here: this fails whenever the page is reloading, and a throw used to leave the farm
        // stuck in "stopping" or kill its loop. Dashboard maintenance puts Save Mode back later.
        const result = await access.release().catch((error) => ({ success: false, reason: error?.message }));
        if (!result.success) core.recordEvent(profile, 'warning', `คืน Save Mode หลังเดินกลับจุดฟามไม่สำเร็จ (จะคืนให้ภายหลัง) · ${result.reason || 'save-mode-restore-failed'}`);
      }
      if (!appState.worldBossTransactions.has(profile.id)) await core.ensureFarmEffectsController(profile).setTraveling(traveling);
    },
    request: async (request) => {
      if ((appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id)) && request.action !== 'farmStop') throw new Error('world-boss-transaction-active');
      const view = appState.gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = appState.pageGenerations.get(profile.id) || 0;
      const result = request.action === 'farmUnlockScreenSaver'
        ? await core.unlockScreenSaverWithDebugger(profile)
        : await core.evaluateBridgeRequest(view.webContents.debugger, request, 12000);
      if ((appState.pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      if (!result?.success) throw new Error(result?.reason || 'game-command-failed');
      return result;
    },
    report: (status) => {
      core.autoDebugLog(profile, 'farm', `${status.enabled ? 'on' : 'off'} ${status.phase} ${status.error || ''} @${status.position || '-'} target=${profile.automation?.farmPoint ? `${profile.automation.farmPoint.mapKey} ${profile.automation.farmPoint.x},${profile.automation.farmPoint.y}` : '-'}`);
      const live = appState.accountStates.get(profile.id) || {};
      live.autoFarm = status;
      appState.accountStates.set(profile.id, live);
      core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
      const commandAccess = appState.dashboardFarmAccessLeases.get(profile.id);
      if (commandAccess && (status.phase === 'AT_FARM' || status.phase === 'AT_FARM_CHANNEL_MISMATCH' || status.phase === 'ERROR' || status.phase === 'RECOVERING' || status.enabled === false)) {
        appState.dashboardFarmAccessLeases.delete(profile.id);
        void commandAccess.release().then((released) => {
          if (!released.success) {
            appState.dashboardAccessStates.set(profile.id, { accountId: profile.id, phase: 'error', error: released.reason || 'save-mode-restore-failed' });
            core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
          }
        });
      }
      core.watchFarmStuckDead(profile, status);
      if (appState.dashboardFarmOneShot.has(profile.id)) {
        if (status.phase === 'AT_FARM' && oneShotArriving.has(profile.id)) {
          // already stopping after arrival
        } else if (status.phase === 'AT_FARM') {
          // Keep the one-shot mark until the walk has stopped, so the farm-point toggle never shows as on.
          oneShotArriving.add(profile.id);
          core.autoDebugLog(profile, 'farm', 'one-shot walk arrived: stopping walk-back, Auto on');
          setTimeout(() => {
            void (async () => {
              try { await appState.autoFarmControllers.get(profile.id)?.stop(); }
              finally { appState.dashboardFarmOneShot.delete(profile.id); oneShotArriving.delete(profile.id); }
              const autoResult = await core.applyGameAutoPreference(profile, true);
              core.autoDebugLog(profile, 'farm', `one-shot Auto on: ${autoResult.reason}`);
              if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
            })().catch((error) => core.autoDebugLog(profile, 'farm', `one-shot stop failed: ${error.message}`));
          }, 0);
        } else if (status.phase === 'RECOVERING') {
          // A one-time walk that failed ends here instead of retrying forever.
          appState.dashboardFarmOneShot.delete(profile.id);
          setTimeout(() => { void appState.autoFarmControllers.get(profile.id)?.stop(); }, 0);
        } else if (status.phase === 'ERROR' || status.enabled === false) appState.dashboardFarmOneShot.delete(profile.id);
      }
      if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
    },
  });
  appState.autoFarmControllers.set(profile.id, controller);
  return controller;
}
function rearmFarmEffects(profile) {
  const farmConfig = profile.automation?.farmConfig || {};
  const controller = appState.farmEffectsControllers.get(profile.id)
    || (farmConfig.dashEnabled === true || farmConfig.canvasDisabled === true ? core.ensureFarmEffectsController(profile) : null);
  if (!controller || controller.snapshot().pageReady) return;
  const view = appState.gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !core.isAllowedGameUrl(view.webContents.getURL())
    || !appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return;
  if (Date.now() - (appState.farmEffectsRearmAt.get(profile.id) || 0) < 3000) return;
  appState.farmEffectsRearmAt.set(profile.id, Date.now());
  core.recordEvent(profile, 'info', 'Farm effects: หน้าเกมพร้อมแล้ว เริ่ม Auto Dash/Canvas ใหม่');
  void controller.pageAvailable().catch(() => {});
}
// The storage read at login goes before the farm walk: once the walk starts, storage has to wait until it arrives.
// Held for at most 20 s after entering the game, so a storage read that keeps failing never stops the farm.
const FARM_WAITS_FOR_STORAGE_MS = 20_000;
function farmWaitsForLoginStorage(profile) {
  if (appState.dashboardStorageRefreshGeneration.get(profile.id) !== (appState.pageGenerations.get(profile.id) || 0)) return true; // not in game yet
  return appState.dashboardMaintenance?.isLoginPending(profile.id) === true
    && Date.now() - (appState.dashboardStorageLoginAt.get(profile.id) || 0) < FARM_WAITS_FOR_STORAGE_MS;
}
function resumeFarmAfterReload(profile) {
  if (!appState.farmResumeAfterReload.has(profile.id)) return;
  const view = appState.gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !core.isAllowedGameUrl(view.webContents.getURL())
    || !appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return;
  if (core.farmWaitsForLoginStorage(profile)) return;
  appState.farmResumeAfterReload.delete(profile.id);
  const controller = appState.autoFarmControllers.get(profile.id);
  if (!controller || controller.snapshot().enabled || !profile.automation?.farmPoint) return;
  if (appState.worldBossTransactions.has(profile.id) || core.accountInDungeon(profile.id) || core.accountFollowsPartyLeader(profile.id)) return;
  const started = controller.start(profile.automation.farmPoint, profile.automation.farmConfig || {});
  // The stop from the reload may still be finishing: try again on the next 1 s round instead of giving up.
  if (started.reason === 'auto-farm-stopping') { appState.farmResumeAfterReload.add(profile.id); return; }
  core.recordEvent(profile, started.success ? 'info' : 'warning', `หน้าเกมโหลดใหม่: เปิดโหมดกลับจุดฟามต่อ · ${started.reason}`);
}
handle('accounts:dashboard-farm-meter-reset', async (event, accountId) => {
  if (event.sender !== appState.windowRef?.webContents) return { accountId, success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof accountId !== 'string' || !accountId) return { accountId, success: false, reason: 'account-unavailable' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  // Junk counting restarts from 0 on every reset press, even when the game's own meter cannot be found or reset.
  if (profile?.characterName) appState.junkLoot?.resetSession(profile.characterName);
  const view = appState.gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
    || !core.isAllowedGameUrl(view.webContents.getURL())) return { accountId, success: false, reason: 'game-page-not-ready' };
  if (appState.dashboardFarmMeterResetInFlight.has(accountId)) return { accountId, success: false, reason: 'farm-meter-reset-in-progress' };
  appState.dashboardFarmMeterResetInFlight.add(accountId);
  try {
    await core.ensurePageBridge(profile, view.webContents);
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'resetFarmMeter' }, 5000);
    if (result?.success && result.state) {
      const current = appState.dashboardData.get(accountId);
      if (current) {
        const data = normalizeDashboardData({ ...current, farmMeter: result.state, sampledAt: new Date().toISOString() });
        if (data) {
          appState.dashboardData.set(accountId, data);
          core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile, { data }));
        }
      }
    }
    return { accountId, ...result };
  } catch (error) {
    return { accountId, success: false, reason: error?.message || 'farm-meter-reset-failed' };
  } finally {
    appState.dashboardFarmMeterResetInFlight.delete(accountId);
    void core.pollDashboardProfile(profile);
  }
});
handle('accounts:dashboard-farm-preset', async (event, accountId, presetId) => {
  if (!appState.windowRef || event.sender !== appState.windowRef.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof accountId !== 'string' || typeof presetId !== 'string') return { success: false, reason: 'invalid-farm-preset-selection' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  if (presetId && presetId !== ACCOUNT_FARM_POINT_ID && !appState.sharedFarmPresets.some((item) => item.id === presetId)) return { success: false, reason: 'farm-preset-not-found' };
  const previousPresetId = profile.dashboardFarmPresetId || '';
  const generation = (appState.dashboardFarmPresetSaveGenerations.get(accountId) || 0) + 1;
  appState.dashboardFarmPresetSaveGenerations.set(accountId, generation);
  if (presetId) profile.dashboardFarmPresetId = presetId;
  else delete profile.dashboardFarmPresetId;
  try {
    await core.saveProfiles();
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { success: true, dashboardFarmPresetId: presetId };
  } catch (error) {
    if (appState.dashboardFarmPresetSaveGenerations.get(accountId) === generation && (profile.dashboardFarmPresetId || '') === presetId) {
      if (previousPresetId) profile.dashboardFarmPresetId = previousPresetId;
      else delete profile.dashboardFarmPresetId;
    }
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { success: false, reason: 'farm-preset-selection-save-failed', message: error.message || 'Could not save farm preset selection', dashboardFarmPresetId: profile.dashboardFarmPresetId || '' };
  }
});
handle('automation:settings', async (event, accountId, patch = {}) => {
    core.assertDrawerAccountRequest(event, accountId);
    const profile = appState.profiles.find((item) => item.id === accountId);
    if (!profile) return { accountId, action: 'saveAutomationSettings', phase: 'validate', success: false, reason: 'account-unavailable', timestamp: new Date().toISOString() };
    if (appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) return { accountId, action: 'saveAutomationSettings', phase: 'preflight', success: false, reason: 'world-boss-transaction-active', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    if (appState.dashboardFarmCommandInFlight.has(accountId)) return { accountId, action: 'saveAutomationSettings', phase: 'preflight', success: false, reason: 'dashboard-command-in-progress', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    try {
    const nextAutomation = { ...(profile.automation || {}) };
    if (Object.hasOwn(patch, 'applyFarmPresetId')) {
      if (Object.keys(patch).some((key) => key !== 'applyFarmPresetId')) throw new Error('farm-preset-apply-conflict');
      Object.assign(nextAutomation, applyFarmPreset(nextAutomation, appState.sharedFarmPresets, patch.applyFarmPresetId));
    }
    if (Object.hasOwn(patch, 'applyBuffPresetId')) {
      if (Object.keys(patch).some((key) => key !== 'applyBuffPresetId')) throw new Error('buff-preset-apply-conflict');
      const applied = await applyBuffPreset(nextAutomation, patch.applyBuffPresetId, normalizeFarmPoint);
      nextAutomation.buffPoint = applied.buffPoint;
      nextAutomation.buffConfig = normalizeBuffConfig(applied.buffConfig);
    }
    if (patch.buffConfig && typeof patch.buffConfig === 'object') nextAutomation.buffConfig = normalizeBuffConfig({ ...(nextAutomation.buffConfig || {}), ...patch.buffConfig });
    if (Object.hasOwn(patch, 'buffPoint')) {
      nextAutomation.buffPoint = patch.buffPoint === null
        ? null
        : await normalizeFarmPoint(patch.buffPoint, patch.buffPoint?.source === 'game-read' ? 'game-read' : 'manual');
    }
    if (Object.hasOwn(patch, 'buffPresets')) nextAutomation.buffPresets = await normalizeBuffPresets(patch.buffPresets, normalizeFarmPoint);
    if (patch.farmConfig && typeof patch.farmConfig === 'object') {
      const input = patch.farmConfig;
      const radius = Number(input.rangeRadius ?? nextAutomation.farmConfig?.rangeRadius ?? 300);
      if (!Number.isSafeInteger(radius) || radius < 50 || radius > 2000 || radius % 10 !== 0) throw new Error('farm-radius-invalid');
      nextAutomation.farmConfig = { ...(nextAutomation.farmConfig || {}), ...input, rangeEnabled: input.rangeEnabled === true, rangeRadius: radius };
    }
    if (Array.isArray(patch.farmPresets)) {
      if (patch.farmPresets.length > 500) throw new Error('too-many-farm-presets');
      const nextSharedFarmPresets = await normalizeSharedFarmPresets(patch.farmPresets, normalizeFarmPoint, { strict: true });
      await core.saveSharedFarmPresets(nextSharedFarmPresets);
      appState.sharedFarmPresets = nextSharedFarmPresets;
    }
    profile.automation = nextAutomation;
    if (Object.hasOwn(patch, 'applyFarmPresetId')) await appState.autoFarmControllers.get(accountId)?.update(nextAutomation.farmPoint, nextAutomation.farmConfig || {});
    await core.saveProfiles();
    if (patch.farmConfig || Object.hasOwn(patch, 'applyFarmPresetId')) {
      await core.ensureFarmEffectsController(profile).configure(profile.automation?.farmConfig || {});
      appState.autoFarmControllers.get(accountId)?.updateConfig(profile.automation?.farmConfig || {});
    }
    const result = { accountId, action: 'saveAutomationSettings', phase: 'persist', success: true, reason: 'settings-saved', buffPointDeferred: (Object.hasOwn(patch, 'buffPoint') || Object.hasOwn(patch, 'applyBuffPresetId')) && appState.buffControllers.get(accountId)?.snapshot()?.enabled === true, timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(accountId, profile));
    if (Array.isArray(patch.farmPresets)) {
      for (const item of appState.profiles) {
        core.send('accounts:dashboard', core.dashboardAccountSnapshot(item));
      }
    }
    return result;
    } catch (error) {
      return { accountId, action: 'saveAutomationSettings', phase: 'validate', success: false, reason: error.message || 'settings-invalid', timestamp: new Date().toISOString() };
    }
});
handle('accounts:dashboard-farm', async (event, accountId, presetId, source = '') => {
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!appState.windowRef || event.sender !== appState.windowRef.webContents) return { accountId, action: 'dashboardFarmCommand', success: false, reason: 'unauthorized-dashboard-command' };
  if (!profile) return { accountId, action: 'dashboardFarmCommand', success: false, reason: 'account-unavailable' };
  const respond = (result) => {
    if (source === 'farm-shortcut') core.recordEvent(profile, result.success ? 'info' : 'warning', `Farm shortcut: commandPreset · ${result.reason || (result.success ? 'command-started' : 'command-failed')}`);
    return result;
  };
  if (source === 'farm-shortcut' && (accountId !== appState.visibleAccountId || !profile.dashboardFarmPresetId || presetId !== profile.dashboardFarmPresetId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'dashboard-farm-preset-selection-changed' });
  if (appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'world-boss-transaction-active' });
  if (presetId === ACCOUNT_FARM_POINT_ID) {
    if (!profile.automation?.farmPoint) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'account-farm-point-missing' });
  } else if (!appState.sharedFarmPresets.some((item) => item.id === presetId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'farm-preset-not-found' });
  if (core.accountFollowsPartyLeader(accountId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'party-sync-member-follows-leader' });
  if (core.accountInDungeon(accountId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'in-dungeon' });
  if (appState.dashboardFarmPreflightInFlight.has(accountId) || appState.dashboardFarmCommandInFlight.has(accountId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'dashboard-command-in-progress' });
  appState.dashboardFarmPreflightInFlight.add(accountId);
  const access = await core.acquireDashboardGameAccess(profile, `dashboard-farm:${randomUUID()}`);
  if (!access.success) {
    appState.dashboardFarmPreflightInFlight.delete(accountId);
    return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: access.reason || 'game-page-not-ready' });
  }
  const previousDashboardLease = appState.dashboardFarmAccessLeases.get(accountId);
  if (previousDashboardLease) await previousDashboardLease.release();
  appState.dashboardFarmAccessLeases.set(accountId, access);
  const farmState = profile ? appState.autoFarmControllers.get(profile.id)?.snapshot() : null;
  const buffState = profile ? appState.buffControllers.get(profile.id)?.snapshot() : null;
  let result;
  try {
    result = await executeDashboardFarmCommand({
      sender: event.sender,
      mainWindowWebContents: appState.windowRef?.webContents,
      profiles: appState.profiles,
      presets: appState.sharedFarmPresets,
      accountId,
      presetId,
      inFlight: appState.dashboardFarmCommandInFlight,
      gameReady: true,
      maintenanceActive: false,
      buffActive: Boolean(buffState?.enabled || buffState?.stopping),
      farmStopping: farmState?.stopping === true,
      farmRunning: farmState?.enabled === true,
      persist: async (target, automation) => { target.automation = automation; await core.saveProfiles(); },
      execute: async (target, automation, wasRunning, previousAutomation) => {
        const controller = core.ensureAutoFarmController(target);
        const started = wasRunning
          ? await controller.update(automation.farmPoint, automation.farmConfig || {})
          : controller.start(automation.farmPoint, automation.farmConfig || {});
        if (!started.success) {
          if (wasRunning && previousAutomation.farmPoint) {
            const current = controller.snapshot();
            if (current.enabled) await controller.update(previousAutomation.farmPoint, previousAutomation.farmConfig || {});
            else controller.start(previousAutomation.farmPoint, previousAutomation.farmConfig || {});
          }
          return started;
        }
        try { await core.ensureFarmEffectsController(target).configure(automation.farmConfig || {}); }
        catch (error) {
          await controller.stop();
          if (wasRunning && previousAutomation.farmPoint) controller.start(previousAutomation.farmPoint, previousAutomation.farmConfig || {});
          throw error;
        }
        if (wasRunning) appState.dashboardFarmOneShot.delete(target.id); else appState.dashboardFarmOneShot.add(target.id);
        return { success: true, autoFarm: controller.snapshot() };
      },
    });
  } catch (error) {
    result = { success: false, reason: error.message || 'dashboard-farm-command-failed' };
  } finally {
    appState.dashboardFarmPreflightInFlight.delete(accountId);
  }
  if (result.success) {
    const liveFarm = appState.autoFarmControllers.get(accountId)?.snapshot();
    if (!liveFarm?.enabled || ['AT_FARM', 'AT_FARM_CHANNEL_MISMATCH'].includes(liveFarm.phase)) {
      appState.dashboardFarmAccessLeases.delete(accountId);
      const released = await access.release();
      if (!released.success) result = { success: false, reason: released.reason || 'save-mode-restore-failed', accessRestored: false };
    }
  } else {
    if (appState.dashboardFarmAccessLeases.get(accountId) === access) appState.dashboardFarmAccessLeases.delete(accountId);
    const released = await access.release();
    if (!released.success) result = { ...result, accessRestoreError: released.reason || 'save-mode-restore-failed' };
  }
  if (result.success && profile) {
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
  }
  appState.dashboardMaintenance?.reconcile();
  return respond({ accountId, action: 'dashboardFarmCommand', timestamp: new Date().toISOString(), ...result });
});
// Drawer button "เดินไปจุดฟาร์มครั้งเดียว": walk once to this account's saved farm point, then stop and switch Auto on.
handle('automation:walk-to-farm-once', async (event, accountId) => {
  core.assertDrawerAccountRequest(event, accountId);
  const profile = appState.profiles.find((item) => item.id === accountId);
  const fail = (reason) => ({ accountId, action: 'walkToFarmOnce', success: false, reason, timestamp: new Date().toISOString(), ...(profile ? core.emptyAutomationSnapshot(accountId, profile) : {}) });
  if (!profile) return fail('account-unavailable');
  if (!profile.automation?.farmPoint) return fail('farm-point-not-saved');
  if (appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) return fail('world-boss-transaction-active');
  if (core.accountInDungeon(accountId)) return fail('in-dungeon');
  if (core.accountFollowsPartyLeader(accountId)) return fail('party-sync-member-follows-leader');
  if (appState.dashboardFarmCommandInFlight.has(accountId)) return fail('dashboard-command-in-progress');
  if (appState.buffControllers.get(accountId)?.snapshot()?.enabled) return fail('buff-controller-active');
  const controller = core.ensureAutoFarmController(profile);
  const live = controller.snapshot();
  if (live.stopping) return fail('auto-farm-stopping');
  if (live.enabled) return fail(appState.dashboardFarmOneShot.has(accountId) ? 'farm-walk-already-running' : 'farm-mode-already-on');
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return fail('game-page-not-ready');
  appState.dashboardFarmOneShot.add(accountId);
  const started = controller.start(profile.automation.farmPoint, profile.automation.farmConfig || {});
  if (!started.success) { appState.dashboardFarmOneShot.delete(accountId); return fail(started.reason); }
  core.autoDebugLog(profile, 'farm', 'one-shot walk started from drawer');
  core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
  return { accountId, action: 'walkToFarmOnce', success: true, reason: 'farm-walk-started', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
});
handle('automation:toggle', async (event, accountId, feature, enabled, rawConfig = {}) => {
  core.assertDrawerAccountRequest(event, accountId);
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { accountId, action: 'toggleAutomation', phase: 'validate', success: false, reason: 'account-unavailable', timestamp: new Date().toISOString() };
  if ((appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) && feature !== 'world-boss') return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'world-boss-transaction-active', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  if (appState.dashboardFarmCommandInFlight.has(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'dashboard-command-in-progress', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  if (feature === 'world-boss') {
    const result = await core.setWorldBossEnabled(profile, enabled === true);
    return { accountId, action: 'toggleAutomation', phase: enabled ? 'start' : 'stop', timestamp: new Date().toISOString(), ...result, ...core.emptyAutomationSnapshot(accountId, profile) };
  }
  if (feature === 'auto-farm') {
    const controller = core.ensureAutoFarmController(profile);
    if (enabled !== true) {
      appState.farmResumeAfterReload.delete(accountId);
      const stopped = await controller.stop();
      core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(accountId, profile));
      return { accountId, action: 'toggleAutomation', phase: 'stop', ...stopped, timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    }
    if (appState.dashboardMaintenance?.isRunning(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'dashboard-maintenance-active', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    if (appState.buffControllers.get(accountId)?.snapshot()?.enabled) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'buff-controller-active', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    if (core.accountFollowsPartyLeader(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'party-sync-member-follows-leader', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    if (core.accountInDungeon(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'in-dungeon', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    appState.dashboardFarmOneShot.delete(accountId);
    const started = controller.start(profile.automation?.farmPoint || null, profile.automation?.farmConfig || {});
    if (!started.success) return { accountId, action: 'toggleAutomation', phase: 'preflight', ...started, timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
    return { accountId, action: 'toggleAutomation', phase: 'start', ...started, timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  }
  if (feature !== 'buff') return { accountId, action: 'toggleAutomation', phase: 'dispatch', success: false, reason: 'unknown-feature', timestamp: new Date().toISOString() };
  if (enabled === true && profile.automation?.pkWatch?.enabled === true) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'pk-controller-active', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  if (enabled === true) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'game-auto-policy-managed', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  if (enabled === true && appState.dashboardMaintenance?.isRunning(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'dashboard-maintenance-active', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  if (enabled === true && ['enabled', 'stopping'].some((key) => appState.autoFarmControllers.get(accountId)?.snapshot()?.[key])) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'auto-farm-controller-active', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  const controller = core.ensureBuffController(profile);
  if (enabled !== true) {
    controller.stop();
    appState.buffPointSessionBaselines.delete(accountId);
    core.appendBuffLog(accountId, { phase: 'OFF', message: 'Buff stopped' });
    return { accountId, action: 'toggleAutomation', phase: 'stop', success: true, reason: 'buff-stopped', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  }
  const config = normalizeBuffConfig({ ...(profile.automation?.buffConfig || {}), ...rawConfig, farmPoint: profile.automation?.buffPoint || null });
  profile.automation = { ...(profile.automation || {}), buffConfig: Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'farmPoint')) };
  await core.saveProfiles();
  if (['enabled', 'stopping'].some((key) => appState.autoFarmControllers.get(accountId)?.snapshot()?.[key])) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'auto-farm-controller-active', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  const started = controller.start(config);
  if (!started.success) {
    core.appendBuffLog(accountId, { phase: started.reason === 'farm-point-not-saved' ? 'CHECK_AREA' : 'ERROR', level: 'error', message: started.reason });
    return { accountId, action: 'toggleAutomation', phase: started.reason === 'farm-point-not-saved' ? 'preflight' : 'start', success: false, reason: started.reason, timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
  }
  const runningBuff = controller.snapshot();
  appState.buffPointSessionBaselines.set(accountId, { generation: runningBuff.generation, signature: core.buffPointSignature(profile.automation?.buffPoint) });
  core.appendBuffLog(accountId, { phase: 'STARTING', message: 'Buff controller started' });
  return { accountId, action: 'toggleAutomation', phase: 'start', success: true, reason: 'buff-started', timestamp: new Date().toISOString(), ...core.emptyAutomationSnapshot(accountId, profile) };
});

define({
  watchFarmStuckDead, sameFarmSpot, chooseFarmChannel, ensureAutoFarmController, rearmFarmEffects,
  farmWaitsForLoginStorage, resumeFarmAfterReload,
});
