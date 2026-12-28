// The Cloudflare page of the settings panel: getting permission from the user, then cloud-setup.cjs does the work.
// Two ways to give permission: a token made on a page of Cloudflare that is already filled in, or "sign in and allow"
// (OAuth with PKCE), which needs the Client ID of an OAuth client that belongs to the user's own Cloudflare account.
// The token stays in memory until the store is ready or the user cancels; it is never written to a file or sent to the page.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app, clipboard, shell } = require('electron');
const { createServer } = require('node:http');
const { createHash, randomBytes } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createCloudSetup } = require('./cloud-setup.cjs');
const { createSyncEngine } = require('./sync-engine.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

const OAUTH = 'https://dash.cloudflare.com/oauth2';
const PORT = 27160;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = ['account-settings.read', 'workers-scripts.write', 'd1.write'];
const SIGN_IN_MS = 10 * 60_000;
const PERMISSIONS = [{ key: 'account_settings', type: 'read' }, { key: 'workers_scripts', type: 'edit' }, { key: 'd1', type: 'edit' }];
const PAGES = {
  signup: 'https://dash.cloudflare.com/sign-up',
  token: `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(JSON.stringify(PERMISSIONS))}&accountId=*&zoneId=all&name=Lumivara`,
  tokens: 'https://dash.cloudflare.com/profile/api-tokens',
  clients: 'https://dash.cloudflare.com/?to=/:account/oauth-clients',
};
const COPY = { name: 'Lumivara', redirect: REDIRECT };
const MESSAGES = {
  offline: 'ต่ออินเทอร์เน็ตหรือ Cloudflare ไม่ได้', token: 'Cloudflare ไม่รับ token นี้ อาจคัดลอกไม่ครบหรือหมดอายุแล้ว', busy: 'Cloudflare ให้รอสักครู่แล้วลองใหม่',
  permission: 'สิทธิ์ที่ให้มาไม่ครบ ต้องมี Account Settings (Read), Workers Scripts (Edit) และ D1 (Edit)',
  foreign: 'ในบัญชีนี้มี Worker ชื่อ lumivara-sync ที่ไม่ใช่ของแอปอยู่แล้ว แอปจึงไม่เขียนทับ', 'no-answer': 'ติดตั้งแล้วแต่ที่อยู่เว็บยังไม่ตอบ รอ 1–2 นาทีแล้วกดลองต่อ',
};
const settingsFile = () => path.join(app.getPath('userData'), 'cloud-settings.json');

const newCloud = () => ({ phase: 'idle', step: '', error: '', askAgain: false, accounts: [], account: '', way: '', run: 0, found: null });
const publishCloud = () => { if (appState.windowRef) core.send('cloud:status', core.cloudStatus()); };
function setCloud(values) { appState.cloud = { ...(appState.cloud || newCloud()), ...values }; core.publishCloud(); }
function cloudStatus() {
  const { phase, step, error, askAgain, accounts, way, found } = appState.cloud || newCloud();
  return { phase, step, error, askAgain, accounts, way, found, clientId: appState.cloudClientId, copy: { ...COPY, scopes: SCOPES },
    here: { accounts: appState.profiles.filter((profile) => profile.characterName).length, presets: appState.sharedFarmPresets.length, pk: appState.pkLedger.length } };
}
function bringBack() { app.focus({ steal: true }); appState.windowRef?.show(); appState.windowRef?.focus(); }

async function loadCloudClientId() {
  if (appState.cloudClientId) return;
  try { appState.cloudClientId = String(JSON.parse(await fs.readFile(settingsFile(), 'utf8')).clientId || ''); }
  catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Cloudflare settings could not be read:', error.message); }
}

// ---- Sign in and allow ----
const oauthPost = (page, fields) => fetch(`${OAUTH}/${page}`, { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams(fields), signal: AbortSignal.timeout(30_000) });
function waitForCode(state, authorize) {
  return new Promise((resolve, reject) => {
    let done = false;
    const server = createServer((request, response) => {
      const url = new URL(request.url, REDIRECT);
      if (url.pathname !== '/callback') { response.writeHead(404).end(); return; }
      const mine = url.searchParams.get('state') === state; const code = url.searchParams.get('code');
      response.writeHead(mine && code ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
      response.end(mine && code ? 'เรียบร้อย กลับไปที่แอป Lumivara ได้เลย' : 'ยังไม่ได้รับอนุญาต กลับไปดูที่แอป Lumivara');
      if (!mine) return; // not the answer to this sign-in: keep waiting
      const reason = url.searchParams.get('error');
      finish(() => (code ? resolve(code) : reject(new Error(reason === 'access_denied' ? 'ยังไม่ได้กดอนุญาต' : `Cloudflare ตอบว่า ${url.searchParams.get('error_description') || reason}`))));
    });
    const timer = setTimeout(() => finish(() => reject(new Error('รอ 10 นาทีแล้วยังไม่ได้รับการอนุญาต'))), SIGN_IN_MS);
    function finish(then) { if (done) return; done = true; clearTimeout(timer); server.close(); appState.cloudStopWaiting = null; then(); }
    appState.cloudStopWaiting = () => finish(() => reject(Object.assign(new Error('stopped'), { code: 'stopped' })));
    server.on('error', (error) => finish(() => reject(error.code === 'EADDRINUSE' ? new Error(`ช่อง ${PORT} ของเครื่องถูกโปรแกรมอื่นใช้อยู่`) : error)));
    server.listen(PORT, '127.0.0.1', () => { void shell.openExternal(authorize).catch((error) => finish(() => reject(error))); });
  });
}
async function signIn(clientId) {
  const verifier = randomBytes(48).toString('base64url'); const state = randomBytes(24).toString('base64url');
  const code = await waitForCode(state, `${OAUTH}/auth?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope: SCOPES.join(' '), state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })}`);
  const response = await oauthPost('token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
  const answer = await response.json().catch(() => ({}));
  if (!answer.access_token) throw new Error(`Cloudflare ไม่ให้สิทธิ์: ${answer.error_description || answer.error || `HTTP ${response.status}`}`);
  return answer.access_token;
}
// Permission that is no longer needed is given back. A token the user made by hand can only be deleted by the user.
function dropToken() {
  const token = appState.cloudToken; appState.cloudToken = '';
  if (token && appState.cloud?.way === 'login') void oauthPost('revoke', { token, client_id: appState.cloudClientId }).catch((error) => console.warn('[App Lumivara] Cloudflare permission could not be given back:', error.message));
}

// ---- The work after permission was given ----
async function setUpCloud(account = '') {
  const run = (appState.cloud?.run || 0) + 1;
  const stopped = () => appState.cloud?.run !== run;
  setCloud({ run, phase: 'working', step: 'account', error: '', askAgain: false, account });
  try {
    const setup = createCloudSetup({ token: appState.cloudToken });
    if (!account) {
      const accounts = await setup.accounts();
      if (stopped()) return;
      if (!accounts.length) throw Object.assign(new Error('no account'), { code: 'permission' });
      if (accounts.length > 1) { setCloud({ phase: 'choose', accounts }); return; }
      account = accounts[0].id;
      setCloud({ account });
    }
    const device = await core.syncDeviceId();
    const known = await core.readSyncSettings().catch(() => null);
    const connected = Boolean(appState.syncEngine);
    const { settings, answer } = await setup.run({ account, device, known, stopped,
      onStep: (step) => { if (!stopped()) setCloud({ step }); },
      save: (next) => core.writeSyncSettings({ ...next, device, pending: true }),
      hello: ({ url, key }) => createSyncEngine({ url, key, state: { device }, saveState: async () => {}, docs: {} }).hello(core.syncDeviceName(), process.platform, true) });
    if (stopped()) return;
    dropToken();
    if (connected && known?.url === settings.url) { // an update, or a new key for the store that is in use
      setCloud({ ...newCloud(), run });
      await core.connectSync({ ...settings, device });
      return;
    }
    setCloud({ phase: 'ready', step: '', found: { docs: answer.docs || 0, devices: (answer.devices || []).filter((item) => item.id !== device).map((item) => ({ name: item.name, platform: item.platform })) } });
  } catch (error) {
    if (stopped() || error.code === 'stopped') return;
    // The detail is Cloudflare's own text; it never holds the token.
    console.warn('[App Lumivara] Cloudflare setup stopped:', appState.cloud.step, error.code || '', error.message);
    const askAgain = ['token', 'permission'].includes(error.code);
    if (askAgain) dropToken();
    setCloud({ phase: 'failed', askAgain, error: `${MESSAGES[error.code] || 'Cloudflare ทำขั้นนี้ไม่สำเร็จ'}${!MESSAGES[error.code] && error.message ? `: ${error.message}` : ''}` });
  }
}

// ---- The panel ----
const fromMainPage = (event) => event.sender === appState.windowRef?.webContents;
const forMainPage = (work) => async (event, ...args) => {
  if (!fromMainPage(event)) return { success: false, message: 'คำสั่งไม่ถูกต้อง' };
  try { return await work(...args) || { success: true }; } catch (error) { return { success: false, message: error.message }; }
};
const refuse = (message) => ({ success: false, message });
const working = () => ['browser', 'working'].includes(appState.cloud?.phase);

handle('cloud:get', async (event) => {
  if (!fromMainPage(event)) return null;
  await loadCloudClientId();
  // The store was ready, but the app was closed before the first sync.
  if (!appState.syncEngine && (appState.cloud || newCloud()).phase === 'idle') {
    const saved = await core.readSyncSettings().catch(() => null);
    if (saved?.pending && saved.key) appState.cloud = { ...newCloud(), phase: 'ready' };
  }
  return core.cloudStatus();
});
handle('cloud:open', forMainPage(async (page) => { if (!Object.hasOwn(PAGES, page)) return refuse('ไม่รู้จักหน้านี้'); await shell.openExternal(PAGES[page]); return null; }));
handle('cloud:copy', forMainPage(async (name) => { if (!Object.hasOwn(COPY, name)) return refuse('คัดลอกไม่ได้'); await clipboard.writeText(COPY[name]); return null; }));
// text empty: the token is taken from the clipboard, which is emptied after that.
handle('cloud:token', forMainPage(async (text) => {
  if (working()) return refuse('กำลังติดตั้งอยู่');
  const pasted = String(text || '').trim(); const token = pasted || (await clipboard.readText()).trim();
  if (!/^[A-Za-z0-9_-]{35,200}$/.test(token)) return refuse(pasted ? 'token ไม่ครบ ลองคัดลอกใหม่' : 'ในคลิปบอร์ดยังไม่มี token กด Copy ที่หน้า Cloudflare ก่อน');
  if (!pasted) await clipboard.clear();
  if (working()) return refuse('กำลังติดตั้งอยู่');
  dropToken();
  setCloud({ way: 'token' });
  appState.cloudToken = token;
  void setUpCloud();
  return null;
}));
handle('cloud:login', forMainPage(async (text) => {
  if (working()) return refuse('กำลังติดตั้งอยู่');
  await loadCloudClientId();
  const clientId = String(text || '').trim() || appState.cloudClientId;
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(clientId)) return refuse('Client ID ไม่ครบ ลองคัดลอกใหม่');
  dropToken();
  const run = (appState.cloud?.run || 0) + 1;
  setCloud({ ...newCloud(), run, phase: 'browser', way: 'login' });
  void signIn(clientId).then(async (token) => {
    if (appState.cloud.run !== run) return;
    appState.cloudToken = token;
    appState.cloudClientId = clientId; // kept only once it worked; a Client ID is not a secret
    await fs.writeFile(settingsFile(), JSON.stringify({ clientId }), { mode: 0o600 });
    bringBack();
    await setUpCloud();
  }).catch((error) => {
    if (error.code === 'stopped' || appState.cloud.run !== run) return;
    bringBack();
    setCloud({ phase: 'failed', askAgain: true, error: error instanceof TypeError || error.name === 'TimeoutError' ? MESSAGES.offline : error.message });
  });
  return null;
}));
handle('cloud:account', forMainPage((id) => {
  if (appState.cloud?.phase !== 'choose' || !appState.cloud.accounts.some((item) => item.id === id)) return refuse('เลือกบัญชีไม่ได้');
  void setUpCloud(id);
  return null;
}));
handle('cloud:retry', forMainPage(() => {
  if (appState.cloud?.phase !== 'failed' || !appState.cloudToken) return refuse('ต้องขออนุญาตใหม่');
  void setUpCloud(appState.cloud.account);
  return null;
}));
handle('cloud:cancel', forMainPage(() => {
  appState.cloudStopWaiting?.();
  dropToken();
  setCloud({ ...newCloud(), run: (appState.cloud?.run || 0) + 1 });
  return null;
}));
// takeAll: use what is on Cloudflare in place of the settings of this computer.
handle('cloud:start', forMainPage(async (takeAll) => {
  if (appState.cloud?.phase !== 'ready') return refuse('ยังติดตั้งไม่เสร็จ');
  const settings = await core.readSyncSettings();
  if (!settings?.key) return refuse('ไม่พบกุญแจของเครื่องนี้ กดเชื่อมต่อใหม่');
  const result = await core.connectSync(settings, { takeAll: takeAll === true });
  // Connected, even when the first round has to be tried again: from here the sync itself keeps trying.
  if (appState.syncEngine && appState.syncUrl === settings.url) setCloud(newCloud());
  return result;
}));

define({ cloudStatus, publishCloud });
