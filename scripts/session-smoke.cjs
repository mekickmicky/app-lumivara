const { app, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumivara-session-smoke-'));
app.setPath('userData', userDataDir);
app.on('quit', () => fs.rmSync(userDataDir, { recursive: true, force: true }));

async function run() {
  const testId = randomUUID();
  const accountA = session.fromPartition(`persist:lumivara-account-${testId}-a`);
  const accountB = session.fromPartition(`persist:lumivara-account-${testId}-b`);
  const url = 'https://lumivaraonline.com/';
  const name = 'lumivara_session_probe';

  await accountA.cookies.set({ url, name, value: 'account-a' });
  await accountB.cookies.set({ url, name, value: 'account-b' });

  const [cookiesA, cookiesB] = await Promise.all([
    accountA.cookies.get({ url, name }),
    accountB.cookies.get({ url, name }),
  ]);
  if (cookiesA.length !== 1 || cookiesA[0].value !== 'account-a'
    || cookiesB.length !== 1 || cookiesB[0].value !== 'account-b') {
    throw new Error('Account sessions did not keep their cookies separate');
  }

  console.log('PASS: Electron keeps the two account cookie stores separate');
}

app.whenReady().then(run).catch((error) => {
  console.error('FAIL:', error);
  process.exitCode = 1;
}).finally(() => app.quit());
