// Low-resource game settings and player display.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { lowResourceSettingsScript, autoLowResourceSettingsScript, playerDisplayScript } = require('./low-resource-settings.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

// Bumped when the auto-applied settings change, so accounts done before run once more
// (v2, 2026-12-16: target frame turned back on for World Boss).
const AUTO_GAME_SETTINGS_VERSION = 2;
async function autoApplyGameSettingsOnce(profile) {
  if (!profile || (profile.gameSettingsAutoAppliedAt && (Number(profile.gameSettingsAutoAppliedVersion) || 1) >= AUTO_GAME_SETTINGS_VERSION)) return;
  const tries = appState.autoGameSettingsTries.get(profile.id) || 0;
  if (tries >= 3 || appState.settingsInFlight.has(profile.id)) return;
  appState.autoGameSettingsTries.set(profile.id, tries + 1);
  appState.settingsInFlight.add(profile.id);
  try {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const view = appState.gameViews.get(profile.id);
    if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) return;
    if (appState.visibleAccountId !== profile.id) { appState.autoGameSettingsTries.set(profile.id, tries); return; }
    // Opening the game's settings window mid World Boss or mid farm walk could block the room/walk UI:
    // skip without using up a try; the next entry into the game tries again.
    const farmPhase = appState.autoFarmControllers.get(profile.id)?.snapshot();
    if (appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id)
      || (farmPhase?.enabled === true && farmPhase.phase !== 'AT_FARM') || appState.farmTravelAutoSuppressed.has(profile.id)) {
      appState.autoGameSettingsTries.set(profile.id, tries);
      core.autoDebugLog(profile, 'game-settings', 'auto settings skipped: world boss or farm walk in progress');
      return;
    }
    const result = await view.webContents.executeJavaScript(autoLowResourceSettingsScript(), true);
    if (!result || typeof result !== 'object') throw new Error('no-result');
    if (result.error) {
      core.recordEvent(profile, 'warning', `ตั้งค่าเกมอัตโนมัติครั้งแรกไม่สำเร็จ: ${result.error} (จะลองใหม่ตอนเข้าเกมครั้งถัดไป)`);
      return;
    }
    const skipped = (result.missing?.length || 0) + (result.unsupported?.length || 0);
    core.recordEvent(profile, skipped ? 'warning' : 'info',
      `ตั้งค่าเกมอัตโนมัติครั้งแรก: เปลี่ยน ${result.changedCount} รายการ, ตรงอยู่แล้ว ${result.alreadySetCount} รายการ${skipped ? `, ข้าม ${skipped} รายการ` : ''}`);
    profile.gameSettingsAutoAppliedAt = new Date().toISOString();
    profile.gameSettingsAutoAppliedVersion = AUTO_GAME_SETTINGS_VERSION;
    await core.saveProfiles().catch(() => {});
  } catch (error) {
    core.recordEvent(profile, 'warning', `ตั้งค่าเกมอัตโนมัติครั้งแรกไม่สำเร็จ (${error?.message || 'unknown'})`);
  } finally {
    appState.settingsInFlight.delete(profile.id);
  }
}
// Other players shown (cheap look) or hidden: the game keeps the choice itself, so nothing is saved on the profile.
handle('accounts:set-player-display', async (event, accountId, shown) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof shown !== 'boolean') return { success: false, reason: 'invalid-player-display' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  const view = appState.gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
    || !core.isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'หน้าเกมยังไม่พร้อม' };
  try {
    const result = await view.webContents.executeJavaScript(playerDisplayScript(shown), true);
    if (!result?.success) return { success: false, reason: result?.reason || 'ตั้งค่าไม่สำเร็จ' };
    const data = appState.dashboardData.get(accountId);
    if (data) appState.dashboardData.set(accountId, { ...data, playerDisplay: result.value });
    core.recordEvent(profile, 'info', `ผู้เล่นคนอื่น: ${shown ? 'แสดงแบบประหยัด' : 'ซ่อน'}`);
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { success: true, value: result.value };
  } catch (error) { return { success: false, reason: error?.message || 'ตั้งค่าไม่สำเร็จ' }; }
});
handle('accounts:apply-low-resource-settings', async (event, accountId) => {
  if (event.sender !== appState.drawerView?.webContents || accountId !== appState.visibleAccountId) {
    return { error: 'คำสั่งไม่ได้มาจากแผงของบัญชีที่เลือก' };
  }
  const profile = appState.profiles.find((item) => item.id === accountId);
  const view = appState.gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed()) return { error: 'ไม่พบบัญชีที่เลือก' };
  if (!core.isAllowedGameUrl(view.webContents.getURL())) return { error: 'กรุณาเปิดหน้าเกมของบัญชีนี้ก่อน' };
  if (appState.settingsInFlight.has(accountId)) return { error: 'กำลังใช้ค่าตั้งค่าอยู่' };

  appState.settingsInFlight.add(accountId);
  try {
    const result = await view.webContents.executeJavaScript(lowResourceSettingsScript());
    if (!result || typeof result !== 'object') throw new Error('No settings result');
    if (result.error) {
      core.recordEvent(profile, 'warning', result.error);
    } else {
      if (!Number.isInteger(result.changedCount) || !Number.isInteger(result.alreadySetCount)
        || !Array.isArray(result.missing) || !Array.isArray(result.unsupported)) {
        throw new Error('Invalid settings result');
      }
      const skipped = result.missing.length + result.unsupported.length;
      core.recordEvent(profile, skipped ? 'warning' : 'info',
        `ใช้ค่าประหยัด: เปลี่ยน ${result.changedCount} รายการ, เดิมตรงอยู่แล้ว ${result.alreadySetCount} รายการ${skipped ? `, ข้าม ${skipped} รายการ` : ''}`);
    }
    return result;
  } catch {
    core.recordEvent(profile, 'error', 'ใช้ค่าประหยัดไม่สำเร็จ');
    return { error: 'ใช้ค่าตั้งค่าไม่สำเร็จ กรุณาเปิดหน้าตั้งค่าเกมแล้วลองใหม่' };
  } finally {
    appState.settingsInFlight.delete(accountId);
  }
});

define({
  autoApplyGameSettingsOnce,
});
