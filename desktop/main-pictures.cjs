// Item pictures for the web page. The game's site does not let other sites show its pictures, so the page gets the ones this app
// has already saved (userData/item-icons), kept with the rest of the user's data on their own Cloudflare. About 3 kB each.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { downloadItemIcon, ICON_ID } = require('./inventory-sync.cjs');
const { core, appState, define } = require('./main-core.cjs');

const NEEDS_VERSION = 5; // of the Worker: the first one that keeps pictures
const BATCH = 40; const MAX_BYTES = 60_000; // the Worker refuses more

const picturesDir = () => path.join(app.getPath('userData'), 'item-icons');
const isWebp = (bytes) => bytes.length <= MAX_BYTES && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
async function savedPictures() {
  const names = await fs.readdir(picturesDir()).catch(() => []);
  return names.filter((name) => name.endsWith('.webp')).map((name) => name.slice(0, -5)).filter((id) => ICON_ID.test(id));
}
// The saved picture, else from the game's site, as the item pages of the app do. null: not there, not asked again until the app restarts.
async function pictureOf(id) {
  const file = path.join(picturesDir(), `${id}.webp`);
  let bytes = await fs.readFile(file).catch(() => null);
  if (!bytes) {
    bytes = await downloadItemIcon(id);
    if (bytes && isWebp(bytes)) { await fs.mkdir(picturesDir(), { recursive: true }); await fs.writeFile(file, bytes); }
  }
  return bytes && isWebp(bytes) ? bytes.toString('base64') : null;
}
// Sends what Cloudflare does not have yet: every saved picture, and the ones a web page asked for.
async function sendPictures() {
  if (!appState.syncEngine || appState.syncStoreVersion < NEEDS_VERSION || appState.picturesSending || appState.resetInProgress) return;
  appState.picturesSending = true;
  try {
    const { have, wanted } = await appState.syncEngine.post('/v1/pictures', { pictures: [] });
    const there = new Set(have);
    const ids = [...new Set([...await savedPictures(), ...wanted.filter((id) => ICON_ID.test(id))])].filter((id) => !there.has(id) && !appState.picturesMissing.has(id));
    for (let i = 0; i < ids.length; i += BATCH) {
      const pictures = [];
      for (const id of ids.slice(i, i + BATCH)) {
        const body = await pictureOf(id).catch(() => undefined); // undefined: no connection, tried again later
        if (body) pictures.push({ id, body }); else if (body === null) appState.picturesMissing.add(id);
      }
      if (pictures.length) await appState.syncEngine.post('/v1/pictures', { pictures });
    }
  } catch (error) { console.warn('[App Lumivara] Item pictures could not be sent:', error.code || '', error.message); }
  finally { appState.picturesSending = false; }
}
// wanted: what the web pages asked for, from the answer to the cards.
function picturesWanted(wanted) {
  if (Array.isArray(wanted) && wanted.some((id) => !appState.picturesMissing.has(id))) void core.sendPictures();
}

define({ sendPictures, picturesWanted });
