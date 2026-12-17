const https = require('node:https');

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

module.exports = {
  UPDATE_REPO, ASSET_PATTERN, parseVersion, compareVersions, evaluateRelease, checkForUpdate,
};
