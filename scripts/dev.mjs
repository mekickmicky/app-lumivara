import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronBinary = require('electron');
const env = { ...process.env, LUMIVARA_APP_DEV: '1', VITE_DEV_SERVER_URL: 'http://127.0.0.1:5178' };

let electronProcess;
let restarting = false;
let stopped = false;

function launchElectron() {
  if (stopped) return;
  electronProcess = spawn(electronBinary, ['.'], { cwd: projectRoot, env, stdio: ['ignore', 'inherit', 'inherit'] });
  electronProcess.on('exit', (code, signal) => {
    electronProcess = null;
    if (!stopped && !restarting) {
      console.info(`[dev] Electron exited (${signal || code}); type r + Enter to open it again.`);
    }
  });
}

async function restartElectron() {
  if (restarting || stopped) return;
  restarting = true;
  if (electronProcess) {
    electronProcess.kill();
    await new Promise((resolve) => electronProcess?.once('exit', resolve) || resolve());
  }
  await delay(250);
  launchElectron();
  restarting = false;
}

async function shutdown() {
  if (stopped) return;
  stopped = true;
  electronProcess?.kill();
  await viteServer.close();
  process.exit(0);
}

const viteServer = await createServer({
  configFile: path.join(projectRoot, 'vite.config.mjs'),
  server: { host: '127.0.0.1', port: 5178, strictPort: true },
});
await viteServer.listen();
viteServer.printUrls();
launchElectron();

// Saving main-side code never restarts Electron: that would close every game page. The app loads new code by itself
// (desktop/main-core.cjs) and says in this terminal which files still need a restart.
console.info('[dev] Type r + Enter to restart the app. Saved code loads without closing the games.');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (text) => {
  if (!text.split(/\r?\n/).some((line) => line.trim().toLowerCase() === 'r')) return;
  console.info('[dev] Restarting the app.');
  void restartElectron();
});

process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
