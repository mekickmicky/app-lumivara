// Main window, drawer view, sizes and tab selection.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { BrowserWindow, WebContentsView } = require('electron');
const path = require('node:path');
const { drawerBounds } = require('./drawer-layout.cjs');
const { core, appState, handle, on, define } = require('./main-core.cjs');

const MIN_VIEW_WIDTH = 300;
const MIN_VIEW_HEIGHT = 180;
const CHARACTER_REFRESH_MS = 3000;
// HP/SP (and other account-tab info) follow the game every second, including in Save Mode.
const ACCOUNT_INFO_REFRESH_MS = 1000;
// HP/SP of accounts in the ปาร์ตี้ sync list refresh faster while that sidebar tab is shown.
const PARTY_INFO_REFRESH_MS = 250;
function watchForDrawerOutsideClicks(webContents) {
  webContents.on('before-mouse-event', (event, input) => {
    if (input?.type !== 'mouseDown' || !appState.drawerExpanded || appState.automationMouseDispatches.has(webContents)) return;
    core.sendDrawer('drawer:dismiss');
  });
}
function send(channel, payload) {
  if (appState.windowRef && !appState.windowRef.isDestroyed()) appState.windowRef.webContents.send(channel, payload);
}
function sendDrawer(channel, payload) {
  if (appState.drawerView && !appState.drawerView.webContents.isDestroyed()) appState.drawerView.webContents.send(channel, payload);
}
// Game pages are not opened at app launch (opening one logs the character in). A page is
// opened the first time its account tab is selected.
function ensureGameView(profile, message = 'เปิดหน้าเกมจากการกดแท็บ') {
  if (!profile || profile.gameOff || !appState.windowRef || appState.ramReturnClosing.has(profile.id)) return null;
  const existing = appState.gameViews.get(profile.id);
  if (existing && !existing.webContents.isDestroyed()) return existing;
  core.recordEvent(profile, 'info', message);
  core.reportProfileState(profile, 'loading', 'กำลังโหลด');
  const view = core.makeGameView(profile);
  if (appState.rendererOverlayOpen && view) view.setVisible(false);
  return view;
}
function applyViewport(viewport) {
  const { accountId, x, y, width, height } = viewport || {};
  const valid = appState.profiles.some((profile) => profile.id === accountId && !profile.gameOff)
    && [x, y, width, height].every(Number.isFinite)
    && Math.abs(x) <= 100_000 && Math.abs(y) <= 100_000
    && width >= MIN_VIEW_WIDTH && height >= MIN_VIEW_HEIGHT
    && width <= 10_000 && height <= 10_000;
  const nextVisibleId = valid ? accountId : null;
  appState.gameViewport = valid ? { x, y, width, height } : null;
  if (nextVisibleId && !appState.dashboardIsOpen) core.ensureGameView(appState.profiles.find((profile) => profile.id === nextVisibleId));
  if (nextVisibleId !== appState.visibleAccountId) {
    appState.farmMinimapPreviewAccountId = null;
    appState.farmMinimapFrames.clear();
    const previous = appState.profiles.find((profile) => profile.id === appState.visibleAccountId);
    const next = appState.profiles.find((profile) => profile.id === nextVisibleId);
    if (previous) core.recordEvent(previous, 'info', 'ซ่อนแท็บบัญชี');
    if (next) core.recordEvent(next, 'info', 'แสดงแท็บบัญชี');
    appState.visibleAccountId = nextVisibleId;
    if (!appState.dashboardIsOpen && nextVisibleId) appState.dashboardSelectedAccountId = nextVisibleId;
    appState.selectionVersion += 1;
    core.sendDrawer('drawer:state', core.drawerSnapshot());
  }
  for (const [id, view] of appState.gameViews) {
    if (view.webContents.isDestroyed()) continue;
    const selected = id === nextVisibleId;
    if (selected) {
      view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    }
    view.setVisible(selected && !appState.rendererOverlayOpen);
  }
  core.syncBackgroundCanvases();
  core.updateDrawerBounds();
}
function updateDrawerBounds() {
  if (!appState.drawerView || appState.drawerView.webContents.isDestroyed()) return;
  if (appState.pkListOverlayOpen && !appState.rendererOverlayOpen && (!appState.gameViewport || !appState.visibleAccountId) && appState.windowRef) {
    const { width, height } = appState.windowRef.getContentBounds();
    appState.drawerView.setBounds(drawerBounds({ x: 0, y: 0, width: Math.max(50, width - 50), height }, appState.drawerExpanded));
    appState.drawerView.setVisible(true);
    return;
  }
  if (!appState.gameViewport || !appState.visibleAccountId) {
    appState.drawerView.setVisible(false);
    return;
  }
  appState.drawerView.setBounds(drawerBounds(appState.gameViewport, appState.drawerExpanded));
  appState.drawerView.setVisible(!appState.rendererOverlayOpen);
}
function createDrawerView() {
  appState.drawerView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'drawer-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  appState.drawerView.setVisible(false);
  appState.drawerView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  appState.windowRef.contentView.addChildView(appState.drawerView);
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (process.env.LUMIVARA_APP_DEV === '1' && devUrl) {
    void appState.drawerView.webContents.loadURL(`${devUrl}/drawer.html`);
  } else {
    void appState.drawerView.webContents.loadFile(path.join(__dirname, 'dist', 'drawer.html'));
  }
}
function notifyAccounts() {
  core.send('accounts:list', appState.profiles.map(core.publicProfile));
}
function createWindow() {
  appState.dashboardIsOpen = true;
  appState.dashboardSelectedAccountId = null;
  appState.windowRef = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 720,
    minHeight: 600,
    backgroundColor: '#0b0f14',
    title: 'Lumivara Multi-Account',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  core.watchForDrawerOutsideClicks(appState.windowRef.webContents);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (process.env.LUMIVARA_APP_DEV === '1' && devUrl) void appState.windowRef.loadURL(devUrl);
  else void appState.windowRef.loadFile(path.join(__dirname, 'dist', 'index.html'));

  appState.windowRef.on('resize', () => core.send('accounts:layout-request', null));
  appState.windowRef.on('closed', () => {
    clearInterval(appState.characterRefreshTimer);
    appState.characterRefreshTimer = null;
    appState.dashboardMaintenance?.stop();
    appState.dashboardMaintenance = null;
    appState.windowRef = null;
    appState.drawerView = null;
    appState.visibleAccountId = null;
    appState.gameViewport = null;
    appState.drawerExpanded = false;
  });
  for (const profile of appState.profiles) {
    // Do not open (and so log in) any game page yet; ensureGameView opens it on tab select.
    appState.dashboardManagedSavers.add(profile.id);
    appState.dashboardMaintenanceDesiredSave.set(profile.id, true);
    core.reportProfileState(profile, 'offline', 'ออฟไลน์ · รอกดแท็บเพื่อเข้าเกม');
  }
  core.createDashboardMaintenance();
  core.ensureDailyTasks().start();
  appState.characterRefreshTimer = setInterval(core.refreshCharacters, CHARACTER_REFRESH_MS);
  const accountInfoTimer = setInterval(core.refreshAccountInfos, ACCOUNT_INFO_REFRESH_MS);
  const partyInfoTimer = setInterval(() => {
    if (!appState.partySyncViewOpen) return;
    if (Date.now() - appState.partyIdleSaverLastSweepAt > 5000) {
      appState.partyIdleSaverLastSweepAt = Date.now();
      void core.applyPartyIdleSaver(true, true);
    }
    if (Date.now() - appState.lanternLastSweepAt > 2000) {
      appState.lanternLastSweepAt = Date.now();
      void core.syncLanternBoons();
    }
    for (const id of appState.partySyncConfig.members) {
      const profile = appState.profiles.find((item) => item.id === id);
      if (profile && appState.gameViews.has(id)) void core.refreshCharacter(profile);
    }
  }, PARTY_INFO_REFRESH_MS);
  core.pollDashboard();
  const dashboardTimer = setInterval(core.pollDashboard, CHARACTER_REFRESH_MS);
  const pkFastScanTimer = setInterval(core.pkFastScan, core.PK_FAST_SCAN_MS);
  const statsTimer = setInterval(core.statsTick, core.STATS_TICK_MS);
  const statsRamTimer = setInterval(core.statsRamSample, core.STATS_RAM_MS);
  const junkTimer = setInterval(core.junkPoll, core.JUNK_POLL_MS);
  const passiveTimer = setInterval(() => { void core.passiveTick(); }, 1500);
  setTimeout(core.junkPoll, 20_000);
  appState.windowRef.once('closed', () => { appState.dailyTasks?.stop(); clearInterval(dashboardTimer); clearInterval(accountInfoTimer); clearInterval(partyInfoTimer); clearInterval(pkFastScanTimer); clearInterval(statsTimer); clearInterval(statsRamTimer); clearInterval(junkTimer); clearInterval(passiveTimer); void appState.statsRecorder?.flush(); void appState.junkLoot?.flush(); });
  core.createDrawerView();
  core.notifyAccounts();
}
on('accounts:renderer-overlay', (event, open) => {
  if (event.sender !== appState.windowRef?.webContents) return;
  appState.rendererOverlayOpen = open === true;
  for (const [id, view] of appState.gameViews) if (!view.webContents.isDestroyed()) view.setVisible(!appState.rendererOverlayOpen && id === appState.visibleAccountId);
  core.syncBackgroundCanvases();
  core.updateDrawerBounds();
});
on('accounts:viewport', (event, viewport) => {
  if (event.sender !== appState.windowRef?.webContents) return;
  core.applyViewport(viewport);
});
handle('accounts:activate', async (event, accountId) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-account-activation' };
  const generation = ++appState.accountEntryGeneration;
  if (appState.activeEntryAccountId && appState.activeEntryAccountId !== accountId) {
    const previous = appState.profiles.find((item) => item.id === appState.activeEntryAccountId);
    if (previous) core.publishAccountEntryStatus(previous, 'cancelled', 'account-switched', 'สลับไปยังบัญชีอื่นแล้ว');
  }
  const profile = appState.profiles.find((item) => item.id === accountId && !item.gameOff);
  appState.activeEntryAccountId = profile?.id || null;
  if (!profile) return { success: true, reason: 'account-entry-cancelled' };
  void core.runAccountEntryForProfile(profile, generation).catch((error) => {
    if (core.accountEntryIsCurrent(profile, generation)) core.publishAccountEntryStatus(profile, 'error', error.message || 'entry-failed', `เข้าเกมอัตโนมัติไม่สำเร็จ (${error.message || 'unknown'})`);
  });
  return { success: true, reason: 'account-entry-started', accountId };
});
// The drawer's buttons hand keyboard focus back to the visible game too (same rule as the main window's account page).
on('drawer:focus-game', (event) => {
  if (event.sender !== appState.drawerView?.webContents || !appState.visibleAccountId || !appState.gameViewport) return;
  const view = appState.gameViews.get(appState.visibleAccountId);
  if (view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame()) setImmediate(() => { if (!view.webContents.isDestroyed()) view.webContents.focus(); });
});
handle('accounts:focus', (event, accountId) => {
  if (event.sender !== appState.windowRef?.webContents || accountId !== appState.visibleAccountId || !appState.gameViewport) return false;
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed()) return false;
  // The renderer sends this after its next animation frame, following viewport layout.
  const focusWhenReady = () => setImmediate(() => {
    if (accountId === appState.visibleAccountId && appState.gameViewport && !view.webContents.isDestroyed()) {
      view.webContents.focus();
    }
  });
  if (view.webContents.isLoadingMainFrame()) view.webContents.once('did-finish-load', focusWhenReady);
  else focusWhenReady();
  return true;
});
on('drawer:set-expanded', (event, expanded) => {
  if (event.sender !== appState.drawerView?.webContents) return;
  appState.drawerExpanded = expanded === true;
  if (!appState.drawerExpanded) appState.pkListOverlayOpen = false;
  if (!appState.drawerExpanded) { appState.farmMinimapPreviewAccountId = null; appState.farmMinimapFrames.clear(); }
  core.updateDrawerBounds();
});

define({
  MIN_VIEW_WIDTH, MIN_VIEW_HEIGHT, CHARACTER_REFRESH_MS, watchForDrawerOutsideClicks, send, sendDrawer,
  ensureGameView, applyViewport, updateDrawerBounds, createDrawerView, notifyAccounts, createWindow,
});
