const { app, BrowserWindow } = require('electron');
const { core, appState, start } = require('./main-core.cjs');

// Installed on Windows only: the browser hands a finished Google login back by starting the app again with a lumivara://
// link. That second start passes the link to the running app and closes. The Mac dev run cannot receive such links.
const oneAppOnly = app.isPackaged && process.platform === 'win32';
const isFirst = !oneAppOnly || app.requestSingleInstanceLock();
if (!isFirst) app.exit(0);
appState.loginLinksArrive = oneAppOnly;
if (oneAppOnly) app.on('second-instance', (_event, args) => { void core.takeLoginLink(args); });

// Everything the app does is in the main-*.cjs files next to this one; this file only opens and closes it.
if (isFirst) start();

app.whenReady().then(async () => {
  if (!isFirst) return;
  await core.loadProfiles();
  await core.startSync();
  core.createWindow();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) core.createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', (event) => {
  if (!appState.waitingForPkLeasesBeforeQuit && (appState.pkAccessReleases.size || appState.worldBossAccessLeases.size)) {
    event.preventDefault();
    appState.waitingForPkLeasesBeforeQuit = true;
    void Promise.all([
      ...[...appState.pkAccessReleases.keys()].map((accountId) => core.releasePkAccess(accountId)),
      ...[...appState.worldBossAccessLeases.entries()].map(async ([accountId, lease]) => { appState.worldBossAccessLeases.delete(accountId); await lease.release(); }),
    ]).finally(() => app.quit());
    return;
  }
  if (core.syncWantsQuit()) { // the last changes go to the other computer first
    event.preventDefault();
    void core.syncBeforeQuit().finally(() => app.quit());
    return;
  }
  appState.dashboardMaintenance?.stop();
  appState.dailyTasks?.stop();
  void appState.statsRecorder?.flush();
  for (const controller of appState.autoFarmControllers.values()) controller.stop();
  appState.autoFarmControllers.clear();
  for (const controller of appState.worldBossControllers.values()) controller.dispose();
  appState.worldBossControllers.clear();
  for (const controller of appState.autoControlControllers.values()) controller.dispose();
  appState.autoControlControllers.clear();
  for (const controller of appState.farmEffectsControllers.values()) void controller.dispose();
  appState.farmEffectsControllers.clear();
  for (const controller of appState.buffControllers.values()) controller.stop();
  appState.buffControllers.clear();
});
