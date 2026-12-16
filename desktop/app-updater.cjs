const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const UPDATE_REPO = 'mekickmicky/app-lumivara';
const ASSET_PATTERN = /^Lumivara-.+-win\.zip$/;
const MAX_REDIRECTS = 5;

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value || '').trim());
  return match ? match.slice(1).map(Number) : null;
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

// Picks the newest-release info only when it is a stable, strictly newer version with a Windows zip asset.
function evaluateRelease(release, currentVersion) {
  if (!release || release.draft || release.prerelease) return { status: 'none' };
  const latest = String(release.tag_name || '').replace(/^v/, '');
  const cmp = compareVersions(latest, currentVersion);
  if (cmp === null) return { status: 'invalid', tag: release.tag_name };
  const asset = (release.assets || []).find((item) => ASSET_PATTERN.test(item.name || '') && item.browser_download_url);
  if (cmp <= 0) return { status: 'current', latest };
  if (!asset) return { status: 'no-asset', latest, url: release.html_url };
  return {
    status: 'available', latest, notes: String(release.body || '').slice(0, 1500),
    url: release.html_url, asset: { name: asset.name, url: asset.browser_download_url, size: Number(asset.size) || 0 },
  };
}

function get(url, headers, redirects = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:') return reject(new Error('อนุญาตเฉพาะ HTTPS'));
    const req = https.get(target, { headers: { 'User-Agent': 'Lumivara-Updater', ...headers } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error('redirect มากเกินไป'));
        return resolve(get(new URL(res.headers.location, target).toString(), headers, redirects - 1));
      }
      resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(new Error('หมดเวลาเชื่อมต่อ')));
    req.on('error', reject);
  });
}

async function fetchLatestRelease(repo = UPDATE_REPO) {
  const res = await get(`https://api.github.com/repos/${repo}/releases/latest`, { Accept: 'application/vnd.github+json' });
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (res.statusCode === 404) return null;
  if (res.statusCode !== 200) throw new Error(`GitHub ตอบ ${res.statusCode}`);
  return JSON.parse(text);
}

async function checkForUpdate(currentVersion, repo = UPDATE_REPO) {
  return evaluateRelease(await fetchLatestRelease(repo), currentVersion);
}

async function downloadAsset(asset, destination, onProgress) {
  const res = await get(asset.url, { Accept: 'application/octet-stream' });
  if (res.statusCode !== 200) { res.resume(); throw new Error(`ดาวน์โหลดไม่สำเร็จ (${res.statusCode})`); }
  const total = Number(res.headers['content-length']) || asset.size || 0;
  let received = 0;
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  const out = fs.createWriteStream(destination);
  await new Promise((resolve, reject) => {
    res.on('data', (chunk) => { received += chunk.length; if (total && onProgress) onProgress(received / total); });
    res.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    res.pipe(out);
  });
  if (asset.size && received !== asset.size) throw new Error('ไฟล์ที่ดาวน์โหลดมาไม่ครบ');
  return destination;
}

function psQuote(value) { return `'${String(value).replace(/'/g, "''")}'`; }

// Script runs after the app exits: waits for every process from the app folder to end,
// expands the zip, copies over the app folder, and always relaunches (old version if the copy failed).
// Result goes to update-result.txt next to the zip so the next launch can report a failure.
function buildWindowsUpdateScript({ pid, zipPath, appDir, exeName, stagingDir, logPath, resultPath }) {
  const baseDir = zipPath.replace(/[\\/][^\\/]*$/, '');
  const log = logPath || `${baseDir}\\update.log`;
  const result = resultPath || `${baseDir}\\update-result.txt`;
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$pidToWait = ${Number(pid)}`,
    `$zip = ${psQuote(zipPath)}`,
    `$appDir = ${psQuote(appDir)}`,
    `$exe = ${psQuote(exeName)}`,
    `$staging = ${psQuote(stagingDir)}`,
    `$log = ${psQuote(log)}`,
    `$result = ${psQuote(result)}`,
    "function Log($m) { Add-Content -LiteralPath $log -Value ((Get-Date -Format 's') + ' ' + $m) -Encoding UTF8 }",
    // Match the app folder plus a trailing backslash, so a sibling folder with the same prefix
    // (e.g. Lumivara-1.1.8 next to Lumivara) is never force-stopped.
    "$appPrefix = $appDir.TrimEnd('\\') + '\\'",
    "function AppProcs { Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($appPrefix, [StringComparison]::OrdinalIgnoreCase) } }",
    'Set-Content -LiteralPath $log -Value "update start pid=$pidToWait" -Encoding UTF8',
    '$relaunch = $false',
    'try {',
    '  Log "extracting"',
    '  if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }',
    '  Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '  [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $staging)',
    '  $relaunch = $true',
    '  Log "extracted, waiting for app to exit"',
    '  for ($i = 0; $i -lt 120; $i++) { if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 500 }',
    '  for ($i = 0; $i -lt 40; $i++) { if (-not (AppProcs)) { break }; Start-Sleep -Milliseconds 500 }',
    "  $left = AppProcs; if ($left) { Log ('force-stopping ' + (($left | ForEach-Object { $_.Id }) -join ',')); $left | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 }",
    '  $source = $staging',
    "  if (-not (Test-Path (Join-Path $source $exe))) { $inner = Get-ChildItem $staging -Directory | Where-Object { Test-Path (Join-Path $_.FullName $exe) } | Select-Object -First 1; if ($inner) { $source = $inner.FullName } }",
    "  if (-not (Test-Path (Join-Path $source $exe))) { throw 'ไม่พบไฟล์โปรแกรมใน ZIP' }",
    '  $rc = robocopy $source $appDir /E /R:10 /W:2 /NP /NFL /NDL /NJH /NJS',
    '  $code = $LASTEXITCODE',
    '  if ($code -ge 8) { Log ($rc | Out-String); throw "คัดลอกไฟล์ไม่สำเร็จ (robocopy $code) อาจมีไฟล์ถูกเปิดค้างอยู่" }',
    "  Set-Content -LiteralPath $result -Value 'ok' -Encoding UTF8",
    '  Log "copied ok"',
    '  Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue',
    '  Remove-Item -Force $zip -ErrorAction SilentlyContinue',
    '} catch {',
    '  Log ("failed: " + $_.Exception.Message)',
    "  Set-Content -LiteralPath $result -Value ('failed: ' + $_.Exception.Message) -Encoding UTF8",
    '} finally {',
    '  if ($relaunch) { Start-Process -FilePath (Join-Path $appDir $exe) -WorkingDirectory $appDir }',
    '}',
  ].join('\r\n');
}

// Reads and clears the result the update script left behind. Returns null when there is nothing to report.
function consumeUpdateResult(resultPath) {
  let text;
  try { text = fs.readFileSync(resultPath, 'utf8').replace(/^\ufeff/, '').trim(); } catch { return null; }
  try { fs.unlinkSync(resultPath); } catch {}
  if (!text) return null;
  return text.startsWith('failed') ? { ok: false, detail: text.replace(/^failed:\s*/, '') } : { ok: true };
}


// Polls the update log until a line matches one of the patterns, the child exits, or time runs out.
async function waitForUpdateLog(logPath, { ready, failed, timeoutMs, exited, intervalMs = 300 }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let text = '';
    try { text = fs.readFileSync(logPath, 'utf8'); } catch {}
    const failure = failed && text.split(/\r?\n/).find((line) => failed.test(line));
    if (failure) return { status: 'failed', text, line: failure };
    if (ready.test(text)) return { status: 'ready', text };
    if (exited && exited()) return { status: 'exited', text, exit: exited() };
    if (Date.now() >= deadline) return { status: 'timeout', text };
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

module.exports = {
  UPDATE_REPO, ASSET_PATTERN, parseVersion, compareVersions, evaluateRelease,
  checkForUpdate, downloadAsset, buildWindowsUpdateScript, consumeUpdateResult, waitForUpdateLog,
};
