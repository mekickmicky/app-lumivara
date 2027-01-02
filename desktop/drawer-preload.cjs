const { contextBridge, ipcRenderer } = require('electron');

const allowedEvents = new Set(['drawer:state', 'drawer:event', 'drawer:automation', 'drawer:open-panel', 'drawer:dismiss', 'drawer:passives']);

contextBridge.exposeInMainWorld('lumivaraDrawer', {
  getState: () => ipcRenderer.invoke('drawer:get-state'),
  focusGame: () => ipcRenderer.send('drawer:focus-game'),
  setExpanded: (expanded) => ipcRenderer.send('drawer:set-expanded', expanded === true),
  setSharedListOpen: (open) => ipcRenderer.send('drawer:set-shared-list-open', open === true),
  setSaveModeOnTabSwitch: (accountId, enabled) => ipcRenderer.invoke('accounts:set-save-mode-on-switch', accountId, enabled === true),
  applyLowResourceSettings: (accountId) => ipcRenderer.invoke('accounts:apply-low-resource-settings', accountId),
  walkToFarmOnce: (accountId) => ipcRenderer.invoke('automation:walk-to-farm-once', accountId),
  saveCurrentFarmPoint: (accountId) => ipcRenderer.invoke('automation:save-current-point', accountId),
  readCurrentFarmLocation: (accountId) => ipcRenderer.invoke('automation:read-current-location', accountId),
  setFarmMinimapPreview: (accountId, enabled) => ipcRenderer.invoke('drawer:set-farm-minimap-preview', accountId, enabled === true),
  readFarmMinimap: (accountId) => ipcRenderer.invoke('automation:read-farm-minimap', accountId),
  clickFarmMinimap: (accountId, frameId, xFraction, yFraction) =>
    ipcRenderer.invoke('automation:click-farm-minimap', accountId, frameId, xFraction, yFraction),
  saveFarmPoint: (accountId, point, target = 'farm') => ipcRenderer.invoke('automation:save-point', accountId, point, target),
  toggleAutomation: (accountId, feature, enabled, settings) =>
    ipcRenderer.invoke('automation:toggle', accountId, feature, enabled, settings),
  saveAutomationSettings: (accountId, settings) => ipcRenderer.invoke('automation:settings', accountId, settings),
  getPkState: (accountId) => ipcRenderer.invoke('pk:get-state', accountId),
  savePkSettings: (accountId, settings) => ipcRenderer.invoke('pk:save-settings', accountId, settings),
  testWorldBossEntry: (accountId, method) => ipcRenderer.invoke('world-boss:test-enter', accountId, method),
  checkWorldBossEntry: (accountId) => ipcRenderer.invoke('world-boss:check-entry', accountId),
  getWorldBossLog: (accountId) => ipcRenderer.invoke('world-boss:get-log', accountId),
  saveWorldBossJobs: (accountId, settings) => ipcRenderer.invoke('world-boss:save-jobs', accountId, settings),
  savePkBuffItems: (accountId, settings) => ipcRenderer.invoke('pk:save-buff-items', accountId, settings),
  getMarketPresets: () => ipcRenderer.invoke('market:presets'),
  marketSearch: (accountId, input) => ipcRenderer.invoke('market:search', accountId, input),
  marketReset: (accountId) => ipcRenderer.invoke('market:reset', accountId),
  getPassiveCatalog: () => ipcRenderer.invoke('passives:catalog'),
  getPassiveImages: (ids) => ipcRenderer.invoke('passives:images', ids),
  getPassives: (accountId) => ipcRenderer.invoke('passives:get', accountId),
  savePassiveSet: (accountId, key, preset, index, ids) => ipcRenderer.invoke('passives:save-set', accountId, key, preset, index, ids),
  applyPassiveSet: (accountId, key, preset, index) => ipcRenderer.invoke('passives:apply', accountId, key, preset, index),
  getLabLoop: (accountId) => ipcRenderer.invoke('lab-loop:get-state', accountId),
  changeLabLoop: (accountId, characterId, patch) => ipcRenderer.invoke('lab-loop:change', accountId, characterId, patch),
  addPkName: (name) => ipcRenderer.invoke('pk:add', name),
  deletePkName: (key) => ipcRenderer.invoke('pk:delete', key),
  on(eventName, callback) {
    if (!allowedEvents.has(eventName) || typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(eventName, listener);
    return () => ipcRenderer.removeListener(eventName, listener);
  },
});
