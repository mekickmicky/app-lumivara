// RAM usage reporting and live memory trimming for game WebContentsViews.
// Everything here is safe while the game is running: no reload, no storage/cookie
// clearing, so logins and in-game settings stay intact.

const { refreshRealMemory, realMemoryMb } = require('./real-memory.cjs');

const TRIM_SETTLE_MS = 1_500;
const TRIM_GAP_MS = 400;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Electron reports memory in KB. privateBytes exists on Windows only and is closest
// to what Task Manager shows as "Memory". On macOS the real number comes from real-memory.cjs (call
// refreshRealMemory first); the working set is only the fallback, because it leaves out compressed memory.
function processMemoryMb(metric) {
  const real = realMemoryMb(metric?.pid);
  if (real !== null) return Math.round(real);
  const memory = metric?.memory || {};
  const kb = Number.isFinite(memory.privateBytes) && memory.privateBytes > 0 ? memory.privateBytes : memory.workingSetSize;
  return Number.isFinite(kb) ? Math.round(kb / 1024) : null;
}

function readMemoryUsage(app, entries) {
  const metrics = app.getAppMetrics();
  const byPid = new Map(metrics.map((metric) => [metric.pid, metric]));
  const accounts = entries.map(({ accountId, webContents }) => {
    if (!webContents || webContents.isDestroyed()) return { accountId, mb: null };
    let pid = 0;
    try { pid = webContents.getOSProcessId(); } catch { pid = 0; }
    return { accountId, mb: processMemoryMb(byPid.get(pid)) };
  });
  let totalMb = 0;
  for (const metric of metrics) totalMb += processMemoryMb(metric) || 0;
  return { sampledAt: new Date().toISOString(), totalMb, accounts };
}

// Only uses the debugger when the page bridge already attached it; attaching here
// would break ensurePageBridge's attachment bookkeeping.
async function trimWebContents(webContents) {
  const steps = [];
  if (!webContents || webContents.isDestroyed()) return { success: false, reason: 'game-page-unavailable', steps };
  const debuggerApi = webContents.debugger;
  if (debuggerApi.isAttached()) {
    for (const [name, method, params] of [
      ['memory-pressure', 'Memory.simulatePressureNotification', { level: 'critical' }],
      ['gc', 'HeapProfiler.collectGarbage', undefined],
    ]) {
      try { await debuggerApi.sendCommand(method, params); steps.push(name); } catch { /* best effort */ }
    }
  }
  try { await webContents.session.clearCache(); steps.push('http-cache'); } catch { /* best effort */ }
  try { await webContents.session.clearHostResolverCache(); } catch { /* best effort */ }
  return { success: steps.length > 0, reason: steps.length ? '' : 'nothing-trimmed', steps };
}

async function trimAccounts(app, entries) {
  await refreshRealMemory({ maxAgeMs: 0 });
  const before = readMemoryUsage(app, entries);
  const results = [];
  for (const [index, entry] of entries.entries()) {
    if (index > 0) await pause(TRIM_GAP_MS);
    results.push({ accountId: entry.accountId, ...(await trimWebContents(entry.webContents)) });
  }
  await pause(TRIM_SETTLE_MS);
  await refreshRealMemory({ maxAgeMs: 0 });
  const after = readMemoryUsage(app, entries);
  const beforeById = new Map(before.accounts.map((item) => [item.accountId, item.mb]));
  const afterById = new Map(after.accounts.map((item) => [item.accountId, item.mb]));
  const completedAt = new Date().toISOString();
  return {
    completedAt,
    totalBeforeMb: before.totalMb,
    totalAfterMb: after.totalMb,
    accounts: results.map((result) => {
      const beforeMb = beforeById.get(result.accountId);
      const afterMb = afterById.get(result.accountId);
      return { ...result, beforeMb, afterMb, freedMb: Number.isFinite(beforeMb) && Number.isFinite(afterMb) ? beforeMb - afterMb : null, completedAt };
    }),
  };
}

module.exports = { readMemoryUsage, trimAccounts, trimWebContents, processMemoryMb };
