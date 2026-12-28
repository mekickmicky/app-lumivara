const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Map();
const allowedEvents = new Set(['accounts:list', 'accounts:state', 'accounts:info', 'accounts:readiness', 'accounts:buff-overlay', 'accounts:entry-status', 'accounts:dashboard', 'accounts:dashboard-maintenance', 'accounts:layout-request', 'accounts:farm-shortcut', 'accounts:party-sync', 'telegram:status', 'sync:status', 'sync:ticks', 'cloud:status']);

// Sync: the lists the page keeps in localStorage. What came from the other computer is put in before the page reads them.
const SYNCED_LISTS = ['lumivara-sell-prices', 'lumivara-triage-prices', 'lumivara-inventory-filter-presets', 'lumivara-inventory-account-colors', 'lumivara-set-builder', 'lumivara.accountOrder'];
let sentLists = '';
function sendLists(force) {
  try {
    const lists = Object.fromEntries(SYNCED_LISTS.map((key) => [key, localStorage.getItem(key)]));
    const text = JSON.stringify(lists);
    if (!force && text === sentLists) return;
    sentLists = text;
    ipcRenderer.send('sync:local', lists);
  } catch (error) { console.warn('sync: lists could not be sent', error); }
}
try {
  for (const [key, text] of Object.entries(ipcRenderer.sendSync('sync:local-take') || {})) if (SYNCED_LISTS.includes(key)) localStorage.setItem(key, text);
} catch (error) { console.warn('sync: lists could not be put in', error); }
// Prices and saved filters changed on the web page or the other computer while this page runs. What was typed here is told first.
ipcRenderer.on('sync:local-arrived', () => {
  sendLists(true);
  try {
    for (const [key, text] of Object.entries(ipcRenderer.sendSync('sync:local-take', true) || {})) if (SYNCED_LISTS.includes(key)) localStorage.setItem(key, text);
  } catch (error) { console.warn('sync: lists could not be put in', error); }
});
ipcRenderer.on('sync:local-request', () => sendLists(true));
sendLists(true);
setInterval(() => sendLists(false), 5000);
window.addEventListener('pagehide', () => sendLists(false));

contextBridge.exposeInMainWorld('lumivaraApp', {
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  resetApp: () => ipcRenderer.invoke('app:reset'),
  takeResetRestore: () => ipcRenderer.invoke('app:reset-restore'),
  checkForUpdate: () => ipcRenderer.invoke('app:check-update'),
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  getDiagnostics: () => ipcRenderer.invoke('accounts:diagnostics'),
  getDashboardMaintenance: () => ipcRenderer.invoke('accounts:dashboard-maintenance'),
  commandDashboardFarm: (accountId, presetId, source) => ipcRenderer.invoke('accounts:dashboard-farm', accountId, presetId, source),
  resetDashboardFarmMeter: (accountId) => ipcRenderer.invoke('accounts:dashboard-farm-meter-reset', accountId),
  saveDashboardFarmPreset: (accountId, presetId) => ipcRenderer.invoke('accounts:dashboard-farm-preset', accountId, presetId),
  runFarmShortcut: (accountId, action) => ipcRenderer.invoke('accounts:farm-shortcut', accountId, action),
  getFarmShortcuts: () => ipcRenderer.invoke('accounts:farm-shortcuts:get'),
  saveFarmShortcuts: (bindings) => ipcRenderer.invoke('accounts:farm-shortcuts:save', bindings),
  getPartySync: () => ipcRenderer.invoke('accounts:party-sync:get'),
  savePartySync: (config) => ipcRenderer.invoke('accounts:party-sync:save', config),
  togglePartySync: () => ipcRenderer.invoke('accounts:party-sync:toggle'),
  packetCapture: (command) => ipcRenderer.invoke('accounts:packet-capture', command),
  runDungeonSetup: (restore, amount) => ipcRenderer.invoke('accounts:dungeon-setup', { restore: restore === true, amount }),
  setPartySyncView: (open) => ipcRenderer.send('accounts:party-sync:view', open === true),
  setGameAuto: (accountId, enabled) => ipcRenderer.invoke('accounts:set-game-auto', accountId, enabled),
  setWorldBoss: (accountId, enabled) => ipcRenderer.invoke('accounts:set-world-boss', accountId, enabled),
  setPkEnabled: (accountId, enabled) => ipcRenderer.invoke('accounts:set-pk-enabled', accountId, enabled),
  setPlayerDisplay: (accountId, shown) => ipcRenderer.invoke('accounts:set-player-display', accountId, shown),
  claimMail: (accountId) => ipcRenderer.invoke('accounts:claim-mail', accountId),
  setDailyTask: (accountId, kind, enabled) => ipcRenderer.invoke('accounts:set-daily-task', accountId, kind, enabled),
  setDashboardMode: (show, selectedAccountId) => ipcRenderer.send('accounts:dashboard-mode', { show, selectedAccountId }),
  activateAccount: (accountId) => ipcRenderer.invoke('accounts:activate', accountId),
  getSync: () => ipcRenderer.invoke('sync:get'),
  getCloud: () => ipcRenderer.invoke('cloud:get'),
  openCloudPage: (page) => ipcRenderer.invoke('cloud:open', page),
  copyCloudValue: (name) => ipcRenderer.invoke('cloud:copy', name),
  useCloudToken: (text) => ipcRenderer.invoke('cloud:token', text),
  loginCloud: (clientId) => ipcRenderer.invoke('cloud:login', clientId),
  chooseCloudAccount: (id) => ipcRenderer.invoke('cloud:account', id),
  retryCloud: () => ipcRenderer.invoke('cloud:retry'),
  cancelCloud: () => ipcRenderer.invoke('cloud:cancel'),
  startCloudSync: (takeAll) => ipcRenderer.invoke('cloud:start', takeAll === true),
  getWebLink: () => ipcRenderer.invoke('web:link'),
  openWebPage: () => ipcRenderer.invoke('web:open'),
  setWebPin: (text) => ipcRenderer.invoke('web:pin', text),
  copyWebAddress: () => ipcRenderer.invoke('web:copy'),
  closeWebPages: () => ipcRenderer.invoke('web:close'),
  syncNow: () => ipcRenderer.invoke('sync:now'),
  disconnectSync: () => ipcRenderer.invoke('sync:disconnect'),
  useCloudData: () => ipcRenderer.invoke('sync:use-cloud'),
  getSyncBackups: () => ipcRenderer.invoke('sync:backups'),
  restoreSyncBackup: (id) => ipcRenderer.invoke('sync:restore', id),
  addAccount: () => ipcRenderer.invoke('accounts:add'),
  removeAccount: (accountId) => ipcRenderer.invoke('accounts:remove', accountId),
  setAccountGameOpen: (accountId, open) => ipcRenderer.invoke('accounts:set-game-open', accountId, open),
  getOpenSet: () => ipcRenderer.invoke('accounts:open-set:get'),
  saveOpenSet: (ids) => ipcRenderer.invoke('accounts:open-set:save', ids),
  prepareOpenSetAccount: (accountId) => ipcRenderer.invoke('accounts:open-set:prepare', accountId),
  getOpenSetGate: () => ipcRenderer.invoke('accounts:open-set:gate'),
  setOpenSetOpening: (opening) => ipcRenderer.send('accounts:open-set:opening', opening === true),
  reloadAccount: (accountId) => ipcRenderer.invoke('accounts:reload', accountId),
  getMemoryUsage: () => ipcRenderer.invoke('accounts:memory-usage'),
  trimMemory: (accountId) => ipcRenderer.invoke('accounts:trim-memory', accountId || null),
  getStats: (days) => ipcRenderer.invoke('stats:summary', days),
  getJunkLoot: (days) => ipcRenderer.invoke('junk:summary', days),
  exportJunkPrices: () => ipcRenderer.invoke('junk:export-prices'),
  importJunkPrices: (text) => ipcRenderer.invoke('junk:import-prices', text),
  getJunkRates: () => ipcRenderer.invoke('junk:rates'),
  setJunkPrice: (id, value) => ipcRenderer.invoke('junk:set-price', id, value),
  refreshJunkLoot: () => ipcRenderer.invoke('junk:refresh'),
  listInventory: () => ipcRenderer.invoke('inventory:list'),
  syncInventory: (accountId) => ipcRenderer.invoke('inventory:sync', accountId || null),
  onInventorySyncProgress: (callback) => { const listener = (_event, progress) => callback(progress); ipcRenderer.on('inventory:sync-progress', listener); return () => ipcRenderer.removeListener('inventory:sync-progress', listener); },
  readGear: (accountId) => ipcRenderer.invoke('inventory:read-gear', accountId),
  getItemIcons: (ids) => ipcRenderer.invoke('inventory:icons', ids),
  readEquipment: (accountId) => ipcRenderer.invoke('equipment:read', accountId),
  getEquipmentAssets: (ids) => ipcRenderer.invoke('equipment:assets', ids),
  updateMarketHistory: () => ipcRenderer.invoke('market:update-history'),
  getMarketObservations: () => ipcRenderer.invoke('market:observations'),
  getSellList: (options) => ipcRenderer.invoke('market:sell-list', options || {}),
  getTriageChoices: () => ipcRenderer.invoke('triage:choices'),
  saveTriagePrice: (change) => ipcRenderer.invoke('triage:save-price', change),
  runTriage: (accountId, jobs) => ipcRenderer.invoke('triage:run', accountId, jobs),
  saveTriageChoice: (change) => ipcRenderer.invoke('triage:save-choice', change),
  onMarketHistoryProgress: (callback) => { const listener = (_event, progress) => callback(progress); ipcRenderer.on('market:history-progress', listener); return () => ipcRenderer.removeListener('market:history-progress', listener); },
  openPkList: () => ipcRenderer.invoke('pk:open-list'),
  getTelegramSettings: () => ipcRenderer.invoke('telegram:get-settings'),
  saveTelegramSettings: (settings) => ipcRenderer.invoke('telegram:save-settings', settings),
  testTelegram: () => ipcRenderer.invoke('telegram:test'),
  setRendererOverlay: (open) => ipcRenderer.send('accounts:renderer-overlay', open === true),
  setViewport: (viewport) => ipcRenderer.send('accounts:viewport', viewport),
  focusAccount: (accountId) => ipcRenderer.invoke('accounts:focus', accountId),
  on(eventName, callback) {
    if (!allowedEvents.has(eventName) || typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(eventName, listener);
    const disposer = () => ipcRenderer.removeListener(eventName, listener);
    const group = listeners.get(eventName) || new Set();
    group.add(disposer);
    listeners.set(eventName, group);
    return disposer;
  },
});

window.addEventListener('beforeunload', () => {
  for (const group of listeners.values()) for (const dispose of group) dispose();
  listeners.clear();
});
