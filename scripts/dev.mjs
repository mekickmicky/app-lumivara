import { spawn } from 'node:child_process';
import { statSync, watch } from 'node:fs';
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
  electronProcess = spawn(electronBinary, ['.'], { cwd: projectRoot, env, stdio: 'inherit' });
  electronProcess.on('exit', (code, signal) => {
    electronProcess = null;
    if (!stopped && !restarting) {
      console.info(`[dev] Electron exited (${signal || code}); waiting for main-process changes.`);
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

for (const file of ['desktop/main.cjs', 'desktop/preload.cjs', 'desktop/drawer-preload.cjs', 'desktop/game-page-bridge.cjs', 'desktop/world-boss-controller.cjs', 'desktop/junk-loot.cjs', 'desktop/junk-catalog.json', 'desktop/junk-maps.json', 'desktop/junk-default-prices.json']) {
  const watchedPath = path.join(projectRoot, file);
  let lastModified = statSync(watchedPath).mtimeMs;
  watch(watchedPath, { persistent: true }, () => {
    let modified;
    try { modified = statSync(watchedPath).mtimeMs; } catch { return; }
    if (modified === lastModified) return;
    lastModified = modified;
    console.info(`[dev] Restarting Electron after ${file} changed.`);
    void restartElectron();
  });
}

process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
