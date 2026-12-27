// Statistics, junk loot value and memory.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { readMemoryUsage, trimAccounts, processMemoryMb: statsProcessMb } = require('./memory-trimmer.cjs');
const { refreshRealMemory } = require('./real-memory.cjs');
const { fetchCharacter } = require('./inventory-sync.cjs');
const { classifyEvent: classifyStatsEvent, parseAmount: statsParseAmount } = require('./stats-recorder.cjs');
const { holdingsFromPlayer } = require('./junk-loot.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

function memoryEntries(accountId = null) {
  return appState.profiles
    .filter((profile) => !accountId || profile.id === accountId)
    .map((profile) => ({ accountId: profile.id, webContents: appState.gameViews.get(profile.id)?.webContents }))
    .filter((entry) => entry.webContents && !entry.webContents.isDestroyed());
}
// ---- Local statistics (stats page). Nothing leaves the computer. ----
const STATS_TICK_MS = 10_000;
const STATS_RAM_MS = 30_000;
const statsName = (profile) => profile?.characterName || profile?.name || profile?.id || '';
function statsRecordEvent(profile, level, message) {
  if (!appState.statsRecorder || !profile) return;
  const cat = classifyStatsEvent(message, level);
  if (cat) appState.statsRecorder.recordActivity({ accountId: profile.id, name: core.statsName(profile), cat, level, text: message });
}
function statsTick() {
  if (!appState.statsRecorder) return;
  const now = Date.now();
  const elapsedSec = appState.statsLastTickAt ? Math.min(60, (now - appState.statsLastTickAt) / 1000) : STATS_TICK_MS / 1000;
  appState.statsLastTickAt = now;
  void (async () => {
    for (const profile of appState.profiles) {
      const view = appState.gameViews.get(profile.id);
      const raw = appState.dashboardData.get(profile.id) || null;
      const fresh = raw && now - Date.parse(raw.sampledAt) <= 15_000;
      const online = Boolean(view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && core.isAllowedGameUrl(view.webContents.getURL()) && fresh);
      const farm = appState.autoFarmControllers.get(profile.id)?.snapshot();
      const phase = farm && farm.enabled !== false ? farm.phase || 'OFF' : 'OFF';
      try { await appState.statsRecorder.observeAccount({ accountId: profile.id, name: core.statsName(profile), online, data: fresh ? raw : null, phase, elapsedSec }); } catch { /* best effort */ }
      const info = appState.accountInfos.get(profile.id);
      const exact = statsParseAmount(info?.silverFull);
      const shown = /[kmb]/i.test(String(info?.silver || '')) ? NaN : statsParseAmount(info?.silver);
      // The HUD text can stand still in Save Mode; the socket value is used once the page has seen it change there.
      const amount = Number.isFinite(raw?.silverNow) ? raw.silverNow : Number.isFinite(exact) ? exact : shown;
      if (online && Number.isFinite(amount)) { try { await appState.statsRecorder.observeWallet({ accountId: profile.id, name: core.statsName(profile), amount }); } catch { /* best effort */ } }
    }
    if (now - appState.statsLastFlushAt >= 60_000) { appState.statsLastFlushAt = now; await appState.statsRecorder.flush(); }
  })();
}
async function statsRamSample() {
  if (!appState.statsRecorder) return;
  try {
    await refreshRealMemory();
    const metrics = app.getAppMetrics();
    const owners = new Map();
    const pidOf = (webContents) => { try { return webContents && !webContents.isDestroyed() ? webContents.getOSProcessId() : 0; } catch { return 0; } };
    if (appState.windowRef && !appState.windowRef.isDestroyed()) owners.set(pidOf(appState.windowRef.webContents), { key: 'dashboard', label: 'หน้าโปรแกรม (Dashboard)', kind: 'ui' });
    if (appState.drawerView) owners.set(pidOf(appState.drawerView.webContents), { key: 'drawer', label: 'แถบเครื่องมือข้างเกม', kind: 'ui' });
    for (const profile of appState.profiles) {
      const pid = pidOf(appState.gameViews.get(profile.id)?.webContents);
      if (pid) owners.set(pid, { key: `acc:${profile.id}`, label: `เกม: ${core.statsName(profile)}`, kind: 'game', accountId: profile.id });
    }
    const grouped = new Map();
    let totalMb = 0;
    for (const metric of metrics) {
      const mb = statsProcessMb(metric) || 0; totalMb += mb;
      const owner = owners.get(metric.pid) || (metric.type === 'Browser' ? { key: 'main', label: 'โปรแกรมหลัก (main)', kind: 'main' }
        : metric.type === 'GPU' ? { key: 'gpu', label: 'GPU', kind: 'gpu' }
        : metric.type === 'Tab' ? { key: 'other-tab', label: 'หน้าอื่น', kind: 'ui' } : { key: 'helper', label: 'บริการเสริม (network/audio ฯลฯ)', kind: 'helper' });
      const row = grouped.get(owner.key) || { ...owner, mb: 0, cpu: 0 };
      row.mb += mb; row.cpu += Number(metric.cpu?.percentCPUUsage) || 0;
      grouped.set(owner.key, row);
    }
    const processes = [...grouped.values()].map((row) => ({ ...row, cpu: Math.round(row.cpu * 10) / 10 }));
    const unlocked = appState.profiles.filter((profile) => appState.dashboardData.get(profile.id)?.screenSaver === false).map((profile) => profile.id);
    const names = Object.fromEntries(appState.profiles.map((profile) => [profile.id, core.statsName(profile)]));
    appState.statsRecorder.recordRam({ totalMb, processes, visible: appState.dashboardIsOpen ? 'dashboard' : appState.visibleAccountId || '', unlocked, names });
    void core.ramReturnTick();
  } catch (error) { console.warn('[App Lumivara] RAM stats sample failed:', error.message); }
}
// ---- Junk loot value (items picked up per hour, valued with the user's price table) ----
const JUNK_POLL_MS = 5 * 60_000;
const JUNK_BAG_MS = 5000; // bag check every 5 s (finer than 1 min so sales mid-minute do not hide pickups); a reading counts once the next page read confirms it
// Reads the ETC counts straight from the game's bag grid (already in the page; nothing is clicked or sent).
// Dev-only debug log (logs/junk-debug.log in the project folder): what the socket sent and what was counted, to check the numbers.
function junkDebug(profile, data, counted) {
  if (app.isPackaged) return;
  const lines = [];
  const stamp = new Date().toISOString();
  for (const row of data.bagTrace || []) lines.push(`${stamp} [${profile.characterName}] packet ${JSON.stringify(row)}`);
  if ((data.killTimes || []).length) lines.push(`${stamp} [${profile.characterName}] kills +${data.killTimes.length}`);
  for (const gain of data.bagGains || []) lines.push(`${stamp} [${profile.characterName}] gain ${gain.id} +${gain.n} (${gain.before} -> ${gain.after}, via ${gain.via}) at ${new Date(gain.at).toISOString()} map=${data.location?.mapKey || '-'} counted=${counted && counted[gain.id] ? 'yes' : 'no'}`);
  if (!lines.length) return;
  const dir = path.join(app.getAppPath(), 'logs');
  void fs.mkdir(dir, { recursive: true }).then(() => fs.appendFile(path.join(dir, 'junk-debug.log'), `${lines.join('\n')}\n`)).catch(() => {});
}
function junkObserveBag(profile, data) {
  if (!appState.junkLoot || !data?.bagItems || !profile.characterName) return;
  // (data.bagItems exists once the page has seen a full inventory on the socket)
  const now = Date.now();
  appState.junkBagReadAt.set(profile.id, now);
  // Real time: the page records every increase it sees on the socket (with its own time); each dashboard poll hands them over.
  void appState.junkLoot.addGains({ name: profile.characterName, gains: data.bagGains || [], kills: data.killTimes || [], bag: data.bagItems, now, mapKey: data.location?.mapKey, mapName: data.location?.mapName }).then((counted) => core.junkDebug(profile, data, counted)).catch(() => {});
}
async function junkPoll() {
  if (!appState.junkLoot || appState.junkPolling) return;
  appState.junkPolling = true;
  try {
    for (const profile of appState.profiles) {
      if (!profile.characterName || Date.now() - (appState.junkBagReadAt.get(profile.id) || 0) < 120_000) continue; // the game's own bag is read every few seconds; Explorer is only the fallback
      try { await appState.junkLoot.observe({ name: profile.characterName, holdings: holdingsFromPlayer(await fetchCharacter(profile.characterName)), source: 'explorer' }); } catch { /* Explorer busy or character hidden: try next round */ }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    await appState.junkLoot.flush();
  } finally { appState.junkPolling = false; }
}
handle('junk:summary', async (event, days = 1) => {
  if (event.sender !== appState.windowRef?.webContents || !appState.junkLoot) return null;
  return { ...(await appState.junkLoot.summary({ days: [1, 7, 30].includes(days) ? days : 1 })), catalog: await appState.junkLoot.catalog() };
});
handle('junk:rates', async (event) => {
  if (event.sender !== appState.windowRef?.webContents || !appState.junkLoot) return null;
  const rates = await appState.junkLoot.rates();
  // Say where each character's bag data comes from, so the card can explain a missing number.
  const now = Date.now();
  for (const profile of appState.profiles) {
    if (!profile.characterName) continue;
    const key = profile.characterName.toLowerCase();
    const source = now - (appState.junkBagReadAt.get(profile.id) || 0) < 30_000 ? 'game' : 'none';
    rates[key] = { perMin: null, ...(rates[key] || {}), source };
  }
  return rates;
});
handle('junk:export-prices', async (event) => {
  if (event.sender !== appState.windowRef?.webContents || !appState.junkLoot) return null;
  return JSON.stringify(await appState.junkLoot.exportPrices());
});
handle('junk:import-prices', async (event, text) => {
  if (event.sender !== appState.windowRef?.webContents || !appState.junkLoot || typeof text !== 'string' || text.length > 100_000) return -1;
  try { return await appState.junkLoot.importPrices(JSON.parse(text)); } catch { return -1; }
});
handle('junk:set-price', async (event, id, value) => {
  if (event.sender !== appState.windowRef?.webContents || !appState.junkLoot) return false;
  return appState.junkLoot.setPrice(String(id), value);
});
handle('junk:refresh', async (event) => {
  if (event.sender !== appState.windowRef?.webContents || !appState.junkLoot) return false;
  await core.junkPoll(); return true;
});
// Ranking by the value of what was picked up; the old farm meter numbers stay in the files but are not mixed in.
function statsWithFarmed(summary, farmed) {
  const byName = new Map(farmed.accounts.map((row) => [row.name.toLowerCase(), row]));
  const perHour = (row) => (row && row.ms >= 60_000 ? Math.round(row.value / (row.ms / 3_600_000)) : null);
  const toRow = (base, row) => ({ ...base, silver: row?.value || 0, net: (row?.value || 0) - base.deathLoss, silverPerHour: perHour(row) });
  const accounts = summary.accounts.map((base) => {
    const key = String(base.name || '').toLowerCase(); const row = byName.get(key); byName.delete(key);
    return toRow(base, row);
  });
  for (const row of byName.values()) accounts.push(toRow({ accountId: `name:${row.name}`, name: row.name, deathLoss: 0, deaths: 0, pkDeaths: 0, time: {} }, row));
  accounts.sort((a, b) => b.silver - a.silver);
  const spots = farmed.spots.map((row) => ({ spot: row.spot, silver: row.value, sec: row.ms / 1000, accounts: row.accounts, silverPerHour: perHour(row) })).sort((a, b) => b.silver - a.silver);
  return { ...summary, accounts, spots, totalSilver: accounts.reduce((sum, row) => sum + row.silver, 0), unpriced: farmed.unpriced };
}
handle('stats:summary', async (event, days = 1) => {
  if (event.sender !== appState.windowRef?.webContents || !appState.statsRecorder) return null;
  const summary = await appState.statsRecorder.summary({ days: [1, 7, 30].includes(days) ? days : 1 });
  if (!appState.junkLoot?.farmed) return summary; // junk-loot.cjs from before the restart
  return core.statsWithFarmed(summary, await appState.junkLoot.farmed({ from: summary.from, to: summary.to }));
});
handle('accounts:memory-usage', async (event) => {
  if (event.sender !== appState.windowRef?.webContents) return null;
  await refreshRealMemory();
  return readMemoryUsage(app, core.memoryEntries());
});
handle('accounts:trim-memory', async (event, accountId = null) => {
  if (event.sender !== appState.windowRef?.webContents) return { error: 'unauthorized' };
  if (appState.memoryTrimInFlight) return appState.memoryTrimInFlight;
  appState.memoryTrimInFlight = trimAccounts(app, core.memoryEntries(typeof accountId === 'string' ? accountId : null))
    .then((result) => {
      for (const item of result.accounts) {
        const profile = appState.profiles.find((entry) => entry.id === item.accountId);
        if (profile && Number.isFinite(item.freedMb)) core.recordEvent(profile, 'info', `ลด RAM: ${item.beforeMb} → ${item.afterMb} MB`);
      }
      return result;
    })
    .catch((error) => ({ error: error.message || 'trim-failed' }))
    .finally(() => { appState.memoryTrimInFlight = null; });
  return appState.memoryTrimInFlight;
});

define({
  memoryEntries, STATS_TICK_MS, STATS_RAM_MS, statsName, statsRecordEvent, statsWithFarmed, statsTick, statsRamSample, JUNK_POLL_MS,
  junkDebug, junkObserveBag, junkPoll,
});
