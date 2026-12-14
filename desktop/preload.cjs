const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Map();
const allowedEvents = new Set(['accounts:list', 'accounts:state', 'accounts:info', 'accounts:readiness', 'accounts:buff-overlay', 'accounts:entry-status', 'accounts:dashboard', 'accounts:dashboard-maintenance', 'accounts:layout-request', 'accounts:farm-shortcut', 'telegram:status']);

contextBridge.exposeInMainWorld('lumivaraApp', {
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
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
  setGameAuto: (accountId, enabled) => ipcRenderer.invoke('accounts:set-game-auto', accountId, enabled),
  setWorldBoss: (accountId, enabled) => ipcRenderer.invoke('accounts:set-world-boss', accountId, enabled),
  setDashboardMode: (show, selectedAccountId) => ipcRenderer.send('accounts:dashboard-mode', { show, selectedAccountId }),
  activateAccount: (accountId) => ipcRenderer.invoke('accounts:activate', accountId),
  addAccount: () => ipcRenderer.invoke('accounts:add'),
  removeAccount: (accountId) => ipcRenderer.invoke('accounts:remove', accountId),
  reloadAccount: (accountId) => ipcRenderer.invoke('accounts:reload', accountId),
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
