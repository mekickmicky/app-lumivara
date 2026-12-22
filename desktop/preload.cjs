const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Map();
const allowedEvents = new Set(['accounts:list', 'accounts:state', 'accounts:info', 'accounts:readiness', 'accounts:buff-overlay', 'accounts:entry-status', 'accounts:dashboard', 'accounts:dashboard-maintenance', 'accounts:layout-request', 'accounts:farm-shortcut', 'accounts:party-sync', 'telegram:status']);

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
  addAccount: () => ipcRenderer.invoke('accounts:add'),
  removeAccount: (accountId) => ipcRenderer.invoke('accounts:remove', accountId),
  setAccountGameOpen: (accountId, open) => ipcRenderer.invoke('accounts:set-game-open', accountId, open),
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
