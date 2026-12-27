// App version and updates.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app, dialog, shell } = require('electron');
const path = require('node:path');
const fsSync = require('node:fs');
const { checkForUpdate, compareVersions } = require('./app-updater.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

handle('app:get-version', () => app.getVersion());
handle('app:check-update', async (event) => {
  if (event.sender !== appState.windowRef?.webContents || appState.updateInProgress) return { status: 'busy' };
  appState.updateInProgress = true;
  try {
    // Only an NSIS install carries app-update.yml; zip copies and dev runs can only point at the download page.
    const installed = app.isPackaged && process.platform === 'win32' && fsSync.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
    if (!installed) {
      const result = await checkForUpdate(app.getVersion());
      if (result.status === 'available' || result.status === 'no-asset') {
        const choice = await dialog.showMessageBox(appState.windowRef, {
          type: 'question', message: `มีเวอร์ชันใหม่ ${result.latest} (ปัจจุบัน ${app.getVersion()})`,
          detail: 'โปรแกรมนี้ลงแบบแตกไฟล์ zip จึงอัปเดตเองไม่ได้\nดาวน์โหลด Lumivara-Setup แล้วติดตั้งครั้งเดียว หลังจากนั้นกดอัปเดตได้ตามปกติ ข้อมูลบัญชีไม่หาย',
          buttons: ['เปิดหน้าดาวน์โหลด', 'ภายหลัง'], defaultId: 0, cancelId: 1,
        });
        if (choice.response === 0) await shell.openExternal(result.url);
      } else {
        await dialog.showMessageBox(appState.windowRef, { type: 'info', message: result.status === 'current' ? `ใช้เวอร์ชันล่าสุดแล้ว (${app.getVersion()})` : 'ยังไม่พบเวอร์ชันใหม่', buttons: ['ตกลง'] });
      }
      return result;
    }
    const { autoUpdater } = require('electron-updater');
    const logFile = path.join(app.getPath('userData'), 'updater.log');
    const write = (level) => (message) => { fsSync.appendFile(logFile, `${new Date().toISOString()} ${level} ${message}\n`, () => {}); };
    autoUpdater.logger = { info: write('info'), warn: write('warn'), error: write('error'), debug: () => {} };
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    const check = await autoUpdater.checkForUpdates();
    const latest = check?.updateInfo?.version;
    if (!latest || (compareVersions(latest, app.getVersion()) ?? 0) <= 0) {
      await dialog.showMessageBox(appState.windowRef, { type: 'info', message: `ใช้เวอร์ชันล่าสุดแล้ว (${app.getVersion()})`, buttons: ['ตกลง'] });
      return { status: 'current' };
    }
    const notes = typeof check.updateInfo.releaseNotes === 'string' ? check.updateInfo.releaseNotes.replace(/<[^>]+>/g, '').slice(0, 1500) : '';
    const choice = await dialog.showMessageBox(appState.windowRef, {
      type: 'question', message: `มีเวอร์ชันใหม่ ${latest} (ปัจจุบัน ${app.getVersion()})`,
      detail: `${notes}\n\nแอปจะปิด ติดตั้ง แล้วเปิดใหม่เอง ข้อมูลบัญชีไม่หาย`.trim(),
      buttons: ['อัปเดตเลย', 'ภายหลัง'], defaultId: 0, cancelId: 1,
    });
    if (choice.response !== 0) return { status: 'available', latest };
    const onProgress = (progress) => appState.windowRef?.setProgressBar(Math.max(0, Math.min(1, (progress.percent || 0) / 100)));
    autoUpdater.on('download-progress', onProgress);
    appState.windowRef?.setProgressBar(0);
    try {
      await autoUpdater.downloadUpdate();
    } finally {
      autoUpdater.removeListener('download-progress', onProgress);
      appState.windowRef?.setProgressBar(-1);
    }
    await core.flushAccountSessions();
    // Release game leases now so before-quit does not hold the app open while the installer replaces its files.
    await Promise.allSettled([
      ...[...appState.pkAccessReleases.keys()].map((accountId) => core.releasePkAccess(accountId)),
      ...[...appState.worldBossAccessLeases.entries()].map(async ([accountId, lease]) => { appState.worldBossAccessLeases.delete(accountId); await lease.release(); }),
    ]);
    appState.waitingForPkLeasesBeforeQuit = true;
    // No last sync on this quit: updateInProgress is already false when the app quits, and the installer kills the app
    // about 1.5 s later, in the middle of a sync. The next start syncs instead.
    appState.syncQuitDone = true;
    setImmediate(() => autoUpdater.quitAndInstall(true, true));
    return { status: 'installing', latest };
  } catch (error) {
    await dialog.showMessageBox(appState.windowRef, { type: 'error', message: 'อัปเดตไม่สำเร็จ', detail: String(error?.message || error), buttons: ['ตกลง'] });
    return { status: 'error' };
  } finally {
    appState.updateInProgress = false;
  }
});

define({});
