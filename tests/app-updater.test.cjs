const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVersions, evaluateRelease } = require('../desktop/app-updater.cjs');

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

test('main process uses electron-updater only for NSIS installs', () => {
  const fs = require('node:fs');
  const main = fs.readFileSync(require('node:path').join(__dirname, '..', 'desktop', 'main-update.cjs'), 'utf8');
  assert.match(main, /app-update\.yml/);
  assert.match(main, /require\('electron-updater'\)/);
  assert.match(main, /quitAndInstall\(true, true\)/);
});
