// Makes desktop/lab-loop-page.cjs from the Lab Loop extension's lab-loop.js:
//   node scripts/make-lab-loop.mjs ../lab-loop/lab-loop.js
// The steps in the game stay the extension's own code. The panel in the page and the user list (character names sent to
// Cloudflare) are left out; the drawer reads and changes the settings through window.__labLoop.app instead.
// Every cut has to match, so a changed extension stops here and never gives a half-right file.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = process.argv[2];
if (!source) { console.error('Usage: node scripts/make-lab-loop.mjs <path to lab-loop.js>'); process.exit(1); }
const out = process.argv[3] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop', 'lab-loop-page.cjs');
let code = await readFile(source, 'utf8');

const once = (text, from = 0) => {
  const at = code.indexOf(text, from);
  if (at < 0 || code.indexOf(text, at + 1) >= 0) throw new Error(`Expected exactly once in lab-loop.js: ${text}`);
  return at;
};
const swap = (text, next) => { const at = once(text); code = code.slice(0, at) + next + code.slice(at + text.length); };
const cut = (from, to, next = '') => { const start = once(from); const end = once(to); if (end < start) throw new Error(`Wrong order: ${from}`); code = code.slice(0, start) + next + code.slice(end); };
const dropLine = (pattern) => {
  const found = code.match(new RegExp(pattern.source, 'gm')) || [];
  if (found.length > 1) throw new Error(`More than one line: ${pattern}`);
  code = code.replace(new RegExp(`${pattern.source}\\n`, 'm'), '');
};

// The app part: same settings and same after-effects as the extension's panel.
const APP = `  // ---- แผงของแอป (drawer) ----
  let panel = null;
  const buildPanel = () => ({ host: { isConnected: true } });
  let panelStatus = '';
  const render = (status) => { if (status !== undefined) panelStatus = status; };
  const inGame = () => !!self.id && !!document.getElementById('hud');
  // กำลังคุมตัวละครอยู่ แอปจะหยุดคุม Auto, Save Mode, กลับจุดฟาร์ม, PK, World Boss ของบัญชีนี้ระหว่างนี้
  const busy = () => {
    if (!inGame()) return false;
    const opt = settings();
    const here = area();
    if (here === TOWN) return !!opt.role && !allFull();
    return here === LAB && (!!opt.role || opt.tank || opt.priest || opt.checkAuto || opt.dash || opt.lateLead || opt.hunt.length > 0);
  };
  const LIMITS = {
    wipeLimit: [1, 99, CFG.wipeLimit], stuckMin: [CFG.stuckMinLow, CFG.stuckMinHigh, CFG.stuckMin],
    followDist: [3, 60, CFG.followDist], swapFew: [1, CFG.tankFewerMax, CFG.tankFewer],
    tankStand: [1, CFG.tankStandMax, CFG.tankStand],
  };
  const APP_SWITCHES = ['checkAuto', 'longSwap', 'stuckLeave', ...SWITCHES];
  const snapshot = () => {
    if (!inGame()) return { ready: false };
    const opt = settings();
    return {
      ready: true, id: self.id, name: self.name || '', busy: busy(), opt, status: panelStatus, lastLeave, wipes: wipes.count,
      runs: [runsLeft(1), runsLeft(2)], runsMax: RUNS_MAX, floorNow: floorNow(opt),
      texts: { divine: divine.text, hunt: hunt.text, tank: tank.text, prep: prep.text, follow: opt.role === 'member' && opt.follow ? follow.text : '' },
      jobs: JOBS, baseJobs: BASE_JOBS, swapJobs: swapJobs(), jobNames: Object.fromEntries([...opt.hunt, opt.swapJob, opt.stuckJob].filter(Boolean).map((job) => [job, jobName(job)])),
      limits: LIMITS, squareMs: CFG.tankSquareGoMs, items: PREP.map(({ id, name, max }) => ({ id, name, max })),
    };
  };
  const change = (id, patch) => {
    if (!inGame() || id !== self.id || !patch || typeof patch !== 'object') return false; // เปลี่ยนตัวละครไปแล้ว
    const next = {};
    const has = (name) => Object.hasOwn(patch, name);
    for (const name of APP_SWITCHES) if (typeof patch[name] === 'boolean') next[name] = patch[name];
    for (const [name, [low, high, normal]] of Object.entries(LIMITS)) {
      if (!has(name)) continue;
      const value = patch[name] === '' || patch[name] === null ? NaN : Math.round(Number(patch[name]));
      next[name] = Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : normal;
    }
    if (['', 'leader', 'member'].includes(patch.role)) next.role = patch.role;
    if ([1, 2].includes(patch.floor)) next.floor = patch.floor;
    if (CFG.tankSquareGoMs.includes(patch.squareMs)) next.squareMs = patch.squareMs;
    for (const name of ['swapJob', 'stuckJob']) if (typeof patch[name] === 'string') next[name] = patch[name];
    if (Array.isArray(patch.hunt)) next.hunt = [...new Set(patch.hunt)].filter((job) => JOBS.some(([known]) => known === job));
    if (PREP.some((item) => item.id === patch.refill?.item) && ['low', 'amount'].includes(patch.refill.key) && Number.isFinite(patch.refill.value)) {
      next.refill = settings().refill;
      next.refill[patch.refill.item][patch.refill.key] = patch.refill.value;
    }
    if (!Object.keys(next).length) return false;
    save(next);
    if ('role' in next) { walk = null; if (!next.role) run = newRun(); }
    if ('prepBuy' in next) shop.fails = {}; // ปิดเปิดใหม่ = ให้ลองซื้อใหม่ได้
    if ('hunt' in next) hunt.settled = null;
    if ('swapJob' in next || 'swapFew' in next) { tank.stay = false; tank.swapAt = 0; }
    if ('stuckJob' in next) tank.duelRest = 0;
    return true;
  };

`;
cut('  // ---- แผงควบคุม ----\n', '  const step = () => {\n', APP);

// The user list stays out of the app (user 2027-01-02).
if (code.includes('labloop:seen')) {
  // The block has stood in two places: after the steps (1.0.50 with sending) and before the panel (the version after it).
  if (code.includes('  // ---- ส่งชื่อตัวละครที่ใช้อยู่ ----\n')) cut('  // ---- ส่งชื่อตัวละครที่ใช้อยู่ ----\n', '  // ---- แผงของแอป (drawer) ----\n');
  else cut('  // ส่งชื่อตัวละครไปหน้ารายชื่อผู้ใช้', '  setInterval(tick, CFG.tickMs);\n');
  dropLine(/^ {2}setInterval\(.*shareStep.*$/);
  dropLine(/^ {4}shareEveryMs:.*$/);
  dropLine(/^ {4}shareRetryMs:.*$/);
}
// On other maps the app's own Auto toggle decides; the extension would switch Auto off there again and again.
swap('if (autoFromLab && here && opt.checkAuto && isAuto())', 'if (autoFromLab && here && opt.checkAuto && busy() && isAuto())');
swap('  window.__labLoop = { state:', '  window.__labLoop = { app: { busy, snapshot, change }, state:');
for (const word of ['labloop:', 'shareStep', 'workers.dev', 'fetch(', 'attachShadow', 'chrome.']) if (code.includes(word)) throw new Error(`Must not be in the app: ${word}`);
await writeFile(out, `// Made by scripts/make-lab-loop.mjs from the Lab Loop extension (lab-loop.js). Do not edit here: change the extension and run
// that script again. Runs inside the game page before the game's own code; an account takes a new version when its game is
// switched off and on.
/* eslint-disable */
function labLoopPage() {
  if (window.top !== window || location.protocol !== 'https:' || !/(^|\\.)lumivaraonline\\.com$/.test(location.hostname)) return;
${code.trimEnd()}
}

// A mistake in Lab Loop must never keep the app's own page bridge from loading.
const labLoopPageSource = () => \`try { (\${labLoopPage})(); } catch (error) { console.error('[Lab Loop]', error); }\\n\`;

module.exports = { labLoopPageSource };
`);
console.log(`Written: ${out}`);
