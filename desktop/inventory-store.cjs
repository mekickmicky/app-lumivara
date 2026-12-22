const fs = require('node:fs/promises');
const path = require('node:path');

function safeFileName(name) {
  return Buffer.from(String(name).toLowerCase(), 'utf8').toString('hex').slice(0, 120);
}

async function writeSnapshot(dir, snapshot) {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${safeFileName(snapshot.characterName)}.json`);
  await fs.writeFile(`${file}.tmp`, JSON.stringify(snapshot), { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}

async function readAllSnapshots(dir) {
  let names;
  try { names = await fs.readdir(dir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const snapshots = [];
  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    try {
      const value = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
      if (value && typeof value.characterName === 'string' && Array.isArray(value.gear)) snapshots.push(value);
    } catch { /* skip unreadable snapshot */ }
  }
  return snapshots;
}

// Removes one character's saved items. Returns false when there was nothing saved.
async function deleteSnapshot(dir, characterName) {
  try { await fs.unlink(path.join(dir, `${safeFileName(characterName)}.json`)); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

module.exports = { writeSnapshot, readAllSnapshots, deleteSnapshot, safeFileName };
