'use strict';
// Sets up the sync store on the user's own Cloudflare account through Cloudflare's API: one D1 database, one Worker, its
// workers.dev address and a key for this computer. Every step looks first and only makes what is missing, so running it
// again (after an error, on the second computer, or for an update) goes on with what is already there.
// The Cloudflare token is only used here; it is not kept, logged or put in an error message.
const { createHash, randomBytes } = require('node:crypto');
const worker = require('./cloud-worker.cjs'); // { version, source }, made from cloud/worker.js by build.py

const API = 'https://api.cloudflare.com/client/v4';
const NAME = 'lumivara-sync'; // the Worker and the database
const COMPATIBILITY_DATE = '2026-11-01';
const REQUEST_MS = 30_000;
const ANSWER_MS = 120_000; // a new workers.dev address needs a moment before it answers
const STEPS = ['account', 'database', 'worker', 'address', 'device', 'check'];
const TABLES = [
  'CREATE TABLE IF NOT EXISTS docs (key TEXT PRIMARY KEY, rev INTEGER NOT NULL, mtime INTEGER NOT NULL, device TEXT NOT NULL, enc TEXT NOT NULL, deleted INTEGER NOT NULL, value TEXT NOT NULL, push TEXT NOT NULL) WITHOUT ROWID',
  'CREATE UNIQUE INDEX IF NOT EXISTS docs_rev ON docs (rev)',
  'CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL, seen INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS pushes (device TEXT PRIMARY KEY, id TEXT NOT NULL, results TEXT NOT NULL)', // the last push of each computer
  // The web page: what each computer shows now, one-time codes, and the phones that may look (version 2)
  'CREATE TABLE IF NOT EXISTS live (device TEXT PRIMARY KEY, at INTEGER NOT NULL, value TEXT NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS links (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS viewers (hash TEXT PRIMARY KEY, created INTEGER NOT NULL, expires INTEGER NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS pin (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, salt TEXT NOT NULL, rounds INTEGER NOT NULL)', // one row, or none
  'CREATE TABLE IF NOT EXISTS guesses (who TEXT PRIMARY KEY, fails INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID', // wrong PINs in a row, by connection
  'CREATE TABLE IF NOT EXISTS pictures (id TEXT PRIMARY KEY, body TEXT) WITHOUT ROWID', // item pictures; without body: a page asked for it (version 5)
  'CREATE TABLE IF NOT EXISTS keys (hash TEXT PRIMARY KEY, device TEXT NOT NULL, created INTEGER NOT NULL)',
];

function cloudError(code, detail = '') { return Object.assign(new Error(detail || code), { code }); }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createCloudSetup({ token, fetchImpl = fetch }) {
  // missing: true gives null for "not there" instead of an error.
  async function api(method, path, { body, form, missing = false } = {}) {
    let response;
    try {
      response = await fetchImpl(`${API}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(REQUEST_MS),
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(form ? { body: form } : body ? { body: JSON.stringify(body) } : {}) });
    } catch { throw cloudError('offline'); }
    const answer = await response.json().catch(() => null);
    if (response.ok && answer?.success !== false) return answer?.result ?? null;
    const first = answer?.errors?.[0] || {};
    if (missing && (response.status === 404 || first.code === 10007)) return null;
    const detail = `${first.message || `HTTP ${response.status}`}${first.code ? ` (${first.code})` : ''}`;
    if (response.status === 401) throw cloudError('token', detail);
    if (response.status === 403) throw cloudError('permission', detail);
    if (response.status === 429) throw cloudError('busy', detail);
    throw Object.assign(cloudError('cloudflare', detail), { status: response.status, number: first.code });
  }

  const accounts = async () => ((await api('GET', '/accounts?per_page=50')) || []).map(({ id, name }) => ({ id, name }));

  async function database(account) {
    const find = async () => ((await api('GET', `/accounts/${account}/d1/database?name=${NAME}&per_page=100`)) || []).find((item) => item.name === NAME)?.uuid;
    const id = await find() || (await api('POST', `/accounts/${account}/d1/database`, { body: { name: NAME, primary_location_hint: 'apac' } }))?.uuid;
    if (!id) throw cloudError('cloudflare', 'D1 did not give the id of the database');
    for (const sql of TABLES) await query(account, id, sql);
    return id;
  }
  const query = (account, id, sql, params = []) => api('POST', `/accounts/${account}/d1/database/${id}/query`, { body: { sql, params } });

  // An older or missing Worker is sent; a newer one (from a newer app on the other computer) stays.
  async function script(account, databaseId) {
    const settings = await api('GET', `/accounts/${account}/workers/scripts/${NAME}/settings`, { missing: true });
    if (settings) {
      const bindings = settings.bindings || [];
      const store = bindings.find((item) => item.type === 'd1' && item.name === 'DB');
      if (!store) throw cloudError('foreign'); // someone else's Worker with this name: never overwritten
      const version = Number(bindings.find((item) => item.name === 'VERSION')?.text) || 0;
      if (version >= worker.version && (store.database_id || store.id) === databaseId) return;
    }
    const form = new FormData();
    form.set('metadata', JSON.stringify({ main_module: 'worker.js', compatibility_date: COMPATIBILITY_DATE,
      bindings: [{ type: 'd1', name: 'DB', database_id: databaseId }, { type: 'plain_text', name: 'VERSION', text: String(worker.version) }] }));
    form.set('worker.js', new File([worker.source], 'worker.js', { type: 'application/javascript+module' }));
    await api('PUT', `/accounts/${account}/workers/scripts/${NAME}`, { form });
  }

  async function address(account) {
    let name = (await api('GET', `/accounts/${account}/workers/subdomain`, { missing: true }))?.subdomain;
    for (let attempt = 0; !name; attempt += 1) {
      const wanted = `lumi-${randomBytes(5).toString('hex')}`;
      try { name = (await api('PUT', `/accounts/${account}/workers/subdomain`, { body: { subdomain: wanted } }))?.subdomain || wanted; }
      catch (error) { if (error.number !== 10031 || attempt >= 3) throw error; } // 10031: the name is taken
    }
    await api('POST', `/accounts/${account}/workers/scripts/${NAME}/subdomain`, { body: { enabled: true, previews_enabled: false } });
    return `https://${NAME}.${name}.workers.dev`;
  }

  async function deviceKey(account, databaseId, device) {
    const key = randomBytes(32).toString('base64url');
    await query(account, databaseId, 'INSERT INTO keys (hash, device, created) VALUES (?1, ?2, ?3)', [createHash('sha256').update(key).digest('hex'), device, Date.now()]);
    return key;
  }

  // hello: asks the new store with the new key; it throws while the address does not answer yet.
  // A key that was in use before and is refused now will not be accepted later either, so that is told at once.
  async function check(hello, stopped, wasUsed) {
    const until = Date.now() + ANSWER_MS;
    for (;;) {
      try { return await hello(); } catch (error) {
        if (wasUsed && error.code === 'unauthorized') throw error;
        if (stopped() || Date.now() > until) throw cloudError('no-answer', error.message);
        await wait(4000);
      }
    }
  }

  // known: what this computer already uses ({ url, key }), kept when the store turns out to be the same one.
  // save(settings) is called before the check, so a key that is in the store is never lost.
  async function run({ account, device, known, onStep, save, hello, stopped = () => false }) {
    const step = async (name, work) => {
      if (stopped()) throw cloudError('stopped');
      onStep(name);
      return work();
    };
    const databaseId = await step('database', () => database(account));
    await step('worker', () => script(account, databaseId));
    const url = await step('address', () => address(account));
    const newKey = async () => { const next = { url, key: await deviceKey(account, databaseId, device) }; await save(next); return next; };
    const wasUsed = known?.url === url && Boolean(known.key);
    let settings = await step('device', () => (wasUsed ? known : newKey()));
    let answer;
    try { answer = await step('check', () => check(() => hello(settings), stopped, wasUsed)); }
    catch (error) {
      if (error.code !== 'unauthorized') throw error;
      settings = await step('device', newKey);
      answer = await step('check', () => check(() => hello(settings), stopped, false));
    }
    return { settings, answer };
  }
  return { accounts, run };
}

module.exports = { createCloudSetup, cloudError, STEPS, WORKER_VERSION: worker.version };
