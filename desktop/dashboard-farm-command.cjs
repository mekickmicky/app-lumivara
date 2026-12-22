const { applyFarmPreset, ACCOUNT_FARM_POINT_ID } = require('./farm-presets-store.cjs');

async function executeDashboardFarmCommand({
  sender,
  mainWindowWebContents,
  profiles,
  presets,
  accountId,
  presetId,
  inFlight,
  gameReady,
  maintenanceActive,
  buffActive,
  farmStopping,
  farmRunning,
  persist,
  execute,
}) {
  if (!mainWindowWebContents || sender !== mainWindowWebContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof accountId !== 'string' || !accountId || inFlight.has(accountId)) return { success: false, reason: inFlight.has(accountId) ? 'dashboard-command-in-progress' : 'account-unavailable' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  const useAccountPoint = presetId === ACCOUNT_FARM_POINT_ID;
  const preset = useAccountPoint ? null : presets.find((item) => item.id === presetId);
  if (useAccountPoint && !profile.automation?.farmPoint) return { success: false, reason: 'account-farm-point-missing' };
  if (!useAccountPoint && !preset) return { success: false, reason: 'farm-preset-not-found' };
  if (!gameReady) return { success: false, reason: 'game-page-not-ready' };
  if (maintenanceActive) return { success: false, reason: 'dashboard-maintenance-active' };
  if (buffActive) return { success: false, reason: 'buff-controller-active' };
  if (farmStopping) return { success: false, reason: 'auto-farm-stopping' };

  const previousAutomation = profile.automation || {};
  let nextAutomation;
  try { nextAutomation = useAccountPoint ? { ...previousAutomation } : applyFarmPreset(previousAutomation, presets, preset.id); }
  catch (error) { return { success: false, reason: error.message || 'farm-preset-not-found' }; }
  inFlight.add(accountId);
  try {
    await persist(profile, nextAutomation);
    const result = await execute(profile, nextAutomation, farmRunning === true, previousAutomation);
    if (!result?.success) {
      await persist(profile, previousAutomation);
      return { success: false, reason: result?.reason || 'farm-command-failed' };
    }
    return { success: true, reason: farmRunning ? 'farm-return-updated' : 'farm-return-started', presetName: useAccountPoint ? 'จุดของบัญชี' : preset.name, automation: nextAutomation, autoFarm: result.autoFarm || null };
  } catch (error) {
    try { await persist(profile, previousAutomation); } catch { /* Preserve the original command error. */ }
    return { success: false, reason: error?.message || 'farm-command-failed' };
  } finally {
    inFlight.delete(accountId);
  }
}

module.exports = { executeDashboardFarmCommand };
