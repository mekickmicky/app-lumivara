const fs = require('node:fs/promises');
const path = require('node:path');

async function writeProfileStore(filePath, profiles, fileSystem = fs) {
  const snapshot = JSON.stringify({ version: 1, profiles }, null, 2);
  await fileSystem.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  await fileSystem.writeFile(temporaryPath, snapshot, { mode: 0o600 });
  await fileSystem.rename(temporaryPath, filePath);
}

async function readProfileStore(filePath, fileSystem = fs) {
  const stored = JSON.parse(await fileSystem.readFile(filePath, 'utf8'));
  return Array.isArray(stored.profiles) ? stored.profiles : [];
}

module.exports = { writeProfileStore, readProfileStore };
