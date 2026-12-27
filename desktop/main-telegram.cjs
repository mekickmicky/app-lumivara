// Telegram alerts and their settings.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const https = require('node:https');
const { DASHBOARD_POLL_SCRIPT, normalizeDashboardData } = require('./dashboard-data.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

function publicTelegramSettings() {
  return { configured: Boolean(appState.telegramSettings.botToken && appState.telegramSettings.chatId), botTokenSet: Boolean(appState.telegramSettings.botToken),
    chatId: appState.telegramSettings.chatId, inventoryFull: appState.telegramSettings.inventoryFull, characterDeath: appState.telegramSettings.characterDeath };
}
function telegramRequest(text) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ chat_id: appState.telegramSettings.chatId, text });
    const request = https.request({ hostname: 'api.telegram.org', path: `/bot${appState.telegramSettings.botToken}/sendMessage`, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, timeout: 12000 }, (response) => {
      let responseBody = '';
      response.on('data', (chunk) => { responseBody += chunk; });
      response.on('end', () => {
        let result = null; try { result = JSON.parse(responseBody); } catch {}
        if (response.statusCode >= 200 && response.statusCode < 300 && result?.ok) resolve(true);
        else reject(new Error('Telegram ส่งข้อความไม่สำเร็จ ตรวจสอบ Bot Token และ Chat ID'));
      });
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', () => reject(new Error('เชื่อมต่อ Telegram ไม่สำเร็จ')));
    request.end(body);
  });
}
async function sendTelegramMessage(text) {
  if (!appState.telegramSettings.botToken || !appState.telegramSettings.chatId) return false;
  try { await core.telegramRequest(text); return true; } catch {
    core.send('telegram:status', { message: 'Telegram ไม่สามารถส่งข้อความได้ ตรวจสอบการเชื่อมต่อและตั้งค่า' });
    return false;
  }
}
const RECENT_FOE_WINDOW_MS = 60_000;
function rememberRecentFoes(accountId, data) {
  const now = Date.now();
  const seen = appState.recentFoesByAccount.get(accountId) || new Map();
  if (data.foesAvailable === true) for (const foe of data.nearbyFoes || []) if (foe?.name) seen.set(foe.name, now);
  for (const [name, at] of seen) if (now - at > RECENT_FOE_WINDOW_MS) seen.delete(name);
  appState.recentFoesByAccount.set(accountId, seen);
  if (data.region) {
    appState.lastKnownRegion.set(accountId, data.region);
    const profile = appState.profiles.find((item) => item.id === accountId);
    // lastServer replaces the old lastRegion field, which could only ever hold SEA (old region regex).
    if (profile && (profile.lastServer !== data.region || 'lastRegion' in profile)) { profile.lastServer = data.region; delete profile.lastRegion; void core.saveProfiles().catch(() => {}); }
  }
}
function recentFoeSummary(accountId) {
  const now = Date.now();
  const rows = [...(appState.recentFoesByAccount.get(accountId) || new Map())].sort((a, b) => b[1] - a[1]).slice(0, 10);
  return rows.map(([name, at]) => {
    const watched = appState.pkLedger.some((row) => row.watched && row.key === name.toLocaleLowerCase());
    return `${watched ? '⚠️' : ''}${name} (${Math.max(0, Math.round((now - at) / 1000))} วิก่อน)`;
  }).join(', ');
}
async function processTelegramTransitions(profile, data) {
  core.rememberRecentFoes(profile.id, data);
  const character = (typeof data.characterName === 'string' ? data.characterName.trim() : '') || profile.characterName || profile.name || '';
  if (!character || character === '-') return;
  const transitionKey = `${profile.id}:${character}`;
  const state = appState.telegramTransitions.get(transitionKey) || { dead: false, storageFull: false, killerLookupAttempted: false };
  if (data.dead && !state.dead) {
    let cause = data.deathCause || 'ไม่ทราบ';
    let channelNumber = data.channel;
    let channelType = data.channelType;
    let region = data.region;
    let deathPk = data.deathPk;
    let deathPkLog = data.deathPkLog;
    if (cause === 'ไม่ทราบ' && data.deathCauseHidden) {
      cause = data.deathCauseHidden;
      data.deathCause = data.deathCauseHidden; data.deathKiller = data.deathKillerHidden || data.deathKiller;
      core.recordEvent(profile, 'info', `ตาย: อ่านสาเหตุจากหน้าต่างตายที่ถูก Save Mode บังได้ · ${cause}`);
    }
    if (cause === 'ไม่ทราบ' && data.screenSaver === true && !state.killerLookupAttempted) {
      // Save Mode hides the death window. Unlock it in the background (the tab is not
      // shown and background canvases stay suppressed), wait for the death window to
      // render, read the killer, then restore Save Mode.
      state.killerLookupAttempted = true;
      const generation = appState.pageGenerations.get(profile.id) || 0;
      const view = appState.gameViews.get(profile.id);
      let access;
      let lookupResult = '';
      const lookupStartedAt = Date.now();
      try {
        access = await core.acquireDashboardGameAccess(profile, `death-cause:${randomUUID()}`);
        if (!access.success) lookupResult = `ปลด Save Mode ไม่สำเร็จ: ${access.reason || 'unknown'}`;
        const deadline = Date.now() + 6000;
        while (access.success && Date.now() < deadline && view && !view.webContents.isDestroyed() && appState.gameViews.get(profile.id) === view
          && (appState.pageGenerations.get(profile.id) || 0) === generation) {
          const revealed = normalizeDashboardData(await view.webContents.executeJavaScript(DASHBOARD_POLL_SCRIPT, true));
          if (revealed?.channel && !channelNumber) { channelNumber = revealed.channel; channelType = revealed.channelType; }
          if (revealed?.region) { region = revealed.region; core.rememberRecentFoes(profile.id, { region: revealed.region }); }
          if (revealed?.deathPk) { deathPk = true; deathPkLog = revealed.deathPkLog || deathPkLog; }
          if (revealed?.deathCause || (revealed?.lifeState === 'dead' && revealed?.deathCauseHidden)) {
            cause = revealed.deathCause || revealed.deathCauseHidden;
            // Let the PK watcher count the killer from this same sample.
            data.deathCause = cause; data.deathKiller = revealed.deathKiller || revealed.deathKillerHidden || data.deathKiller;
            break;
          }
          if (revealed?.lifeState === 'alive') { lookupResult = 'ตัวละครฟื้นแล้วก่อนอ่านหน้าต่างตาย'; break; }
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        if (access.success && cause === 'ไม่ทราบ' && !lookupResult) lookupResult = 'ปลด Save Mode แล้ว แต่ไม่พบหน้าต่างสาเหตุการตายภายใน 6 วิ';
      } catch (error) { lookupResult = `อ่านสาเหตุไม่สำเร็จ: ${error.message || error}`; } finally {
        if (access?.success) {
          try {
            const released = await access.release();
            if (!released?.success && core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
          } catch { if (core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync'); }
        }
      }
      core.recordEvent(profile, cause === 'ไม่ทราบ' ? 'warning' : 'info', cause === 'ไม่ทราบ'
        ? `ตาย: ${lookupResult} (ใช้เวลา ${((Date.now() - lookupStartedAt) / 1000).toFixed(1)} วิ)` : `ตาย: ปลด Save Mode เบื้องหลังแล้วอ่านสาเหตุได้ · ${cause} (ใช้เวลา ${((Date.now() - lookupStartedAt) / 1000).toFixed(1)} วิ)`);
    }
    if (deathPk) data.deathPk = true; // the PK watcher reads this same sample next
    if (appState.telegramSettings.characterDeath) {
    const detail = deathPk ? `\nประเภท: ถูกผู้เล่นฆ่า (PK)${deathPkLog ? `\nบันทึก PK: ${deathPkLog}` : ''}` : '';
    const suspects = core.recentFoeSummary(profile.id);
    // Nearby players stay in the ☷ log only (not in the Telegram message).
    if (!region && !appState.lastKnownRegion.get(profile.id) && !profile.lastServer) core.recordEvent(profile, 'info', `ตาย: อ่านเซิร์ฟเวอร์ไม่ได้ · socket: ${data.socketHost || '-'}`);
    if (cause === 'ไม่ทราบ') core.recordEvent(profile, 'warning', `ตาย: อ่านสาเหตุไม่ได้ (Save Mode ${data.screenSaver === true ? 'เปิด' : 'ปิด'})${suspects ? ` · ใกล้ตัว: ${suspects}` : ''}`);
    // One line, e.g. "SEA CH8 (PK)" / "EUR CH3". "?" after the server = last value read, not read at death.
    const channel = Number.isSafeInteger(channelNumber) && channelNumber > 0 ? `CH${channelNumber}${channelType === 'pk' ? ' (PK)' : ''}` : 'CH?';
    const rememberedRegion = appState.lastKnownRegion.get(profile.id) || profile.lastServer || '';
    region = region || (rememberedRegion ? `${rememberedRegion}?` : '?');
    void core.sendTelegramMessage(`💀 ${character}\nสาเหตุ: ${cause}${detail}\n${region} ${channel}`);
    }
  }
  if (appState.telegramSettings.inventoryFull && data.storageVisible && data.storageFull && !state.storageFull) {
    void core.sendTelegramMessage(`🎒 คลังเต็ม\nตัวละคร: ${character}\n${data.storage ?? '—'} / ${data.storageMax ?? '—'}`);
  }
  if (data.lifeState === 'dead') state.dead = true;
  else if (data.lifeState === 'alive') { state.dead = false; state.killerLookupAttempted = false; }
  if (data.storageVisible && Number.isFinite(data.storage) && Number.isFinite(data.storageMax) && data.storageMax > 0) state.storageFull = data.storageFull;
  appState.telegramTransitions.set(transitionKey, state);
}
handle('telegram:get-settings', (event) => event.sender === appState.windowRef?.webContents ? core.publicTelegramSettings() : null);
handle('telegram:save-settings', async (event, raw = {}) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'คำขอไม่ถูกต้อง' };
  const next = {
    botToken: typeof raw.botToken === 'string' ? raw.botToken.trim().slice(0, 180) : appState.telegramSettings.botToken,
    chatId: typeof raw.chatId === 'string' ? raw.chatId.trim().slice(0, 100) : appState.telegramSettings.chatId,
    inventoryFull: raw.inventoryFull === true, characterDeath: raw.characterDeath === true,
  };
  if (!next.botToken && next.chatId || next.botToken && !next.chatId) return { success: false, message: 'กรอก Bot Token และ Chat ID ให้ครบ' };
  const tempPath = `${appState.telegramSettingsPath}.tmp`;
  try {
    await fs.writeFile(tempPath, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tempPath, appState.telegramSettingsPath);
    const credentialsChanged = appState.telegramSettings.botToken !== next.botToken || appState.telegramSettings.chatId !== next.chatId;
    const inventoryChanged = appState.telegramSettings.inventoryFull !== next.inventoryFull;
    const deathChanged = appState.telegramSettings.characterDeath !== next.characterDeath;
    appState.telegramSettings = next;
    if (credentialsChanged) appState.telegramTransitions.clear();
    else for (const state of appState.telegramTransitions.values()) {
      if (inventoryChanged) state.storageFull = false;
      if (deathChanged) state.dead = false;
    }
    return { success: true, settings: core.publicTelegramSettings() };
  } catch { return { success: false, message: 'บันทึกการตั้งค่า Telegram ไม่สำเร็จ' }; }
});
handle('telegram:test', async (event) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'คำขอไม่ถูกต้อง' };
  if (!appState.telegramSettings.botToken || !appState.telegramSettings.chatId) return { success: false, message: 'กรอก Bot Token และ Chat ID ก่อน' };
  return await core.sendTelegramMessage('✅ ทดสอบการแจ้งเตือน App Lumivara สำเร็จ')
    ? { success: true, message: 'ส่งข้อความทดสอบแล้ว' } : { success: false, message: 'ส่งข้อความไม่สำเร็จ ตรวจสอบ Bot Token, Chat ID และการเชื่อมต่อ' };
});

define({
  publicTelegramSettings, telegramRequest, sendTelegramMessage, rememberRecentFoes, recentFoeSummary,
  processTelegramTransitions,
});
