// Gives memory back when the Mac is short of it: closes the largest idle game page, opens it again in the background and
// lets the character go on. One account at a time; never the one on screen, in a dungeon, in World Boss or selling.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { core, appState, define } = require('./main-core.cjs');
const { realMemoryMb } = require('./real-memory.cjs');
const { returnCandidates, readPressureLevel, PRESSURE_WARNING, PRESSURE_SAMPLES } = require('./ram-return.cjs');

const log = (profile, message) => {
  console.info(`[App Lumivara] RAM return: ${core.statsName(profile)} ${message}`);
  core.autoDebugLog(profile, 'ram-return', `${message} (${new Date().toISOString()})`);
};
// '' when the page may be closed now, otherwise why not.
function ramReturnBusy(profile) {
  const id = profile.id;
  const view = appState.gameViews.get(id);
  if (profile.gameOff || !view || view.webContents.isDestroyed() || view.webContents.isCrashed()) return 'no-page';
  if (view.webContents.isLoadingMainFrame() || !appState.pageBridgeLifecycles.has(id) || !view.webContents.debugger.isAttached()) return 'loading';
  if (appState.visibleAccountId === id || (!appState.dashboardIsOpen && appState.dashboardSelectedAccountId === id)) return 'on-screen';
  if (appState.gameSwitchInFlight.has(id)) return 'switching';
  if (core.accountInDungeon(id)) return 'dungeon';
  if (appState.marketSearchInFlight.has(id)) return 'market';
  if (appState.partySync?.isSynced(id) || (appState.partySyncViewOpen && appState.partySyncConfig.members.includes(id))) return 'party';
  if (core.dashboardAutomationBusy(id, 'mode-sync')) return 'automation'; // World Boss, buffs, walking, a held unlock
  if (core.dailyTaskEligibility(profile).eligible !== true) return 'task';
  if (appState.settingsInFlight.has(id) || appState.passiveInFlight.has(id) || appState.dashboardMaintenance?.isRunning(id)) return 'task';
  // Without these the character could not get back to farming by itself.
  if (!Number.isSafeInteger(profile.lastManualCharacterIndex)) return 'no-saved-character';
  if (!core.effectiveGameAuto(profile)) return 'auto-off';
  return '';
}
async function ramReturnRun(profile, mb) {
  const id = profile.id;
  const epoch = appState.resetEpoch;
  const startedAt = Date.now();
  appState.ramReturnLastAt = startedAt;
  appState.ramReturnLastByAccount.set(id, startedAt);
  log(profile, `closing at ${Math.round(mb)} MB`);
  // While the page closes, a click on its tab must not open a second page and the on/off switch must wait.
  appState.ramReturnClosing.add(id);
  appState.gameSwitchInFlight.add(id);
  try {
    const closing = core.closeAccountGame(profile, 'ปิดหน้าเกมเพื่อคืนแรม กำลังเปิดใหม่ให้เอง');
    appState.resetEntryAccounts.add(id); // after closeAccountGame cleared it: also makes an app reset reopen this account
    await closing;
  } finally {
    appState.ramReturnClosing.delete(id);
    appState.gameSwitchInFlight.delete(id);
  }
  if (appState.resetEpoch !== epoch || !appState.profiles.includes(profile) || profile.gameOff) return { success: false, reason: 'cancelled' };
  const view = core.ensureGameView(profile, 'เปิดหน้าเกมใหม่หลังคืนแรม');
  if (!view) return { success: false, reason: 'page-not-opened' };
  appState.dashboardMaintenance?.reconcile();
  core.send('accounts:layout-request', null); // shows the new page if its tab was picked meanwhile
  // Once the user picks this tab, the normal entry of that tab takes over.
  const isCurrent = () => appState.resetEpoch === epoch && appState.profiles.includes(profile) && !profile.gameOff
    && appState.gameViews.get(id) === view && appState.activeEntryAccountId !== id;
  const result = await core.runAccountEntryForProfile(profile, null, { background: { isCurrent } });
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  return result.reason === 'selector-awaiting-manual-choice' ? { success: false, reason: result.reason } : result;
}
// Called after every RAM sample, so the readings are fresh.
async function ramReturnTick() {
  if (appState.ramReturnBusy || appState.ramReturnPaused) return;
  appState.ramReturnBusy = true;
  let running = null;
  try {
    const level = await readPressureLevel();
    appState.ramReturnPressure = level !== null && level >= PRESSURE_WARNING ? appState.ramReturnPressure + 1 : 0;
    if (appState.ramReturnPressure < PRESSURE_SAMPLES) return;
    if (appState.resetInProgress || appState.updateInProgress || appState.waitingForPkLeasesBeforeQuit || appState.memoryTrimInFlight || core.openSetIsOpening()) return;
    const accounts = appState.profiles.map((profile) => {
      const busy = core.ramReturnBusy(profile);
      return { id: profile.id, profile, busy, mb: busy ? null : realMemoryMb(appState.gameViews.get(profile.id).webContents.getOSProcessId()) };
    });
    for (const { profile, mb } of returnCandidates(accounts, { now: Date.now(), lastRunAt: appState.ramReturnLastAt, lastByAccount: appState.ramReturnLastByAccount })) {
      if (await core.readLiveSaveMode(profile) !== true || core.ramReturnBusy(profile)) continue; // looked at again after the wait
      if (appState.resetInProgress || appState.updateInProgress || core.openSetIsOpening()) return;
      running = profile;
      const startedAt = Date.now();
      const result = await core.ramReturnRun(profile, mb);
      if (result.success) log(profile, `back in game after ${Math.round((Date.now() - startedAt) / 1000)} s`);
      else if (result.reason === 'cancelled') log(profile, 'handed over (tab opened, switched off or app reset)');
      else throw new Error(result.reason || 'entry-failed');
      return;
    }
  } catch (error) {
    if (!running) { console.warn('[App Lumivara] RAM return check failed:', error.message); return; }
    // A character that did not get back in is not farming: do not risk the next one.
    appState.ramReturnPaused = true;
    log(running, `FAILED: ${error.message}. RAM return is off until the app restarts`);
    core.recordEvent(running, 'warning', `คืนแรมแล้วเข้าเกมกลับไม่สำเร็จ (${error.message}) กดแท็บนี้เพื่อเข้าเกม · หยุดคืนแรมอัตโนมัติจนกว่าจะเปิดแอปใหม่`);
  } finally { appState.ramReturnBusy = false; }
}

define({ ramReturnBusy, ramReturnRun, ramReturnTick });
