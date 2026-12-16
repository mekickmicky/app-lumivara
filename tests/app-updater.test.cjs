const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVersions, evaluateRelease, buildWindowsUpdateScript } = require('../desktop/app-updater.cjs');

const asset = { name: 'Lumivara-1.1.3-win.zip', browser_download_url: 'https://github.com/x/y/releases/download/v1.1.3/Lumivara-1.1.3-win.zip', size: 10 };

test('compares three-part versions numerically', () => {
  assert.equal(compareVersions('1.1.10', '1.1.9'), 1);
  assert.equal(compareVersions('v1.1.2', '1.1.2'), 0);
  assert.equal(compareVersions('1.0.9', '1.1.0'), -1);
  assert.equal(compareVersions('abc', '1.1.0'), null);
});

test('offers only newer stable releases that include a Windows zip', () => {
  assert.equal(evaluateRelease({ tag_name: 'v1.1.3', assets: [asset] }, '1.1.2').status, 'available');
  assert.equal(evaluateRelease({ tag_name: 'v1.1.2', assets: [asset] }, '1.1.2').status, 'current');
  assert.equal(evaluateRelease({ tag_name: 'v1.1.3', assets: [] }, '1.1.2').status, 'no-asset');
  assert.equal(evaluateRelease({ tag_name: 'v1.1.3', prerelease: true, assets: [asset] }, '1.1.2').status, 'none');
  assert.equal(evaluateRelease({ tag_name: 'latest', assets: [asset] }, '1.1.2').status, 'invalid');
});

test('update script escapes quotes and relaunches the app', () => {
  const script = buildWindowsUpdateScript({ pid: 42, zipPath: "C:\\t'mp\\u.zip", appDir: 'C:\\Lumivara', exeName: 'Lumivara.exe', stagingDir: 'C:\\t\\s' });
  assert.match(script, /'C:\\t''mp\\u\.zip'/);
  assert.match(script, /Start-Process/);
});

test('update script waits for all app processes, logs, and always relaunches', () => {
  const script = buildWindowsUpdateScript({ pid: 7, zipPath: 'C:\\Temp\\lumivara-update\\Lumivara-1.1.6-win.zip', appDir: 'C:\\Lumivara', exeName: 'Lumivara.exe', stagingDir: 'C:\\Temp\\s' });
  assert.match(script, /StartsWith\(\$appPrefix/);
  assert.ok(script.includes("$appPrefix = $appDir.TrimEnd('\\') + '\\'"), 'sibling folders with the same name prefix are not matched');
  assert.match(script, /Stop-Process -Force/);
  assert.match(script, /'C:\\Temp\\lumivara-update\\update-result\.txt'/);
  assert.ok(script.indexOf('} finally {') < script.lastIndexOf('Start-Process'));
  assert.ok(script.indexOf('$relaunch = $true') < script.indexOf('extracted, waiting'));
});

test('consumeUpdateResult reports a failure once and then clears it', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { consumeUpdateResult } = require('../desktop/app-updater.cjs');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), 'update-result.txt');
  assert.equal(consumeUpdateResult(file), null);
  fs.writeFileSync(file, '\ufefffailed: locked file\r\n');
  assert.deepEqual(consumeUpdateResult(file), { ok: false, detail: 'locked file' });
  assert.equal(consumeUpdateResult(file), null);
  fs.writeFileSync(file, 'ok');
  assert.deepEqual(consumeUpdateResult(file), { ok: true });
});

test('waitForUpdateLog resolves on ready, failure, child exit, or timeout', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { waitForUpdateLog } = require('../desktop/app-updater.cjs');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), 'update.log');
  const opts = { ready: /extracted, waiting/, failed: /failed:/, timeoutMs: 200, intervalMs: 20 };
  assert.equal((await waitForUpdateLog(file, opts)).status, 'timeout');
  assert.equal((await waitForUpdateLog(file, { ...opts, exited: () => 'code 1' })).status, 'exited');
  fs.writeFileSync(file, 'update start\nx failed: boom\n');
  assert.equal((await waitForUpdateLog(file, opts)).line, 'x failed: boom');
  fs.writeFileSync(file, 'update start\nextracted, waiting for app to exit\n');
  assert.equal((await waitForUpdateLog(file, opts)).status, 'ready');
});
