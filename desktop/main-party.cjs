// Party Sync, dungeon setup, packet capture.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { batterySaverIdleScript } = require('./low-resource-settings.cjs');
const { createPartySync } = require('./party-sync.cjs');
const { dungeonSetupScript, normalizeTicketAmount } = require('./dungeon-setup.cjs');
const { analyzeCapture } = require('./packet-capture.cjs');
const { lanternBoonsScript } = require('./lantern-boons.cjs');
const { core, appState, handle, on, define } = require('./main-core.cjs');

// ---- Party Sync (basic mirror of the leader's clicks and keys) ----
function partySyncView(accountId) {
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !core.isAllowedGameUrl(view.webContents.getURL())) return null;
  return view;
}
function partySyncName(profile) {
  return String(appState.dashboardData.get(profile.id)?.characterName || profile.characterName || profile.name || '').trim();
}
function normalizePartySyncConfig(raw, requireKnown = true) {
  const known = (id) => !requireKnown || appState.profiles.some((profile) => profile.id === id);
  const members = [...new Set((Array.isArray(raw?.members) ? raw.members : []).filter((id) => typeof id === 'string' && id && known(id)))];
  const leaderId = typeof raw?.leaderId === 'string' && members.includes(raw.leaderId) ? raw.leaderId : '';
  // Saves that do not mention lanternEnabled (e.g. adding a member) keep the current value.
  const lanternEnabled = typeof raw?.lanternEnabled === 'boolean' ? raw.lanternEnabled : appState.partySyncConfig?.lanternEnabled === true;
  return { members, leaderId, lanternEnabled };
}
function partySyncPublicState() {
  const state = appState.partySync?.snapshot() || { active: false, leaderId: null, members: [] };
  return { members: [...appState.partySyncConfig.members], leaderId: appState.partySyncConfig.leaderId, active: state.active,
    activeLeaderId: state.leaderId, activeMembers: state.members.map((member) => member.accountId),
    lanternEnabled: appState.partySyncConfig.lanternEnabled === true, lantern: Object.fromEntries(appState.lanternStatus) };
}
async function syncLanternBoons() {
  const want = appState.partySyncViewOpen && appState.partySyncConfig.lanternEnabled === true;
  let changed = false;
  for (const profile of appState.profiles) {
    const view = core.partySyncView(profile.id);
    const inList = appState.partySyncConfig.members.includes(profile.id);
    if (!view || view.webContents.isLoadingMainFrame()) { if (appState.lanternStatus.delete(profile.id)) changed = true; continue; }
    if (!inList && !appState.lanternStatus.has(profile.id)) continue;
    try {
      const status = await view.webContents.executeJavaScript(lanternBoonsScript(want && inList), true);
      const previous = appState.lanternStatus.get(profile.id);
      if (want && inList) {
        const next = { name: core.partySyncName(profile), count: Number(status?.count) || 0, lastChoice: String(status?.lastChoice || ''), inLantern: status?.inLantern === true };
        if (previous && next.count > previous.count) core.recordEvent(profile, 'info', `พรตะเกียง: เลือก ${next.lastChoice}`);
        if (JSON.stringify(previous) !== JSON.stringify(next)) changed = true;
        appState.lanternStatus.set(profile.id, next);
      } else if (appState.lanternStatus.delete(profile.id)) changed = true;
    } catch { /* page busy; next sweep */ }
  }
  if (changed) core.publishPartySync();
}
function publishPartySync() { core.send('accounts:party-sync', core.partySyncPublicState()); }
async function savePartySyncConfig(next) {
  const previousMembers = appState.partySyncConfig.members;
  appState.partySyncConfig = core.normalizePartySyncConfig(next);
  // Taken out of the list: give the account its 1-minute idle Save Mode back.
  for (const id of previousMembers.filter((member) => !appState.partySyncConfig.members.includes(member))) {
    appState.partyIdleSaverApplied.delete(id);
    const view = core.partySyncView(id);
    if (view && !view.webContents.isLoadingMainFrame()) void view.webContents.executeJavaScript(batterySaverIdleScript('1'), true).catch(() => {});
  }
  await fs.writeFile(appState.partySyncConfigPath, JSON.stringify(appState.partySyncConfig, null, 2));
  core.publishPartySync();
  void core.syncLanternBoons();
}
const CLOSE_GAME_WINDOWS_SCRIPT = `(async () => {
  const hidden = (element) => {
    if (!element || element.hidden || element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return true;
    const style = getComputedStyle(element);
    return style.display === 'none' || style.visibility === 'hidden' || element.getClientRects().length === 0;
  };
  const closed = [];
  for (let pass = 0; pass < 3; pass += 1) {
    const buttons = [...document.querySelectorAll('button[data-close]')].filter((button) => !hidden(button) && !button.disabled);
    if (!buttons.length) break;
    for (const button of buttons) {
      const name = button.getAttribute('data-close') || '';
      if (/battery|saver|settings-confirm/i.test(name)) continue;
      button.click();
      closed.push(name);
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  return { closed: [...new Set(closed)] };
})()`;
function createPartySyncController() {
  return createPartySync({
    // Members come from the saved "ปาร์ตี้ sync" list; accounts whose game tab is not open are skipped.
    listCandidates: (leaderId) => {
      const leader = appState.profiles.find((item) => item.id === leaderId);
      const chosen = appState.partySyncConfig.members.filter((id) => id !== leaderId).map((id) => appState.profiles.find((item) => item.id === id)).filter(Boolean);
      // An account in a World Boss transaction (preparing, in the room, walking back) must never get the leader's clicks.
      const inBoss = chosen.filter((profile) => appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id));
      if (leader && inBoss.length) core.recordEvent(leader, 'warning', `Party Sync: ข้ามบัญชีที่กำลังทำ World Boss · ${inBoss.map((profile) => core.partySyncName(profile)).join(', ')}`);
      const ready = chosen.filter((profile) => !inBoss.includes(profile) && core.partySyncView(profile.id) && appState.pageBridgeLifecycles.has(profile.id)
        && appState.gameViews.get(profile.id).webContents.debugger.isAttached());
      const skipped = chosen.filter((profile) => !ready.includes(profile) && !inBoss.includes(profile));
      if (leader && skipped.length) core.recordEvent(leader, 'warning', `Party Sync: ข้ามบัญชีที่ยังไม่ได้เปิดแท็บเกม · ${skipped.map((profile) => core.partySyncName(profile)).join(', ')}`);
      return ready.map((profile) => ({ id: profile.id, name: core.partySyncName(profile) || profile.id }));
    },
    prepareMember: async (memberId, leaderId) => {
      const view = core.partySyncView(memberId);
      const leaderView = core.partySyncView(leaderId);
      const memberProfile = appState.profiles.find((item) => item.id === memberId);
      if (!view || !memberProfile || !appState.pageBridgeLifecycles.has(memberId) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
      if (appState.worldBossTransactions.has(memberId) || appState.worldBossPreparations.has(memberId)) return { success: false, reason: 'world-boss-transaction-active' };
      const debuggerApi = view.webContents.debugger;
      if (appState.autoFarmControllers.get(memberId)?.snapshot()?.enabled) {
        appState.dashboardFarmOneShot.delete(memberId);
        await appState.autoFarmControllers.get(memberId).stop();
        core.recordEvent(memberProfile, 'warning', 'Party Sync: ปิดโหมดกลับจุดฟามของสมาชิก (สมาชิกเดินตามหัวหน้า)');
      }
      // Same size as the leader, so a click at (x, y) hits the same spot (hidden views keep their own bounds).
      if (leaderView && memberId !== appState.visibleAccountId) view.setBounds(leaderView.getBounds());
      // Canvas stays hidden on synced members, but with opacity:0 instead of visibility:hidden,
      // because a visibility:hidden canvas cannot receive the mirrored clicks.
      await core.evaluateBridgeRequest(debuggerApi, { requestId: randomUUID(), action: 'partySyncCanvasInput', enabled: true }, 5000).catch(() => {});
      // (Background hiding itself is owned by syncBackgroundCanvases(); setting it here raced with
      // tab selection and left the selected tab's canvas hidden.)
      if (memberProfile.automation?.farmConfig?.canvasDisabled === true) {
        core.recordEvent(memberProfile, 'warning', 'Party Sync: Canvas ถูกปิดแบบถอดออก (Ctrl+C) คลิกบนแผนที่จะไม่ทำงาน');
      }
      // Canvas only (user 2026-12-15): no blocking Save Mode unlock and no Esc. If the account is
      // still in Save Mode, the maintenance queue is asked to take it out in the background.
      appState.dashboardMaintenance?.request(memberId, 'mode-sync');
      // Close every open game window by its own close button (Esc would open game settings).
      const closed = await view.webContents.executeJavaScript(CLOSE_GAME_WINDOWS_SCRIPT, true).catch(() => null);
      if (closed?.closed?.length) core.recordEvent(memberProfile, 'info', `Party Sync: ปิดหน้าต่าง ${closed.closed.join(', ')}`);
      return { success: true };
    },
    releaseMember: async (memberId) => {
      const view = core.partySyncView(memberId);
      if (!view) return;
      if (appState.pageBridgeLifecycles.has(memberId) && view.webContents.debugger.isAttached()) {
        await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'partySyncCanvasInput', enabled: false }, 5000).catch(() => {});
      }
      // Sync off: no forced Save Mode any more; while the party tab is open the accounts stay out of
      // Save Mode (canvas hidden), and switching back to "บัญชี" restores the normal Save Mode rules.
      appState.dashboardMaintenance?.request(memberId, 'mode-sync');
    },
    notifyLeader: (leaderId, payload) => {
      const view = core.partySyncView(leaderId);
      if (view) view.webContents.send('accounts:party-sync:state', payload);
    },
    viewSize: (accountId) => {
      const view = core.partySyncView(accountId);
      if (!view) return null;
      const bounds = view.getBounds();
      return bounds.width > 0 && bounds.height > 0 ? { width: bounds.width, height: bounds.height } : null;
    },
    send: async (accountId, method, params) => {
      const view = core.partySyncView(accountId);
      if (!view || !view.webContents.debugger.isAttached()) throw new Error('debugger-unavailable');
      appState.automationMouseDispatches.add(view.webContents);
      try { await view.webContents.debugger.sendCommand(method, params); }
      finally { appState.automationMouseDispatches.delete(view.webContents); }
    },
    log: (accountId, level, message) => {
      const profile = appState.profiles.find((item) => item.id === accountId);
      if (profile) core.recordEvent(profile, level, message);
    },
  });
}
async function togglePartySync(pressedBy) {
  if (!appState.partySync) appState.partySync = core.createPartySyncController();
  // The leader is the account marked 👑 in the list; without one, the account the hotkey was pressed in.
  const configuredLeader = appState.profiles.find((item) => item.id === appState.partySyncConfig.leaderId);
  const profile = appState.partySync.snapshot().active ? (appState.profiles.find((item) => item.id === appState.partySync.snapshot().leaderId) || pressedBy)
    : (configuredLeader || pressedBy);
  if (!profile) return { success: false, reason: 'no-party-sync-leader' };
  // Never start Sync from a leader that is in a World Boss transaction: its clicks would drive everyone into the boss flow.
  const leaderInBoss = !appState.partySync.snapshot().active && (appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id));
  const result = leaderInBoss ? { success: false, reason: 'หัวหน้ากำลังทำ World Boss · เปิด Sync หลังจบบอส' } : await appState.partySync.toggle(profile.id);
  core.refreshPartyAutoDesired();
  core.publishPartySync();
  const state = appState.partySync.snapshot();
  const label = state.active ? `เปิด · ${result.reason} · ${(result.members || []).join(', ')}` : `ปิด · ${result.reason}`;
  core.recordEvent(profile, result.success ? 'info' : 'warning', `Party Sync: ${result.success ? label : result.reason}`);
  if (!result.success) {
    const view = core.partySyncView(profile.id);
    if (view) view.webContents.send('accounts:party-sync:state', { leader: false, count: 0, names: [], error: result.reason });
  }
  return result;
}
handle('accounts:party-sync:get', (event) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-party-sync' };
  return { success: true, ...core.partySyncPublicState() };
});
handle('accounts:party-sync:save', async (event, raw) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-party-sync' };
  try { await core.savePartySyncConfig(raw); return { success: true, ...core.partySyncPublicState() }; }
  catch (error) { return { success: false, reason: error.message || 'party-sync-save-failed' }; }
});
handle('accounts:party-sync:toggle', async (event) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-party-sync' };
  const pressedBy = appState.profiles.find((item) => item.id === appState.visibleAccountId) || null;
  try { const result = await core.togglePartySync(pressedBy); return { ...result, ...core.partySyncPublicState() }; }
  catch (error) { return { success: false, reason: error.message || 'party-sync-toggle-failed', ...core.partySyncPublicState() }; }
});
handle('accounts:packet-capture', async (event, command) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-packet-capture' };
  if (command === 'status') return { success: true, active: Boolean(appState.packetCaptureAccountId), accountId: appState.packetCaptureAccountId };
  if (command === 'start') {
    if (appState.packetCaptureAccountId) return { success: false, reason: 'กำลังดักอยู่แล้ว' };
    const accountId = (appState.visibleAccountId && !appState.dashboardIsOpen ? appState.visibleAccountId : null) || appState.partySyncConfig.leaderId || appState.visibleAccountId;
    const view = accountId ? core.partySyncView(accountId) : null;
    if (!view || !appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'เปิดแท็บเกมของตัวที่จะดักก่อน' };
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'packetCaptureStart' }, 5000).catch((error) => ({ success: false, reason: error.message }));
    if (!result?.success) return { success: false, reason: result?.reason || 'เริ่มดักไม่สำเร็จ' };
    appState.packetCaptureAccountId = accountId;
    const profile = appState.profiles.find((item) => item.id === accountId);
    return { success: true, active: true, accountId, name: profile ? core.partySyncName(profile) : '' };
  }
  if (command === 'stop') {
    const accountId = appState.packetCaptureAccountId;
    if (!accountId) return { success: false, reason: 'ยังไม่ได้เริ่มดัก' };
    appState.packetCaptureAccountId = null;
    const view = core.partySyncView(accountId);
    if (!view || !view.webContents.debugger.isAttached()) return { success: false, reason: 'หน้าเกมปิดหรือรีโหลดไปแล้ว ข้อมูลที่ดักหาย' };
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'packetCaptureStop' }, 30000).catch((error) => ({ success: false, reason: error.message }));
    if (!result?.success || !result.captured) return { success: false, reason: result?.reason || 'อ่านข้อมูลที่ดักไม่ได้' };
    const profile = appState.profiles.find((item) => item.id === accountId);
    const location = appState.dashboardData.get(accountId) || {};
    const report = analyzeCapture(result.captured, { character: profile ? core.partySyncName(profile) : '', map: location.mapName || location.map || '' });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `capture-${stamp}.json`;
    const dirs = [path.join(app.getPath('userData'), 'packet-captures')];
    if (!app.isPackaged) dirs.push(path.join(app.getAppPath(), 'packet-captures'));
    const saved = [];
    for (const dir of dirs) {
      try { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, fileName), JSON.stringify(report, null, 2)); saved.push(path.join(dir, fileName)); }
      catch (error) { console.warn('[App Lumivara] Packet capture could not be saved:', error.message); }
    }
    if (!saved.length) return { success: false, reason: 'บันทึกไฟล์ไม่สำเร็จ' };
    if (profile) core.recordEvent(profile, 'info', `ดัก packet: ${report.totals.packets} packet · action ${report.totals.actionPackets} · ${saved[0]}`);
    return { success: true, active: false, file: saved.at(-1), totals: report.totals, types: report.types.map(({ type, count, kind }) => ({ type, count, kind })) };
  }
  return { success: false, reason: 'unknown-command' };
});
handle('accounts:dungeon-setup', async (event, payload = {}) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-dungeon-setup' };
  const restore = payload.restore === true;
  const amount = restore ? 0 : normalizeTicketAmount(payload.amount);
  if (!restore && !amount) return { success: false, reason: 'ใส่จำนวนใบดันเป็นจำนวนเต็ม 1-999' };
  if (!appState.partySyncConfig.members.length) return { success: false, reason: 'ยังไม่มีบัญชีใน list ปาร์ตี้ sync' };
  if (appState.dungeonSetupInFlight) return { success: false, reason: 'กำลังตั้งค่าอยู่' };
  appState.dungeonSetupInFlight = true;
  const results = [];
  try {
    for (const id of appState.partySyncConfig.members) {
      const profile = appState.profiles.find((item) => item.id === id);
      if (!profile) continue;
      const name = core.partySyncName(profile) || profile.id;
      const view = core.partySyncView(id);
      if (!view || view.webContents.isLoadingMainFrame() || !appState.pageBridgeLifecycles.has(id)) { results.push({ accountId: id, name, success: false, message: 'ยังไม่ได้เปิดแท็บเกม' }); continue; }
      if (appState.worldBossTransactions.has(id) || appState.worldBossPreparations.has(id)) { results.push({ accountId: id, name, success: false, message: 'กำลังเข้า World Boss' }); continue; }
      let access = null;
      try {
        access = await core.acquireDashboardGameAccess(profile, `dungeon-setup:${randomUUID()}`);
        if (!access.success) { results.push({ accountId: id, name, success: false, message: `ปลด Save Mode ไม่ได้ · ${access.reason || ''}` }); continue; }
        const raw = await view.webContents.executeJavaScript(dungeonSetupScript(restore, amount), true);
        const result = { accountId: id, name, success: raw?.success === true, message: String(raw?.message || 'ไม่ทราบผล').slice(0, 300) };
        results.push(result);
        core.recordEvent(profile, result.success ? 'info' : 'warning', `ลงดัน ${restore ? 'คืนค่า' : 'เตรียม'}: ${result.message}`);
      } catch (error) {
        results.push({ accountId: id, name, success: false, message: error.message || 'dungeon-setup-failed' });
      } finally {
        if (access?.success) await access.release().catch(() => {});
      }
    }
  } finally { appState.dungeonSetupInFlight = false; }
  return { success: results.length > 0 && results.every((row) => row.success), results };
});
async function applyPartyIdleSaver(partyOpen, onlyMissing = false) {
  const mode = partyOpen ? 'never' : '1';
  for (const id of appState.partySyncConfig.members) {
    const profile = appState.profiles.find((item) => item.id === id);
    const view = core.partySyncView(id);
    if (!profile || !view || view.webContents.isLoadingMainFrame()) continue;
    const generation = appState.pageGenerations.get(id) || 0;
    const applied = appState.partyIdleSaverApplied.get(id);
    if (onlyMissing && applied?.mode === mode && applied.generation === generation) continue;
    try {
      const result = await view.webContents.executeJavaScript(batterySaverIdleScript(mode), true);
      if (result?.success) appState.partyIdleSaverApplied.set(id, { mode, generation });
      else if (onlyMissing) continue;
      if (!result?.success) core.recordEvent(profile, 'warning', `Save Mode อัตโนมัติ (${mode}): ${result?.reason || 'ตั้งค่าไม่สำเร็จ'}`);
      else if (result.changed) core.recordEvent(profile, 'info', `Save Mode อัตโนมัติ: ${partyOpen ? 'ปิด' : '1 นาที'}`);
    } catch (error) { if (!onlyMissing) core.recordEvent(profile, 'warning', `Save Mode อัตโนมัติ: ${error.message || 'failed'}`); }
  }
}
on('accounts:party-sync:view', (event, open) => {
  if (event.sender !== appState.windowRef?.webContents) return;
  const next = open === true;
  if (next === appState.partySyncViewOpen) return;
  appState.partySyncViewOpen = next;
  void core.applyPartyIdleSaver(next);
  void core.syncLanternBoons();
  // Party tab open -> list accounts leave Save Mode (canvas hidden instead); back -> normal Save Mode rules.
  for (const id of appState.partySyncConfig.members) if (appState.gameViews.has(id)) appState.dashboardMaintenance?.request(id, 'mode-sync');
  if (!next && appState.partySync?.snapshot().active) {
    void appState.partySync.disable('sidebar-accounts').then(() => {
      core.refreshPartyAutoDesired();
      core.publishPartySync();
      const leader = appState.profiles.find((item) => item.id === appState.partySync.snapshot().leaderId) || appState.profiles.find((item) => item.id === appState.visibleAccountId);
      if (leader) core.recordEvent(leader, 'info', 'Party Sync: ปิด · สลับกลับไปหน้าบัญชี');
    });
  }
});
on('accounts:party-sync:input', (event, raw) => {
  if (!appState.partySync) return;
  const entry = [...appState.gameViews.entries()].find(([, view]) => view.webContents === event.sender);
  if (!entry || !appState.partySync.isLeader(entry[0]) || !core.isAllowedGameUrl(event.sender.getURL())) return;
  appState.partySync.handleInput(entry[0], raw);
});

define({
  partySyncView, partySyncName, normalizePartySyncConfig, partySyncPublicState, syncLanternBoons, publishPartySync,
  savePartySyncConfig, createPartySyncController, togglePartySync, applyPartyIdleSaver,
});
