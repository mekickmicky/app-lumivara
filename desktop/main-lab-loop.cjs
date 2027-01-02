// Lab Loop (Clone Laboratory rounds): the drawer panel, and keeping the app's other automation off while it plays.
// The loop itself runs in the game page (lab-loop-page.cjs, made from the Lab Loop extension).
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { core, appState, handle, define } = require('./main-core.cjs');

const PAGE_TIMEOUT_MS = 5000;
// The account's game page when it can be asked now, otherwise null.
function labLoopView(accountId) {
  const view = appState.gameViews.get(accountId);
  return view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && core.isAllowedGameUrl(view.webContents.getURL()) ? view : null;
}
function askLabLoop(view, call) {
  let timer = null;
  return Promise.race([
    view.webContents.executeJavaScript(`window.__labLoop?.app ? window.__labLoop.app.${call} : null`, true),
    new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('หน้าเกมไม่ตอบสนอง')), PAGE_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
}
// True while Lab Loop plays this character: in the lab, or in Neon with leader/member on. It then counts as "in a dungeon"
// (accountInDungeon), so no Save Mode, farm walk, World Boss, Quest/Daily/Arena or RAM return takes the character away.
const labLoopBusy = (accountId) => appState.labLoopBusy.has(accountId);
function setLabLoopBusy(profile, busy) {
  if (busy) {
    if (!labLoopBusy(profile.id)) {
      appState.labLoopBusy.add(profile.id);
      core.recordEvent(profile, 'info', 'Lab Loop กำลังเล่น: แอปหยุดคุม Auto, กลับจุดฟาร์ม, PK และ World Boss ของบัญชีนี้ชั่วคราว');
    }
    // Auto belongs to Lab Loop now. Repeated each round because a page check or a stopping farm walk can undo these.
    if (core.ensureAutoControlController(profile).snapshot().phase !== 'WAITING_FOR_GAME') core.ensureAutoControlController(profile).setReady(false);
    void core.ensureFarmEffectsController(profile).setTraveling(true).catch(() => {}); // pauses the app's Auto Dash and keeps the canvas in the page
    return;
  }
  if (!appState.labLoopBusy.delete(profile.id)) return;
  core.recordEvent(profile, 'info', 'Lab Loop หยุดเล่น: แอปกลับมาคุมบัญชีนี้ตามปกติ');
  void core.ensureFarmEffectsController(profile).setTraveling(false).catch(() => {});
  const view = labLoopView(profile.id);
  if (view) void core.probeGamePage(profile, view); // gives Auto back to the app
}
async function watchLabLoop(profile) {
  const view = labLoopView(profile.id);
  if (!view) { setLabLoopBusy(profile, false); return; }
  if (appState.labLoopChecks.has(profile.id)) return;
  appState.labLoopChecks.add(profile.id);
  const generation = appState.pageGenerations.get(profile.id) || 0;
  try {
    const busy = await askLabLoop(view, 'busy()');
    if (!appState.profiles.includes(profile) || appState.gameViews.get(profile.id) !== view || (appState.pageGenerations.get(profile.id) || 0) !== generation) return;
    setLabLoopBusy(profile, busy === true && !appState.worldBossTransactions.has(profile.id));
  } catch { /* the next round asks again */ } finally { appState.labLoopChecks.delete(profile.id); }
}
handle('lab-loop:get-state', async (event, accountId) => {
  // A refresh started just before switching accounts is stale: answer nothing.
  if (event.sender !== appState.drawerView?.webContents || accountId !== appState.visibleAccountId) return null;
  const view = labLoopView(accountId);
  if (!view) return { ready: false, reason: 'page' };
  try {
    return await askLabLoop(view, 'snapshot()') || { ready: false, reason: 'old-page' };
  } catch (error) { return { ready: false, reason: 'error', message: error.message }; }
});
handle('lab-loop:change', async (event, accountId, characterId, patch) => {
  core.assertDrawerAccountRequest(event, accountId);
  const view = labLoopView(accountId);
  const values = JSON.stringify(patch ?? null);
  if (!view || typeof characterId !== 'string' || values.length > 4000) return { success: false };
  const success = await askLabLoop(view, `change(${JSON.stringify(characterId)}, ${values})`).catch(() => false) === true;
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (success && profile) void core.watchLabLoop(profile);
  return { success };
});

define({ labLoopBusy, watchLabLoop });
