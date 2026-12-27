// The part of the main process that stays loaded: it holds the state, loads the main-*.cjs files and, in dev runs,
// loads them again when a file is saved. Game pages, logins and running work are not touched by that.
//
// In a main-*.cjs file:
//   appState.x        state that has to survive a reload (first values in main-state.cjs)
//   core.fn()         a function of any main-*.cjs file. Always the newest version, also in old timers and page events
//   handle / on       same as ipcMain.handle / ipcMain.on
//   define({ ... })   what this file offers on core
const { ipcMain } = require('electron');
const fsSync = require('node:fs');
const path = require('node:path');
const { createState } = require('./main-state.cjs');

const RELOAD_DELAY_MS = 1500; // several files are usually saved together
const SWAP_RETRY_MS = 3000;
const NOT_FEATURES = new Set(['main-core.cjs', 'main-state.cjs']);
// Never loaded again by a reload: this file and its parts, and the files that run inside a page.
const KEPT = new Set(['main.cjs', 'main-core.cjs', 'preload.cjs', 'drawer-preload.cjs', 'game-shortcuts-preload.cjs']);
const NEEDS_RESTART = new Set(['main.cjs', 'main-core.cjs', 'stats-recorder.cjs', 'junk-loot.cjs', 'junk-default-prices.json', 'junk-catalog.json', 'junk-maps.json',
  'dashboard-maintenance-controller.cjs', 'dashboard-game-access.cjs']);
const NEEDS_NEW_PAGE = new Set(['game-page-bridge.cjs', 'game-shortcuts-preload.cjs', 'farm-effects-controller.cjs']);
const NEEDS_WINDOW_RELOAD = new Set(['preload.cjs', 'drawer-preload.cjs']);

const emptySet = () => ({ defs: new Map(), handlers: new Map(), listeners: new Map() });
const appState = createState();
let current = emptySet();
let loading = null; // the set being filled while files load; becomes `current` only when every file loaded

const addTo = (kind, name, value) => {
  if (!loading) throw new Error(`${name}: only while a main-*.cjs file loads`);
  if (loading[kind].has(name)) throw new Error(`${name} is defined twice`);
  loading[kind].set(name, value);
};
const define = (values) => { for (const [name, value] of Object.entries(values)) addTo('defs', name, value); };
const handle = (channel, handler) => addTo('handlers', channel, handler);
const on = (channel, listener) => addTo('listeners', channel, listener);

// A function read from core is a fixed wrapper that looks up the newest version on every call.
const wrappers = new Map();
const core = new Proxy({}, {
  get(_target, name) {
    const value = loading?.defs.has(name) ? loading.defs.get(name) : current.defs.get(name);
    if (typeof value !== 'function') {
      if (value === undefined && typeof name === 'string' && !current.defs.has(name)) throw new Error(`core.${name} is not defined`);
      return value;
    }
    if (!wrappers.has(name)) {
      wrappers.set(name, (...args) => {
        const latest = current.defs.get(name);
        if (typeof latest !== 'function') throw new Error(`core.${name} is not defined`);
        return latest(...args);
      });
    }
    return wrappers.get(name);
  },
  set(_target, name) { throw new Error(`core.${String(name)} is read-only; use define()`); },
});

const registeredHandlers = new Set();
const registeredListeners = new Set();
function registerChannels() {
  for (const channel of current.handlers.keys()) {
    if (registeredHandlers.has(channel)) continue;
    registeredHandlers.add(channel);
    ipcMain.handle(channel, (event, ...args) => {
      const handler = current.handlers.get(channel);
      if (!handler) throw new Error(`No handler for ${channel}`);
      return handler(event, ...args);
    });
  }
  for (const channel of current.listeners.keys()) {
    if (registeredListeners.has(channel)) continue;
    registeredListeners.add(channel);
    ipcMain.on(channel, (event, ...args) => current.listeners.get(channel)?.(event, ...args));
  }
}

const isCode = (name) => /\.(cjs|json)$/.test(name);
const featureFiles = () => fsSync.readdirSync(__dirname).filter((name) => /^main-.+\.cjs$/.test(name) && !NOT_FEATURES.has(name)).sort();

// A name that no file offers would only fail when that line runs, so a reload with such a name is refused.
function assertNamesExist(files, next, state) {
  const missing = new Set();
  for (const file of files) {
    const source = fsSync.readFileSync(path.join(__dirname, file), 'utf8');
    for (const [, owner, name] of source.matchAll(/(?<![\w$.\-/])(core|appState)\.([A-Za-z_$][\w$]*)/g)) {
      if (owner === 'core' ? !next.defs.has(name) : !Object.hasOwn(state, name)) missing.add(`${owner}.${name} (${file})`);
    }
  }
  if (missing.size) throw new Error(`not defined: ${[...missing].join(', ')}`);
}

function loadFeatures({ check = false, state = appState } = {}) {
  const files = featureFiles();
  const next = emptySet();
  loading = next;
  try {
    for (const file of files) require(path.join(__dirname, file));
    if (check) assertNamesExist([...files, 'main.cjs'], next, state);
  } finally { loading = null; }
  current = next;
  registerChannels();
}

function reloadFeatures(changed) {
  const kept = new Map();
  for (const file of Object.keys(require.cache)) {
    if (path.dirname(file) !== __dirname || KEPT.has(path.basename(file))) continue;
    kept.set(file, require.cache[file]);
    delete require.cache[file];
  }
  try {
    // State that is already there keeps its value; only new names are added.
    const fresh = require('./main-state.cjs').createState();
    const added = Object.fromEntries(Object.entries(fresh).filter(([name]) => !Object.hasOwn(appState, name)));
    loadFeatures({ check: true, state: { ...appState, ...added } });
    Object.assign(appState, added);
  } catch (error) {
    for (const file of Object.keys(require.cache)) if (path.dirname(file) === __dirname && !KEPT.has(path.basename(file))) delete require.cache[file];
    for (const [file, cached] of kept) require.cache[file] = cached;
    console.error(`[dev] New code NOT loaded, the app keeps running with the old code: ${error.stack || error.message}`);
    return false;
  }
  try { core.queueControllerSwaps(changed); } catch (error) { console.error('[dev] Running features could not take the new code:', error.message); }
  return true;
}

function watchForChanges() {
  const modifiedAt = (name) => { try { return fsSync.statSync(path.join(__dirname, name)).mtimeMs; } catch { return null; } };
  const list = () => fsSync.readdirSync(__dirname).filter(isCode);
  const known = new Map(list().map((name) => [name, modifiedAt(name)]));
  const changed = new Set(); // saved, not loaded yet; a failed load keeps them for the next save
  let timer = null;
  const only = (names, set) => names.filter((name) => set.has(name));
  fsSync.watch(__dirname, () => {
    let found = false;
    for (const name of new Set([...list(), ...known.keys()])) {
      const modified = modifiedAt(name);
      if (modified === (known.get(name) ?? null)) continue;
      if (modified === null) known.delete(name); else known.set(name, modified);
      changed.add(name);
      found = true;
    }
    if (!found) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const names = [...changed];
      if (!reloadFeatures(names)) return;
      changed.clear();
      console.info(`[dev] New code loaded without closing the games: ${names.join(', ')}`);
      const restart = only(names, NEEDS_RESTART);
      const page = only(names, NEEDS_NEW_PAGE);
      const window = only(names, NEEDS_WINDOW_RELOAD);
      if (restart.length) console.info(`[dev] Needs a restart to take full effect (type r + Enter): ${restart.join(', ')}`);
      if (page.length) console.info(`[dev] Takes effect for an account when its game is switched off and on: ${page.join(', ')}`);
      if (window.length) console.info(`[dev] Takes effect when the app window reloads (Cmd+R): ${window.join(', ')}`);
    }, RELOAD_DELAY_MS);
  });
  setInterval(() => {
    if (!appState.pendingControllerSwaps.size) return;
    try { core.applyControllerSwaps(); } catch (error) { console.error('[dev] Running features could not take the new code:', error.message); }
  }, SWAP_RETRY_MS);
}

function start() {
  const dev = process.env.LUMIVARA_APP_DEV === '1';
  loadFeatures({ check: dev });
  if (dev) watchForChanges();
}

module.exports = { core, appState, define, handle, on, start };
