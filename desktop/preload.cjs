const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Map();
const allowedEvents = new Set(['accounts:list', 'accounts:state', 'accounts:info', 'accounts:layout-request']);

contextBridge.exposeInMainWorld('lumivaraApp', {
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  getDiagnostics: () => ipcRenderer.invoke('accounts:diagnostics'),
  addAccount: () => ipcRenderer.invoke('accounts:add'),
  removeAccount: (accountId) => ipcRenderer.invoke('accounts:remove', accountId),
  reloadAccount: (accountId) => ipcRenderer.invoke('accounts:reload', accountId),
  setViewport: (viewport) => ipcRenderer.send('accounts:viewport', viewport),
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
