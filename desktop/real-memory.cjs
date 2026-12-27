// Real memory per process on macOS: what Activity Monitor calls "Memory", with compressed and swapped pages.
// Electron's workingSetSize leaves those out, so a game page in Save Mode looked like 300 MB while it held 1.2 GB (2026-12-28).
// One `top` run covers every process and costs about half a CPU second, so a reading is kept and shared.
const { execFile } = require('node:child_process');

const MAX_AGE_MS = 25_000;
const UNIT_MB = { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 };
let mbByPid = new Map();
let readAt = 0;
let inFlight = null;
let failureLogged = false;

// top prints whole megabytes as "1184M", sometimes with + or - for "changed since the last sample".
function parseTopMemory(output) {
  const result = new Map();
  for (const line of String(output).split('\n')) {
    const match = line.trim().match(/^(\d+)\*?\s+(\d+(?:\.\d+)?)([BKMG])[+-]?$/);
    if (match) result.set(Number(match[1]), Number(match[2]) * UNIT_MB[match[3]]);
  }
  return result;
}
function runTop() {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/top', ['-l', '1', '-F', '-R', '-stats', 'pid,mem'], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => { if (error) reject(error); else resolve(stdout); });
  });
}
// true when the reading is usable. A failed reading is dropped, so callers fall back to Electron's number.
function refreshRealMemory({ maxAgeMs = MAX_AGE_MS, platform = process.platform, run = runTop } = {}) {
  if (platform !== 'darwin') return Promise.resolve(false);
  if (inFlight) return inFlight;
  if (readAt && Date.now() - readAt < maxAgeMs) return Promise.resolve(true);
  inFlight = Promise.resolve().then(run).then((output) => {
    const next = parseTopMemory(output);
    if (!next.size) throw new Error('top printed no process rows');
    mbByPid = next; readAt = Date.now(); failureLogged = false;
    return true;
  }).catch((error) => {
    mbByPid = new Map(); readAt = 0;
    if (!failureLogged) console.warn(`[App Lumivara] Real memory (/usr/bin/top) unavailable, showing Electron's lower number: ${error.message}`);
    failureLogged = true;
    return false;
  }).finally(() => { inFlight = null; });
  return inFlight;
}
const realMemoryMb = (pid) => mbByPid.get(pid) ?? null;

module.exports = { refreshRealMemory, realMemoryMb, parseTopMemory };
