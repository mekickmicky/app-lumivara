const { contextBridge, ipcRenderer } = require('electron');

const allowedEvents = new Set(['drawer:state', 'drawer:event', 'drawer:automation']);

contextBridge.exposeInMainWorld('lumivaraDrawer', {
  getState: () => ipcRenderer.invoke('drawer:get-state'),
  setExpanded: (expanded) => ipcRenderer.send('drawer:set-expanded', expanded === true),
  applyLowResourceSettings: (accountId) => ipcRenderer.invoke('accounts:apply-low-resource-settings', accountId),
  saveCurrentFarmPoint: (accountId) => ipcRenderer.invoke('automation:save-current-point', accountId),
  readCurrentFarmLocation: (accountId) => ipcRenderer.invoke('automation:read-current-location', accountId),
  saveFarmPoint: (accountId, point) => ipcRenderer.invoke('automation:save-point', accountId, point),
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
