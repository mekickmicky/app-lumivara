const { contextBridge, ipcRenderer } = require('electron');

const allowedEvents = new Set(['drawer:state', 'drawer:event', 'drawer:automation']);

contextBridge.exposeInMainWorld('lumivaraDrawer', {
  getState: () => ipcRenderer.invoke('drawer:get-state'),
  setExpanded: (expanded) => ipcRenderer.send('drawer:set-expanded', expanded === true),
  applyLowResourceSettings: (accountId) => ipcRenderer.invoke('accounts:apply-low-resource-settings', accountId),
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
  on(eventName, callback) {
    if (!allowedEvents.has(eventName) || typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(eventName, listener);
    return () => ipcRenderer.removeListener(eventName, listener);
  },
});
