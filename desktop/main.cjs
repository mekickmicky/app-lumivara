const { app, BrowserWindow, WebContentsView, ipcMain, session, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { lowResourceSettingsScript } = require('./low-resource-settings.cjs');
const {
  accountTabDataScript,
  normalizeAccountTabData,
  updateSavedAccountTabData,
  liveAccountTabInfo,
} = require('./account-tab-data.cjs');
const { drawerBounds } = require('./drawer-layout.cjs');

const GAME_URL = 'https://lumivaraonline.com/';
const GOOGLE_HOST_SUFFIX = '.google.com';
const MIN_VIEW_WIDTH = 300;
const MIN_VIEW_HEIGHT = 180;
const MAX_ACCOUNTS = 12;
const MAX_EVENTS_PER_ACCOUNT = 80;
const CHARACTER_REFRESH_MS = 3000;

let windowRef = null;
let drawerView = null;
let drawerExpanded = false;
let gameViewport = null;
let profiles = [];
let profileStorePath = '';
let eventSequence = 0;
let visibleAccountId = null;
let selectionVersion = 0;
const gameViews = new Map();
const accountStates = new Map();
const accountEvents = new Map();
const accountInfos = new Map();
const settingsInFlight = new Set();
const identityRefreshInFlight = new Set();
let characterRefreshTimer = null;
let profileSaveQueue = Promise.resolve();

function send(channel, payload) {
  if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send(channel, payload);
}

function sendDrawer(channel, payload) {
  if (drawerView && !drawerView.webContents.isDestroyed()) drawerView.webContents.send(channel, payload);
}

function drawerSnapshot() {
  const profile = profiles.find((item) => item.id === visibleAccountId);
  return {
    accountId: profile?.id || null,
    name: profile ? (profile.characterName || profile.name) : '',
    selectionVersion,
    events: profile ? (accountEvents.get(profile.id) || []) : [],
    automation: profile ? emptyAutomationSnapshot(profile.id) : null,
  };
}

function emptyAutomationSnapshot(accountId) {
  return {
    accountId,
    farmPoint: null,
    buffSeconds: 50,
    buffRotation: { characterRotationEnabled: false, characterIndex: 0, sitAfterLogin: false },
    farmConfig: { rangeEnabled: false, rangeRadius: 300, dashEnabled: false, canvasDisabled: false },
    farmPresets: [],
    buffConfig: {
      seconds: 50, farmAnchorEnabled: true, farmAnchorTolerance: 3,
      channelFixedEnabled: false, characterRotationEnabled: false, sitAfterLogin: false,
      partyLeaderChannelFollowEnabled: false, returnToOriginalClass: true,
      assistMarkerEnabled: false, firstPartyMemberMapCheckEnabled: false, screenSaverEnabled: false,
    },
    autoFarm: { status: 'OFF' },
    buff: { status: 'OFF' },
  };
}

function assertDrawerAccountRequest(event, accountId) {
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId) {
    throw new Error('คำสั่งไม่ได้มาจากแผงของบัญชีที่เลือก');
  }
}

function removedAutomationError() {
  return new Error('ระบบ Buff/Farm ถูกนำออกจาก App Lumivara แล้ว');
}

function partitionFor(profile) {
  return `persist:lumivara-account-${profile.id}`;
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

function publicProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    characterName: profile.characterName || '',
    className: profile.className || '',
    avatar: profile.avatar || '',
    createdAt: profile.createdAt,
  };
}

function safeNetworkError(error) {
  return String(error).match(/ERR_[A-Z_]+/)?.[0] || 'ไม่ทราบสาเหตุ';
}

async function saveProfiles() {
  const snapshot = JSON.stringify({ version: 1, profiles }, null, 2);
  const save = profileSaveQueue.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(profileStorePath), { recursive: true });
    const temporaryPath = `${profileStorePath}.tmp`;
    await fs.writeFile(temporaryPath, snapshot, { mode: 0o600 });
    await fs.rename(temporaryPath, profileStorePath);
  });
  profileSaveQueue = save;
  return save;
}

function clearLiveAccountInfo(accountId) {
  if (!accountInfos.delete(accountId)) return;
  send('accounts:info', { accountId, level: '', silver: '', silverFull: '', hpPercent: null, spPercent: null });
}

async function refreshCharacter(profile) {
  const view = gameViews.get(profile.id);
  if (identityRefreshInFlight.has(profile.id) || !view || view.webContents.isDestroyed() || view.webContents.isLoading()
    || !isAllowedGameUrl(view.webContents.getURL())) return;
  identityRefreshInFlight.add(profile.id);
  try {
    const data = normalizeAccountTabData(await view.webContents.executeJavaScript(accountTabDataScript));
    if (!profiles.includes(profile)) return;
    if (!data) {
      clearLiveAccountInfo(profile.id);
      return;
    }
    const changed = updateSavedAccountTabData(profile, data);
    const info = liveAccountTabInfo(profile.id, data);
    if (info) {
      const previous = accountInfos.get(profile.id);
      if (!previous || Object.keys(info).some((key) => info[key] !== previous[key])) {
        accountInfos.set(profile.id, info);
        send('accounts:info', info);
      }
    } else clearLiveAccountInfo(profile.id);
    if (!changed) return;
    await saveProfiles();
    notifyAccounts();
    if (profile.id === visibleAccountId) sendDrawer('drawer:state', drawerSnapshot());
  } catch (error) {
    console.warn('[App Lumivara] Could not refresh character:', error.message);
  } finally {
    identityRefreshInFlight.delete(profile.id);
  }
}

function refreshCharacters() {
  for (const profile of profiles) void refreshCharacter(profile);
}

async function loadProfiles() {
  profileStorePath = path.join(app.getPath('userData'), 'accounts.json');
  try {
    const stored = JSON.parse(await fs.readFile(profileStorePath, 'utf8'));
    profiles = Array.isArray(stored.profiles)
      ? stored.profiles.filter((profile) => typeof profile.id === 'string' && typeof profile.name === 'string')
      : [];
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[App Lumivara] Could not read account profiles:', error.message);
    profiles = [];
  }
  profiles = profiles.slice(0, MAX_ACCOUNTS);
  const usedNames = new Set();
  for (const profile of profiles) {
    const normalizedName = profile.name.toLowerCase();
    if (/^account-[1-9]\d*$/.test(normalizedName) && !usedNames.has(normalizedName)) {
      profile.name = normalizedName;
      usedNames.add(normalizedName);
    } else {
      profile.name = '';
    }
  }
  for (const profile of profiles) {
    if (profile.name) continue;
    let number = 1;
    while (usedNames.has(`account-${number}`)) number += 1;
    profile.name = `account-${number}`;
    usedNames.add(profile.name);
  }
  await saveProfiles();
}

function recordEvent(profile, level, message) {
  const event = {
    accountId: profile.id,
    sequence: ++eventSequence,
    at: new Date().toISOString(),
    level,
    message,
  };
  const events = accountEvents.get(profile.id) || [];
  events.push(event);
  if (events.length > MAX_EVENTS_PER_ACCOUNT) events.shift();
  accountEvents.set(profile.id, events);
  send('accounts:event', event);
  if (profile.id === visibleAccountId) sendDrawer('drawer:event', event);
  return event;
}

function reportProfileState(profile, state, message, details = {}) {
  const event = recordEvent(profile, state === 'error' || state === 'crashed' ? 'error' : 'info', message);
  const status = { accountId: profile.id, state, sequence: event.sequence, ...details };
  accountStates.set(profile.id, status);
  send('accounts:state', status);
}

function makeGameView(profile) {
  const accountSession = session.fromPartition(partitionFor(profile));
  const view = new WebContentsView({
    webPreferences: {
      partition: partitionFor(profile),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  view.setVisible(false);

  view.webContents.setWindowOpenHandler(({ url }) => {
    if (!isAllowedAuthUrl(url)) {
      recordEvent(profile, 'warning', 'บล็อกหน้าต่างที่ไม่ใช่หน้าล็อกอินที่อนุญาต');
      return { action: 'deny' };
    }
    recordEvent(profile, 'info', 'เปิดหน้าต่างล็อกอิน');
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 520,
        height: 720,
        minWidth: 420,
        minHeight: 560,
        parent: windowRef,
        autoHideMenuBar: true,
        webPreferences: {
          partition: partitionFor(profile),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
    };
  });

  view.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedGameUrl(url) && !isAllowedAuthUrl(url)) {
      event.preventDefault();
      recordEvent(profile, 'warning', 'บล็อกการนำทางไปยังเว็บที่ไม่อนุญาต');
    }
  });

  view.webContents.on('did-start-loading', () => reportProfileState(profile, 'loading', 'เริ่มโหลดหน้าเกม'));
  view.webContents.on('did-finish-load', () => {
    const url = view.webContents.getURL();
    if (isAllowedGameUrl(url)) {
      reportProfileState(profile, 'connected', 'โหลดหน้าเกมเสร็จ');
      void refreshCharacter(profile);
    } else if (isAllowedAuthUrl(url)) {
      clearLiveAccountInfo(profile.id);
      reportProfileState(profile, 'auth', 'โหลดหน้าล็อกอินเสร็จ');
    }
  });
  view.webContents.on('did-fail-load', (_event, code, description) => {
    if (code !== -3) {
      const error = safeNetworkError(description);
      reportProfileState(profile, 'error', `โหลดหน้าไม่สำเร็จ (${code}: ${error})`, { error });
    }
  });
  view.webContents.on('render-process-gone', (_event, details) => {
    reportProfileState(profile, 'crashed', `WebView หยุดทำงาน (${details.reason})`);
  });
  view.webContents.on('did-navigate', (_event, url) => {
    if (!isAllowedGameUrl(url) && !isAllowedAuthUrl(url)) {
      recordEvent(profile, 'warning', 'กลับไปหน้าเกมหลังพบเว็บที่ไม่อนุญาต');
      void view.webContents.loadURL(GAME_URL);
      return;
    }
    if (isAllowedAuthUrl(url)) reportProfileState(profile, 'auth', 'เปิดหน้าล็อกอิน');
  });

  windowRef.contentView.addChildView(view);
  if (drawerView && !drawerView.webContents.isDestroyed()) windowRef.contentView.addChildView(drawerView);
  gameViews.set(profile.id, view);
  accountSession.setPermissionRequestHandler((requestingContents, permission, callback) => {
    callback(permission === 'notifications' && isAllowedGameUrl(requestingContents.getURL()));
  });
  view.webContents.loadURL(GAME_URL).catch((error) => {
    const reason = safeNetworkError(error.message);
    reportProfileState(profile, 'error', `เปิดหน้าเกมไม่สำเร็จ (${reason})`, { error: reason });
  });
  return view;
}

function applyViewport(viewport) {
  const { accountId, x, y, width, height } = viewport || {};
  const valid = profiles.some((profile) => profile.id === accountId)
    && [x, y, width, height].every(Number.isFinite)
    && Math.abs(x) <= 100_000 && Math.abs(y) <= 100_000
    && width >= MIN_VIEW_WIDTH && height >= MIN_VIEW_HEIGHT
    && width <= 10_000 && height <= 10_000;
  const nextVisibleId = valid ? accountId : null;
  gameViewport = valid ? { x, y, width, height } : null;
  if (nextVisibleId !== visibleAccountId) {
    const previous = profiles.find((profile) => profile.id === visibleAccountId);
    const next = profiles.find((profile) => profile.id === nextVisibleId);
    if (previous) recordEvent(previous, 'info', 'ซ่อนแท็บบัญชี');
    if (next) recordEvent(next, 'info', 'แสดงแท็บบัญชี');
    visibleAccountId = nextVisibleId;
    selectionVersion += 1;
    sendDrawer('drawer:state', drawerSnapshot());
  }
  for (const [id, view] of gameViews) {
    if (view.webContents.isDestroyed()) continue;
    const selected = id === nextVisibleId;
    if (selected) {
      view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    }
    view.setVisible(selected);
  }
  updateDrawerBounds();
}

function updateDrawerBounds() {
  if (!drawerView || drawerView.webContents.isDestroyed()) return;
  if (!gameViewport || !visibleAccountId) {
    drawerView.setVisible(false);
    return;
  }
  drawerView.setBounds(drawerBounds(gameViewport, drawerExpanded));
  drawerView.setVisible(true);
}

function createDrawerView() {
  drawerView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'drawer-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  drawerView.setVisible(false);
  drawerView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  windowRef.contentView.addChildView(drawerView);
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (process.env.LUMIVARA_APP_DEV === '1' && devUrl) {
    void drawerView.webContents.loadURL(`${devUrl}/drawer.html`);
  } else {
    void drawerView.webContents.loadFile(path.join(__dirname, 'dist', 'drawer.html'));
  }
}

function notifyAccounts() {
  send('accounts:list', profiles.map(publicProfile));
}

function createWindow() {
  windowRef = new BrowserWindow({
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

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (process.env.LUMIVARA_APP_DEV === '1' && devUrl) void windowRef.loadURL(devUrl);
  else void windowRef.loadFile(path.join(__dirname, 'dist', 'index.html'));

  windowRef.on('resize', () => send('accounts:layout-request', null));
  windowRef.on('closed', () => {
    clearInterval(characterRefreshTimer);
    characterRefreshTimer = null;
    windowRef = null;
    drawerView = null;
    visibleAccountId = null;
    gameViewport = null;
    drawerExpanded = false;
  });
  for (const profile of profiles) makeGameView(profile);
  characterRefreshTimer = setInterval(refreshCharacters, CHARACTER_REFRESH_MS);
  createDrawerView();
  notifyAccounts();
}

ipcMain.handle('accounts:list', () => profiles.map(publicProfile));
ipcMain.handle('accounts:diagnostics', () => ({
  states: profiles.map((profile) => accountStates.get(profile.id)).filter(Boolean),
  events: profiles.flatMap((profile) => accountEvents.get(profile.id) || []),
  infos: profiles.map((profile) => accountInfos.get(profile.id)).filter(Boolean),
}));
ipcMain.handle('drawer:get-state', (event) => {
  if (event.sender !== drawerView?.webContents) return { accountId: null, name: '', events: [] };
  return drawerSnapshot();
});
for (const channel of ['automation:save-current-point', 'automation:read-current-location', 'automation:save-point', 'automation:toggle', 'automation:settings']) {
  ipcMain.handle(channel, (event, accountId) => {
    assertDrawerAccountRequest(event, accountId);
    throw removedAutomationError();
  });
}
ipcMain.handle('accounts:add', async () => {
  if (profiles.length >= MAX_ACCOUNTS) throw new Error(`รองรับได้สูงสุด ${MAX_ACCOUNTS} account ใน prototype`);
  const usedNames = new Set(profiles.map((profile) => profile.name.toLowerCase()));
  let number = 1;
  while (usedNames.has(`account-${number}`)) number += 1;
  const name = `account-${number}`;
  const profile = { id: randomUUID(), name, createdAt: new Date().toISOString() };
  profiles.push(profile);
  try {
    await saveProfiles();
  } catch (error) {
    profiles.pop();
    throw error;
  }
  recordEvent(profile, 'info', 'เพิ่มบัญชี');
  if (windowRef) makeGameView(profile);
  notifyAccounts();
  return publicProfile(profile);
});
ipcMain.handle('accounts:remove', async (_event, accountId) => {
  const index = profiles.findIndex((profile) => profile.id === accountId);
  if (index < 0) return false;
  const profile = profiles[index];
  const result = await dialog.showMessageBox(windowRef, {
    type: 'warning',
    buttons: ['ยกเลิก', 'ลบบัญชี'],
    defaultId: 0,
    cancelId: 0,
    title: 'ลบบัญชีออกจากรายการ',
    message: `ลบ ${profile.characterName || profile.name} ออกจากรายการหรือไม่?`,
    detail: 'ข้อมูล login ของ WebView จะยังอยู่ในเครื่องและไม่ได้ถูกลบใน prototype นี้',
  });
  if (result.response === 0) return false;
  recordEvent(profile, 'info', 'ลบบัญชีออกจากรายการ');
  profiles.splice(index, 1);
  const view = gameViews.get(profile.id);
  if (view) {
    windowRef.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    gameViews.delete(profile.id);
  }
  accountStates.delete(profile.id);
  accountEvents.delete(profile.id);
  accountInfos.delete(profile.id);
  if (visibleAccountId === profile.id) visibleAccountId = null;
  await saveProfiles();
  notifyAccounts();
  return true;
});
ipcMain.handle('accounts:reload', (_event, accountId) => {
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed()) return false;
  const profile = profiles.find((item) => item.id === accountId);
  if (profile) recordEvent(profile, 'info', 'สั่งโหลดหน้าใหม่');
  view.webContents.reload();
  return true;
});
ipcMain.handle('accounts:apply-low-resource-settings', async (event, accountId) => {
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId) {
    return { error: 'คำสั่งไม่ได้มาจากแผงของบัญชีที่เลือก' };
  }
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed()) return { error: 'ไม่พบบัญชีที่เลือก' };
  if (!isAllowedGameUrl(view.webContents.getURL())) return { error: 'กรุณาเปิดหน้าเกมของบัญชีนี้ก่อน' };
  if (settingsInFlight.has(accountId)) return { error: 'กำลังใช้ค่าตั้งค่าอยู่' };

  settingsInFlight.add(accountId);
  try {
    const result = await view.webContents.executeJavaScript(lowResourceSettingsScript());
    if (!result || typeof result !== 'object') throw new Error('No settings result');
    if (result.error) {
      recordEvent(profile, 'warning', result.error);
    } else {
      if (!Number.isInteger(result.changedCount) || !Number.isInteger(result.alreadySetCount)
        || !Array.isArray(result.missing) || !Array.isArray(result.unsupported)) {
        throw new Error('Invalid settings result');
      }
      const skipped = result.missing.length + result.unsupported.length;
      recordEvent(profile, skipped ? 'warning' : 'info',
        `ใช้ค่าประหยัด: เปลี่ยน ${result.changedCount} รายการ, เดิมตรงอยู่แล้ว ${result.alreadySetCount} รายการ${skipped ? `, ข้าม ${skipped} รายการ` : ''}`);
    }
    return result;
  } catch {
    recordEvent(profile, 'error', 'ใช้ค่าประหยัดไม่สำเร็จ');
    return { error: 'ใช้ค่าตั้งค่าไม่สำเร็จ กรุณาเปิดหน้าตั้งค่าเกมแล้วลองใหม่' };
  } finally {
    settingsInFlight.delete(accountId);
  }
});
ipcMain.on('accounts:viewport', (event, viewport) => {
  if (event.sender !== windowRef?.webContents) return;
  applyViewport(viewport);
});
ipcMain.on('drawer:set-expanded', (event, expanded) => {
  if (event.sender !== drawerView?.webContents) return;
  drawerExpanded = expanded === true;
  updateDrawerBounds();
});

app.whenReady().then(async () => {
  await loadProfiles();
  createWindow();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
