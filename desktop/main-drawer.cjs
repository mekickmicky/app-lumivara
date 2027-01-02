// Drawer snapshots and requests.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { normalizeBuffConfig } = require('./buff-controller.cjs');
const { core, appState, handle, on, define } = require('./main-core.cjs');

function drawerSnapshot() {
  const profile = appState.profiles.find((item) => item.id === appState.visibleAccountId) || appState.profiles.find((item) => item.id === appState.dashboardSelectedAccountId) || appState.profiles[0];
  return {
    accountId: profile?.id || null,
    name: appState.pkListOverlayOpen ? 'รายชื่อ PK ร่วมกัน' : profile ? (profile.characterName || profile.name) : '',
    selectionVersion: appState.selectionVersion,
    events: profile ? (appState.accountEvents.get(profile.id) || []) : [],
    automation: profile ? core.emptyAutomationSnapshot(profile.id, profile) : null,
  };
}
function emptyAutomationSnapshot(accountId, profile = null) {
  const storedBuff = profile?.automation?.buffConfig || {};
  const liveBuff = appState.buffControllers.get(accountId)?.snapshot();
  return {
    accountId,
    farmPoint: profile?.automation?.farmPoint || null,
    buffPoint: profile?.automation?.buffPoint || null,
    buffSeconds: 50,
    buffRotation: { characterRotationEnabled: false, characterIndex: 0, sitAfterLogin: false },
    farmConfig: { rangeEnabled: false, rangeRadius: 300, ...(profile?.automation?.farmConfig || {}) },
    farmPresets: appState.sharedFarmPresets,
    buffPresets: profile?.automation?.buffPresets || [],
    saveModeOnTabSwitch: profile?.automation?.saveModeOnTabSwitch !== false,
    buffConfig: normalizeBuffConfig(storedBuff),
    buffLogs: appState.buffLogs.get(accountId) || [],
    // oneShot: a one-time walk (action / Dashboard / open list / drawer button) — not the farm-point toggle (farm mode).
    autoFarm: { ...(appState.autoFarmControllers.get(accountId)?.snapshot() || { status: 'OFF', phase: 'OFF', error: '' }), oneShot: appState.dashboardFarmOneShot.has(accountId) },
    worldBossConfig: { enabled: false, ...(profile?.automation?.worldBossConfig || {}) },
    worldBoss: appState.worldBossControllers.get(accountId)?.snapshot() || { enabled: profile?.automation?.worldBossConfig?.enabled === true, phase: 'OFF', error: '' },
    farmEffects: appState.farmEffectsControllers.get(accountId)?.snapshot() || { dashEnabled: profile?.automation?.farmConfig?.dashEnabled === true, canvasDisabled: profile?.automation?.farmConfig?.canvasDisabled === true, dashStatus: 'WAITING_FOR_PAGE', canvasStatus: 'WAITING_FOR_PAGE', dashError: '', canvasError: '' },
    buff: { status: liveBuff?.enabled ? 'ON' : 'OFF', phase: liveBuff?.phase || 'OFF', error: liveBuff?.error || '', nextRunAt: liveBuff?.nextRunAt || null },
  };
}
function assertDrawerAccountRequest(event, accountId) {
  if (event.sender !== appState.drawerView?.webContents || accountId !== appState.visibleAccountId) {
    throw new Error('คำสั่งไม่ได้มาจากแผงของบัญชีที่เลือก');
  }
}
handle('drawer:get-state', (event) => {
  if (event.sender !== appState.drawerView?.webContents) return { accountId: null, name: '', events: [] };
  return core.drawerSnapshot();
});
handle('pk:open-list', (event) => {
  if (event.sender !== appState.windowRef?.webContents) return false;
  appState.pkListOverlayOpen = true; appState.drawerExpanded = true;
  core.sendDrawer('drawer:state', core.drawerSnapshot());
  core.sendDrawer('drawer:open-panel', 'pk-list');
  core.updateDrawerBounds();
  return true;
});
on('drawer:set-shared-list-open', (event, open) => {
  if (event.sender !== appState.drawerView?.webContents) return;
  appState.pkListOverlayOpen = open === true;
  core.sendDrawer('drawer:state', core.drawerSnapshot());
  core.updateDrawerBounds();
});

define({
  drawerSnapshot, emptyAutomationSnapshot, assertDrawerAccountRequest,
});
