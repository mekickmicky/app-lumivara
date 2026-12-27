// When to give one account's memory back by closing and reopening its game page (the doing is in main-ram-return.cjs).
// Measured 2026-12-28 on one account: trimming gave back 88 MB after 10 min, a reload nothing, close + reopen about 410 MB.
const { execFile } = require('node:child_process');

const MIN_PAGE_MB = 1100;
const GLOBAL_GAP_MS = 10 * 60_000;
const ACCOUNT_GAP_MS = 2 * 60 * 60_000; // each login can cost 500 silver (storage read) and stops farming for a moment
const PRESSURE_WARNING = 2; // kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical
const PRESSURE_SAMPLES = 2; // in a row, so one short spike does nothing

// Largest page first. `accounts` = [{ id, mb, busy }], busy = reason text or ''.
function returnCandidates(accounts, { now, lastRunAt = 0, lastByAccount = new Map() }) {
  if (lastRunAt && now - lastRunAt < GLOBAL_GAP_MS) return [];
  return accounts.filter(({ id, mb, busy }) => !busy && Number.isFinite(mb) && mb >= MIN_PAGE_MB
    && !(lastByAccount.has(id) && now - lastByAccount.get(id) < ACCOUNT_GAP_MS))
    .sort((a, b) => b.mb - a.mb);
}
function readPressureLevel({ platform = process.platform, run = execFile } = {}) {
  if (platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 5000 }, (error, stdout) => {
      const level = Number(String(stdout || '').trim());
      if (error) reject(error); else if (![1, 2, 4].includes(level)) reject(new Error(`unexpected pressure level "${stdout}"`)); else resolve(level);
    });
  });
}

module.exports = { returnCandidates, readPressureLevel, MIN_PAGE_MB, GLOBAL_GAP_MS, ACCOUNT_GAP_MS, PRESSURE_WARNING, PRESSURE_SAMPLES };
