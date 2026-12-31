// Google / Apple login in the computer's own browser.
// Google refuses to sign in inside another program's window ("Couldn't sign you in ... update to the latest version of
// Chrome"). As the game's own apps do, the login page opens in the browser, which comes back through
// lumivara://...?handoff=...; the account's page then trades that one-time code for its login cookie.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app, shell } = require('electron');
const { createHash, randomBytes } = require('node:crypto');
const { core, appState, define } = require('./main-core.cjs');

const SCHEME = 'lumivara';
const LOGIN_MS = 15 * 60_000;

const isBrowserLoginUrl = (url) => {
  try { return core.isAllowedGameUrl(url) && ['/auth/google', '/auth/apple/web'].includes(new URL(url).pathname); } catch { return false; }
};
// True: the login goes on in the browser and the game page has to stay where it is. False (the Mac dev run, which cannot
// receive lumivara:// links): the login goes on inside the app as before.
function startBrowserLogin(profile, asked) {
  if (!appState.loginLinksArrive || !isBrowserLoginUrl(asked)) return false;
  if (!app.setAsDefaultProtocolClient(SCHEME)) {
    core.recordEvent(profile, 'warning', 'ให้ Windows ส่งผลล็อกอินกลับมาที่แอปไม่ได้ จึงล็อกอินในแอปแทน');
    return false;
  }
  const verifier = randomBytes(32).toString('base64url');
  const from = new URL(asked);
  const url = new URL('/auth/google', from.origin);
  for (const [name, value] of from.searchParams) url.searchParams.append(name, value);
  if (from.pathname === '/auth/apple/web') url.searchParams.set('provider', 'apple');
  url.searchParams.set('ios', createHash('sha256').update(verifier).digest('base64url'));
  // One at a time: the answer does not say which account it is for, only the newest login is taken.
  appState.pendingLogin = { accountId: profile.id, verifier, at: Date.now() };
  core.recordEvent(profile, 'info', 'เปิดหน้าล็อกอินในเบราว์เซอร์ของเครื่อง ล็อกอินเสร็จแล้วกดอนุญาตให้เปิด Lumivara');
  void shell.openExternal(url.toString()).catch(() => core.recordEvent(profile, 'error', 'เปิดเบราว์เซอร์ของเครื่องไม่สำเร็จ'));
  return true;
}
function showWindow() {
  const window = appState.windowRef;
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
// `args`: the command line of the second start that Windows makes for a lumivara:// link (or for a second click on the icon).
async function takeLoginLink(args) {
  showWindow();
  const link = args.find((value) => value.toLowerCase().startsWith(`${SCHEME}://`));
  const pending = appState.pendingLogin;
  if (!link || !pending) return;
  const profile = appState.profiles.find((item) => item.id === pending.accountId);
  let handoff = null;
  try { handoff = new URL(link).searchParams.get('handoff'); } catch { /* not a link of the game */ }
  appState.pendingLogin = null;
  if (!profile) return;
  if (!handoff || Date.now() - pending.at > LOGIN_MS) {
    core.recordEvent(profile, 'error', 'ล็อกอินไม่สำเร็จหรือนานเกิน 15 นาที กดล็อกอินใหม่อีกครั้ง');
    return;
  }
  const contents = appState.gameViews.get(profile.id)?.webContents;
  if (!contents || contents.isDestroyed() || !core.isAllowedGameUrl(contents.getURL())) {
    core.recordEvent(profile, 'error', 'หน้าเกมของบัญชีนี้ปิดไปแล้ว เปิดบัญชีแล้วล็อกอินใหม่');
    return;
  }
  const body = JSON.stringify({ handoff, verifier: pending.verifier });
  await contents.executeJavaScript(`fetch('/auth/desktop/claim', { method: 'POST', headers: { 'x-lumivara-desktop': '1' }, body: new URLSearchParams(${body}) })
    .catch(() => null).then((r) => { location.replace(r && new URL(r.url).origin === location.origin ? r.url : '/?login=1&login_error=login_failed'); })`)
    .catch(() => core.recordEvent(profile, 'error', 'รับผลล็อกอินเข้าหน้าเกมไม่สำเร็จ กดล็อกอินใหม่อีกครั้ง'));
}

define({ startBrowserLogin, takeLoginLink });
