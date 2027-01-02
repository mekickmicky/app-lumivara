// Game pages: opening, page bridge, navigation rules, readiness.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { WebContentsView, session } = require('electron');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { installEarlyPageBridge, loadWithEarlyPageBridge, evaluateBridgeRequest: evaluateBridgeRequestRaw } = require('./game-page-bridge.cjs');
const { persistConfirmedManualCharacterIndex } = require('./account-entry-flow.cjs');
const { classifyGameNavigation, handleGameDidNavigate } = require('./game-navigation.cjs');
const { core, appState, define } = require('./main-core.cjs');

const GAME_URL = 'https://lumivaraonline.com/';
const GOOGLE_HOST_SUFFIX = '.google.com';
function evaluateBridgeRequest(debuggerApi, request, timeoutMs) {
  const entry = [...appState.gameViews.entries()].find(([, view]) => view.webContents.debugger === debuggerApi);
  const profile = entry ? appState.profiles.find((item) => item.id === entry[0]) : null;
  // During World Boss the app keeps Auto off unless the player pressed F (Auto toggle) during it: the player wins.
  const policyRequest = profile ? { autoPolicyManaged: true, autoPolicyEnabled: appState.worldBossTransactions.has(profile.id)
    ? appState.worldBossPlayerAuto.get(profile.id) === true : core.effectiveGameAuto(profile) } : {};
  return evaluateBridgeRequestRaw(debuggerApi, { ...request, ...policyRequest }, timeoutMs);
}
function partitionFor(profile) {
  return `persist:lumivara-account-${profile.id}`;
}
// Writes cookies and page storage (logins) to disk now, so a forced exit during an update cannot lose them.
async function flushAccountSessions() {
  const sessions = [session.defaultSession, ...appState.profiles.map((profile) => session.fromPartition(core.partitionFor(profile)))];
  await Promise.allSettled(sessions.flatMap((item) => [item.cookies.flushStore(), Promise.resolve(item.flushStorageData())]));
}
function isAllowedGameUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && (parsed.hostname === 'lumivaraonline.com' || parsed.hostname.endsWith('.lumivaraonline.com'));
  } catch {
    return false;
  }
}
function isAllowedAuthUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && (parsed.hostname === 'google.com' || parsed.hostname.endsWith(GOOGLE_HOST_SUFFIX));
  } catch {
    return false;
  }
}
function safeNetworkError(error) {
  return String(error).match(/ERR_[A-Z_]+/)?.[0] || 'ไม่ทราบสาเหตุ';
}
function ensurePageBridge(profile, webContents) {
  if (appState.pageBridgeLifecycles.has(profile.id) && webContents.debugger.isAttached()) {
    return Promise.resolve(appState.pageBridgeLifecycles.get(profile.id));
  }
  if (appState.pageBridgeInstalls.has(profile.id)) {
    return appState.pageBridgeInstalls.get(profile.id).then((installed) => {
      if (installed && appState.pageBridgeLifecycles.get(profile.id) === installed && webContents.debugger.isAttached()) return installed;
      return core.ensurePageBridge(profile, webContents);
    });
  }
  if (webContents.debugger.isAttached()) return Promise.reject(new Error('debugger-attachment-state-unknown'));
  const prepare = webContents.getURL() === 'about:blank'
    ? webContents.loadURL('about:blank').then(() => installEarlyPageBridge(webContents))
    : installEarlyPageBridge(webContents);
  const install = prepare.then((bridge) => core.trackPageBridge(profile, webContents, bridge));
  appState.pageBridgeInstalls.set(profile.id, install);
  void install.then(() => {
    if (appState.pageBridgeInstalls.get(profile.id) === install) appState.pageBridgeInstalls.delete(profile.id);
  }, () => {
    if (appState.pageBridgeInstalls.get(profile.id) === install) appState.pageBridgeInstalls.delete(profile.id);
  });
  return install;
}
function trackPageBridge(profile, webContents, lifecycle) {
  const debuggerApi = webContents.debugger;
  const trackedLifecycle = {
    ...lifecycle,
    dispose: async () => {
      debuggerApi.removeListener('detach', onDetach);
      await lifecycle.dispose();
    },
  };
  function onDetach(_event, reason) {
    debuggerApi.removeListener('detach', onDetach);
    if (appState.pageBridgeLifecycles.get(profile.id) !== trackedLifecycle) return;
    appState.pageBridgeLifecycles.delete(profile.id);
    const current = appState.accountReadiness.get(profile.id);
    const pageState = webContents.isCrashed() ? 'crashed' : (current?.page?.state || 'loaded');
    core.setAccountReadiness(profile, pageState, 'unavailable', `debugger-detached:${reason || 'unknown'}`);
  }
  appState.pageBridgeLifecycles.set(profile.id, trackedLifecycle);
  debuggerApi.on('detach', onDetach);
  core.recordEvent(profile, 'info', 'ตั้ง Bridge ใน page world ก่อนโหลดเอกสาร');
  return trackedLifecycle;
}
async function probeGamePage(profile, view) {
  if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) return null;
  const generation = appState.pageGenerations.get(profile.id) || 0;
  const requestId = randomUUID();
  try {
    const response = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId, action: 'probe' });
    if ((appState.pageGenerations.get(profile.id) || 0) !== generation) return null;
    const gameState = response.bridgeInstalled && response.socketOpen && response.characterAvailable
      ? 'ready' : response.bridgeInstalled ? 'probing' : 'unavailable';
    core.ensureAutoControlController(profile).setReady(gameState === 'ready' && response.gameReady === true && response.selectorVisible !== true && !appState.worldBossTransactions.has(profile.id) && !core.labLoopBusy(profile.id));
    const readiness = appState.accountReadiness.get(profile.id) || {
      accountId: profile.id, page: { state: 'loaded', at: new Date().toISOString() },
    };
    readiness.game = {
      state: gameState,
      at: response.timestamp || new Date().toISOString(),
      reason: response.bridgeInstalled
        ? gameState === 'ready' ? 'bridge-socket-open-character-present' : 'waiting-for-game-client'
        : 'bridge-unavailable',
      bridgeInstalled: response.bridgeInstalled === true,
      socketCreated: response.socketCreated === true,
      socketOpen: response.socketOpen === true,
      characterAvailable: response.characterAvailable === true,
    };
    appState.accountReadiness.set(profile.id, readiness);
    core.send('accounts:readiness', readiness);
    if (appState.profiles.includes(profile) && appState.gameViews.get(profile.id) === view && (appState.pageGenerations.get(profile.id) || 0) === generation
      && !appState.manualSlotPersistInFlight.has(profile.id) && gameState === 'ready' && response.socketOpen === true
      && response.gameReady === true && response.selectorVisible !== true) {
      appState.manualSlotPersistInFlight.add(profile.id);
      try {
        const saved = await persistConfirmedManualCharacterIndex(profile, response, core.saveProfiles);
        if (saved && appState.profiles.includes(profile) && appState.gameViews.get(profile.id) === view && (appState.pageGenerations.get(profile.id) || 0) === generation) {
          await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountClearManualSlot', index: saved.index, candidateAt: response.manualCharacterCandidateAt }, 3000).catch(() => {});
          if (saved.changed) core.notifyAccounts();
          if (appState.visibleAccountId === profile.id) core.publishAccountEntryStatus(profile, 'manual-character-saved', 'manual-character-confirmed', `จำช่องตัวละคร ${saved.index + 1} ไว้สำหรับครั้งถัดไปแล้ว`);
        }
      } catch (error) { console.warn('[App Lumivara] Could not save manually entered character slot:', error.message); }
      finally { appState.manualSlotPersistInFlight.delete(profile.id); }
    }
    return readiness.game;
  } catch (error) {
    if ((appState.pageGenerations.get(profile.id) || 0) !== generation) return null;
    const readiness = appState.accountReadiness.get(profile.id) || {
      accountId: profile.id, page: { state: 'loaded', at: new Date().toISOString() },
    };
    readiness.game = { state: 'unavailable', at: new Date().toISOString(), reason: error.message || 'bridge-probe-failed' };
    appState.accountReadiness.set(profile.id, readiness);
    core.send('accounts:readiness', readiness);
    return readiness.game;
  }
}
// A page call still running when its page closes may never answer, which would hold up the queues shared by all
// accounts (storage read, Quest/Daily/Arena, equipment/mail). Such calls fail as soon as the page is gone.
function rejectPageCallsOnClose(contents) {
  const pending = new Set();
  const execute = contents.executeJavaScript.bind(contents);
  contents.executeJavaScript = (...args) => new Promise((resolve, reject) => {
    pending.add(reject);
    Promise.resolve().then(() => execute(...args)).then(resolve, reject).finally(() => pending.delete(reject));
  });
  contents.once('destroyed', () => {
    for (const reject of pending) reject(new Error('หน้าเกมถูกปิด'));
    pending.clear();
  });
}
function makeGameView(profile) {
  core.ensureWorldBossController(profile);
  const accountSession = session.fromPartition(core.partitionFor(profile));
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'game-shortcuts-preload.cjs'),
      partition: core.partitionFor(profile),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  core.rejectPageCallsOnClose(view.webContents);
  core.watchForDrawerOutsideClicks(view.webContents);
  const initialBounds = appState.windowRef?.getContentBounds?.() || { width: 1200, height: 800 };
  view.setBounds({ x: 0, y: 0, width: Math.max(core.MIN_VIEW_WIDTH, initialBounds.width), height: Math.max(core.MIN_VIEW_HEIGHT, initialBounds.height) });
  view.setVisible(false);
  let bridgeReady;

  view.webContents.setWindowOpenHandler(({ url }) => {
    if (core.startBrowserLogin(profile, url)) return { action: 'deny' };
    if (!core.isAllowedAuthUrl(url)) {
      core.recordEvent(profile, 'warning', 'บล็อกหน้าต่างที่ไม่ใช่หน้าล็อกอินที่อนุญาต');
      return { action: 'deny' };
    }
    core.recordEvent(profile, 'info', 'เปิดหน้าต่างล็อกอิน');
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 520,
        height: 720,
        minWidth: 420,
        minHeight: 560,
        parent: appState.windowRef,
        autoHideMenuBar: true,
        webPreferences: {
          partition: core.partitionFor(profile),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
    };
  });

  view.webContents.on('will-navigate', (event, url) => {
    if (core.startBrowserLogin(profile, url)) { event.preventDefault(); return; }
    const classification = classifyGameNavigation(url, core.isAllowedGameUrl, core.isAllowedAuthUrl);
    if (classification === 'blocked') {
      event.preventDefault();
      core.recordEvent(profile, 'warning', 'บล็อกการนำทางไปยังเว็บที่ไม่อนุญาต');
    } else if (classification !== 'game') view.webContents.send('accounts:farm-shortcut-bindings', {});
  });

  // Only a new main-page document resets the account. did-start-loading also fires whenever an iframe
  // inside the game starts loading, which used to stop Auto Farm/buffs mid-walk, cancel commands
  // ("page changed") and leave the page "not ready" for dashboard commands.
  view.webContents.on('did-start-navigation', (details, legacyUrl, legacyInPlace, legacyMainFrame) => {
    const isMainFrame = details?.isMainFrame ?? legacyMainFrame;
    const isSameDocument = details?.isSameDocument ?? legacyInPlace;
    if (isMainFrame !== true || isSameDocument === true) return;
    view.webContents.send('accounts:farm-shortcut-bindings', {});
    appState.partySync?.accountGone(profile.id);
    setTimeout(core.refreshPartyAutoDesired, 0);
    if (appState.packetCaptureAccountId === profile.id) appState.packetCaptureAccountId = null;
    appState.pageGenerations.set(profile.id, (appState.pageGenerations.get(profile.id) || 0) + 1);
    void core.releasePkAccess(profile.id);
    core.dropStaleAccessLeases(profile);
    appState.pkRuntime.delete(profile.id);
    core.ensureAutoControlController(profile).setReady(false);
    appState.farmMinimapFrames.delete(profile.id);
    appState.farmEffectsControllers.get(profile.id)?.pageUnavailable();
    if (appState.autoFarmControllers.get(profile.id)?.snapshot()?.enabled && !appState.dashboardFarmOneShot.has(profile.id)) appState.farmResumeAfterReload.add(profile.id);
    void appState.autoFarmControllers.get(profile.id)?.stop()?.catch(() => {});
    appState.buffControllers.get(profile.id)?.stop();
    core.clearBuffSurface(profile);
    core.setAccountReadiness(profile, 'loading', 'unknown', 'document-loading');
    core.reportProfileState(profile, 'loading', 'เริ่มโหลดหน้าเกม');
  });
  view.webContents.on('did-finish-load', () => {
    const url = view.webContents.getURL();
    if (core.isAllowedGameUrl(url)) {
      view.webContents.send('accounts:farm-shortcut-bindings', { ...appState.farmShortcutBindings, __gamePage: true });
      core.setAccountReadiness(profile, 'loaded', 'unknown', 'game-client-not-yet-confirmed');
      core.reportProfileState(profile, 'page-loaded', 'โหลดเอกสารหน้าเกมเสร็จ; สถานะเกมยังไม่ยืนยัน');
      void bridgeReady.then(async () => { await core.ensureFarmEffectsController(profile).pageAvailable(); await core.probeGamePage(profile, view); });
      void core.refreshCharacter(profile);
    } else if (core.isAllowedAuthUrl(url)) {
      core.clearLiveAccountInfo(profile.id);
      core.setAccountReadiness(profile, 'auth', 'unavailable', 'authentication-required');
      core.reportProfileState(profile, 'auth', 'โหลดหน้าล็อกอินเสร็จ');
    }
  });
  view.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (code !== -3 && isMainFrame !== false) {
      const error = core.safeNetworkError(description);
      core.setAccountReadiness(profile, 'error', 'unavailable', error);
      core.reportProfileState(profile, 'error', `โหลดหน้าไม่สำเร็จ (${code}: ${error})`, { error });
    }
  });
  view.webContents.on('render-process-gone', (_event, details) => {
    core.setAccountReadiness(profile, 'crashed', 'unavailable', details.reason);
    core.reportProfileState(profile, 'crashed', `WebView หยุดทำงาน (${details.reason})`);
  });
  view.webContents.on('destroyed', () => {
    // A newer page of this account (opened after a reset) owns the state below.
    if (appState.gameViews.has(profile.id) && appState.gameViews.get(profile.id) !== view) return;
    void core.releasePkAccess(profile.id);
    appState.pkRuntime.delete(profile.id);
    appState.autoControlControllers.get(profile.id)?.setReady(false);
    appState.worldBossControllers.get(profile.id)?.dispose();
    appState.worldBossControllers.delete(profile.id);
    appState.autoFarmControllers.get(profile.id)?.dispose();
    appState.autoFarmControllers.delete(profile.id);
    void appState.farmEffectsControllers.get(profile.id)?.dispose();
    appState.farmEffectsControllers.delete(profile.id);
    appState.buffControllers.get(profile.id)?.stop();
    const lifecycle = appState.pageBridgeLifecycles.get(profile.id);
    appState.pageBridgeLifecycles.delete(profile.id);
    if (lifecycle) void lifecycle.dispose().catch(() => {});
    appState.accountReadiness.delete(profile.id);
  });
  view.webContents.on('did-navigate-in-page', (_event, url) => {
    if (core.isAllowedGameUrl(url)) view.webContents.send('accounts:farm-shortcut-bindings', { ...appState.farmShortcutBindings, __gamePage: true });
  });
  view.webContents.on('did-navigate', (_event, url) => {
    handleGameDidNavigate(url, {
      isAllowedGameUrl: core.isAllowedGameUrl,
      isAllowedAuthUrl: core.isAllowedAuthUrl,
      onBlocked: () => {
        core.recordEvent(profile, 'warning', 'กลับไปหน้าเกมหลังพบเว็บที่ไม่อนุญาต');
        void view.webContents.loadURL(GAME_URL);
      },
      onAuth: () => {
        core.setAccountReadiness(profile, 'auth', 'unavailable', 'authentication-required');
        core.reportProfileState(profile, 'auth', 'เปิดหน้าล็อกอิน');
      },
    });
  });

  appState.windowRef.contentView.addChildView(view);
  if (appState.drawerView && !appState.drawerView.webContents.isDestroyed()) appState.windowRef.contentView.addChildView(appState.drawerView);
  appState.gameViews.set(profile.id, view);
  view.webContents.send('accounts:farm-shortcut-bindings', core.isAllowedGameUrl(view.webContents.getURL())
    ? { ...appState.farmShortcutBindings, __gamePage: true } : {});
  core.ensureAutoControlController(profile);
  accountSession.setPermissionRequestHandler((requestingContents, permission, callback) => {
    callback(permission === 'notifications' && core.isAllowedGameUrl(requestingContents.getURL()));
  });
  bridgeReady = loadWithEarlyPageBridge(view.webContents, GAME_URL).then(({ lifecycle, navigation }) => {
    const trackedLifecycle = core.trackPageBridge(profile, view.webContents, lifecycle);
    void navigation.catch((error) => {
      const reason = core.safeNetworkError(error.message);
      core.setAccountReadiness(profile, 'error', 'unavailable', reason);
      core.reportProfileState(profile, 'error', `เปิดหน้าเกมไม่สำเร็จ (${reason})`, { error: reason });
    });
    return trackedLifecycle;
  }).catch((error) => {
    const reason = core.safeNetworkError(error.message);
    core.setAccountReadiness(profile, 'error', 'unavailable', error.message || 'bridge-install-failed');
    core.recordEvent(profile, 'error', 'ติดตั้ง Game Bridge ก่อนโหลดหน้าไม่สำเร็จ');
    core.reportProfileState(profile, 'error', `ติดตั้ง Game Bridge ไม่สำเร็จ (${reason})`, { error: reason });
    return null;
  });
  appState.pageBridgeInstalls.set(profile.id, bridgeReady);
  void bridgeReady.then(() => {
    if (appState.pageBridgeInstalls.get(profile.id) === bridgeReady) appState.pageBridgeInstalls.delete(profile.id);
  }, () => {
    if (appState.pageBridgeInstalls.get(profile.id) === bridgeReady) appState.pageBridgeInstalls.delete(profile.id);
  });
  return view;
}

define({
  GAME_URL, evaluateBridgeRequest, partitionFor, flushAccountSessions, isAllowedGameUrl, isAllowedAuthUrl,
  safeNetworkError, ensurePageBridge, trackPageBridge, probeGamePage, rejectPageCallsOnClose, makeGameView,
});
