'use strict';
// Talks to the sync store (cloud/worker.js) and keeps track of what both sides have. What a document means is up to `docs`:
//   collect({ own, ready, known, only }) -> Map(key -> { kind, value })   what this computer has now (value null: remove it)
//   kindOf(key), mergeField(key)
//   guarded(key)              true: most of it missing at once is a damaged file, not a person deleting
//   busy(key)                 true: the document cannot be put in right now, it stays waiting
//   apply(key, value, whole)  puts a merged document in; must be readable through collect afterwards. whole: nothing of what is here stays
//   emptied(key)              true: a list the store does not have is emptied here when this computer takes over everything
//   store(key, value)         keeps a document that belongs to another computer (its statistics); null removes it
// Kinds: merge = joined entry by entry; newest = the one with the later value.stamp; own = written by one computer only.
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const { hashOf, mergeMaps, isMap, lostTooMuch } = require('./sync-merge.cjs');

const gzip = promisify(zlib.gzip); const gunzip = promisify(zlib.gunzip);
const GZIP_FROM = 20_000;
const MAX_VALUE = 1_900_000;
const BATCH_BYTES = 1_500_000; const BATCH_DOCS = 40;
const MAX_TEXT = 60_000_000; // unpacked size of one document
const REQUEST_MS = 30_000;
const PUSH_GAP_MS = 30_000; // one document is not sent more often than this ...
const PUSHES_PER_HOUR = 40; // ... nor this often, whatever goes wrong, so a day never gets near the free quota
const ORDER = ['acct/', 'presets']; // the others refer to accounts and presets
const rank = (key) => { const index = ORDER.findIndex((prefix) => key.startsWith(prefix)); return index < 0 ? ORDER.length : index; };

const newState = (device) => ({ version: 1, device, cursor: 0, base: {}, inbox: {}, dirtyAt: {}, ignored: [], localPending: {}, sending: null });

async function encode(value) {
  const text = JSON.stringify(value);
  return text.length < GZIP_FROM ? { enc: 'json', value: text } : { enc: 'gz', value: (await gzip(text)).toString('base64') };
}
async function decode(row) {
  return JSON.parse(row.enc === 'gz' ? (await gunzip(Buffer.from(row.value, 'base64'), { maxOutputLength: MAX_TEXT })).toString('utf8') : row.value);
}

function syncError(code, detail = '') { return Object.assign(new Error(detail || code), { code }); }

function createSyncEngine({ url, key, state, saveState, docs, fetchImpl = fetch, now = Date.now, warn = console.warn }) {
  const pushes = new Map(); // key -> times of the last hour
  let running = null; let closed = false;

  async function call(method, path, body) {
    let response;
    try {
      response = await fetchImpl(`${url}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(REQUEST_MS),
        headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch (error) { throw syncError('offline', error.message); }
    if (response.status === 401) throw syncError('unauthorized');
    const answer = await response.json().catch(() => null);
    if (!response.ok || !answer) throw Object.assign(syncError(response.status === 429 || response.status === 503 ? 'quota' : 'server', answer?.message || answer?.error || `HTTP ${response.status}`), { status: response.status });
    return answer;
  }
  const hello = (name, platform, count = false) => call('POST', '/v1/hello', { device: state.device, name, platform, ...(count ? { count } : {}) });
  const leave = () => call('POST', '/v1/leave', { device: state.device });

  const post = (path, body) => call('POST', path, { ...body, device: state.device }); // for the web page (main-live.cjs)

  const ownerOf = (docKey) => docKey.split('/')[1];
  // all: everything the store has, also what this computer wrote itself (after an answer got lost, or the store was emptied).
  async function pull(all = false) {
    const seen = new Set();
    if (all) state.cursor = 0;
    for (let page = 0; page < 200; page += 1) {
      const answer = await call('GET', `/v1/changes?since=${state.cursor}&device=${encodeURIComponent(state.device)}`);
      for (const row of answer.rows) {
        let value = null;
        seen.add(row.key);
        if (!row.deleted) {
          try { value = await decode(row); } catch (error) { warn(`[sync] ${row.key} is unreadable: ${error.message}`); continue; }
          if (!isMap(value)) continue;
        }
        if (docs.kindOf(row.key) === 'own') {
          if (ownerOf(row.key) === state.device) state.base[row.key] = { rev: row.rev, hash: value ? hashOf(value) : '' };
          else await docs.store(row.key, value);
        } else state.inbox[row.key] = { rev: row.rev, mtime: row.mtime, value, ...(state.inbox[row.key]?.whole ? { whole: true } : {}) };
      }
      state.cursor = answer.cursor;
      await saveState(); // what arrived is on disk before the store is told (by the cursor) not to send it again
      if (!answer.more) break;
    }
    if (!all) return seen;
    for (const [docKey, base] of Object.entries(state.base)) if (!seen.has(docKey)) Object.assign(base, { rev: 0, hash: '?' }); // gone from the store: send it again
    await saveState();
    return seen;
  }
  // This computer takes everything as the store has it, instead of joining it with what is here. Only reads from the store.
  // Documents that cannot be put in yet (a farming account) keep `whole` while they wait. Fails as a whole: then nothing changed.
  async function takeAll() {
    const before = structuredClone(state);
    try {
      state.sending = null; // not sent yet: it is replaced now. Already sent: the store has it.
      const seen = await pull(true);
      if (![...seen].some((docKey) => docs.kindOf(docKey) === 'merge')) throw syncError('empty');
      for (const [docKey, item] of await docs.collect()) if (item.kind === 'merge' && !seen.has(docKey) && docs.emptied(docKey)) state.inbox[docKey] = { rev: 0, mtime: 0, value: {} };
      for (const [docKey, row] of Object.entries(state.inbox)) if (docs.kindOf(docKey) === 'merge' && row.value) row.whole = true;
      delete state.takeAll;
      await saveState();
    } catch (error) {
      Object.assign(state, before);
      if (error.code === 'empty') delete state.takeAll;
      await saveState();
      throw error;
    }
  }

  async function takeInbox() {
    const waiting = Object.keys(state.inbox).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    let changed = false;
    for (const docKey of waiting) {
      const row = state.inbox[docKey];
      const kind = docs.kindOf(docKey);
      if (!kind) { delete state.inbox[docKey]; changed = true; continue; } // from a newer version of the app
      if (docs.busy(docKey)) continue;
      const mine = (await docs.collect({ only: docKey })).get(docKey);
      const base = state.base[docKey];
      const remote = row.value || {};
      try {
        if (kind === 'newest') {
          const untouched = mine && base?.hash === hashOf(mine.value); // not changed here since the last agreement
          if (row.value && (!mine || untouched || (Number(remote.stamp) || 0) > (Number(mine.value.stamp) || 0))) await docs.apply(docKey, remote);
          state.base[docKey] = { rev: row.rev, hash: hashOf(remote) };
        } else {
          const local = mine?.value;
          const merged = local && !row.whole ? mergeMaps({ base: base?.value, local, remote, localIsLater: Boolean(base) && (state.dirtyAt[docKey] || 0) > row.mtime, mergeField: docs.mergeField(docKey), guard: docs.guarded(docKey) }) : remote;
          if (!local || hashOf(merged) !== hashOf(local)) await docs.apply(docKey, merged, row.whole === true);
          state.base[docKey] = { rev: row.rev, hash: hashOf(remote), value: remote };
          delete state.dirtyAt[docKey];
        }
        delete state.inbox[docKey];
      } catch (error) { warn(`[sync] ${docKey} could not be put in: ${error.message}`); }
      changed = true;
    }
    if (changed) await saveState();
  }

  function mayPush(docKey, force) {
    const at = now();
    const times = (pushes.get(docKey) || []).filter((time) => at - time < 3_600_000);
    pushes.set(docKey, times);
    return times.length < PUSHES_PER_HOUR && (force || !times.length || at - times.at(-1) >= PUSH_GAP_MS);
  }
  // Sends state.sending. It stays there until the answer is here: when that gets lost, the same push is sent again and the
  // store tells what became of it. Without that, counters could be added twice. Returns true when something was refused.
  async function deliver() {
    const { id, docs: sending } = state.sending;
    let answer;
    try { answer = await call('POST', '/v1/push', { device: state.device, push: id, docs: sending.map(({ doc }) => doc) }); }
    catch (error) {
      if (error.status === 400 || error.status === 413) state.sending = null; // it would be refused every time
      throw error;
    }
    let refused = false;
    sending.forEach(({ doc, value, hash, kind }, index) => {
      const rev = answer.results?.[index]?.rev;
      pushes.set(doc.key, [...(pushes.get(doc.key) || []), now()]);
      if (!Number.isSafeInteger(rev)) { refused = true; return; }
      state.base[doc.key] = { rev, hash, ...(kind === 'merge' ? { value } : {}) };
      delete state.dirtyAt[doc.key];
    });
    state.sending = null;
    await saveState();
    return refused;
  }
  // Returns true when another computer wrote one of the documents first: pull, merge and push again.
  async function push({ own, force }) {
    const local = await docs.collect({ own, ready: true, known: (docKey) => Object.hasOwn(state.base, docKey) });
    let batch = []; let bytes = 0; let conflict = false; let changed = false;
    const send = async () => {
      if (!batch.length) return;
      state.sending = { id: randomUUID(), docs: batch }; batch = []; bytes = 0;
      await saveState();
      if (await deliver()) conflict = true;
    };
    for (const [docKey, item] of local) {
      const base = state.base[docKey];
      let value = item.value;
      if (item.kind === 'merge' && base?.value && docs.guarded(docKey) && lostTooMuch(base.value, value)) {
        value = mergeMaps({ base: base.value, local: value, remote: base.value, guard: true });
        warn(`[sync] most of ${docKey} was missing on this computer; it was put back`);
        await docs.apply(docKey, value, false);
      }
      const hash = value === null ? '' : hashOf(value);
      if (base?.hash === hash) { if (state.dirtyAt[docKey]) { delete state.dirtyAt[docKey]; changed = true; } continue; }
      if (!base && value !== null && !Object.keys(value).length) continue; // nothing there yet
      if (item.kind === 'merge' && !state.dirtyAt[docKey]) { state.dirtyAt[docKey] = now(); changed = true; }
      if (state.inbox[docKey] || !mayPush(docKey, force)) continue;
      const packed = value === null ? { enc: 'json', value: '' } : await encode(value);
      if (packed.value.length > MAX_VALUE) { warn(`[sync] ${docKey} is too big to send (${packed.value.length})`); continue; }
      if (batch.length && (bytes + packed.value.length > BATCH_BYTES || batch.length >= BATCH_DOCS)) await send();
      batch.push({ doc: { key: docKey, base: base?.rev || 0, ...packed, deleted: value === null }, value, hash, kind: item.kind });
      bytes += packed.value.length;
    }
    await send();
    if (changed) await saveState();
    return conflict;
  }

  // One round at a time; a call during a round waits for it and then runs its own.
  function run({ pullFirst = true, own = false, force = false, takeAll: whole = false } = {}) {
    const previous = running || Promise.resolve();
    const round = previous.catch(() => {}).then(async () => {
      if (closed) return;
      const replace = whole || state.takeAll === true; // state.takeAll: chosen for the first sync, stays until it is done
      if (replace) await takeAll();
      else if (state.sending) await deliver();
      let wantPull = !replace && (pullFirst || state.cursor === 0);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (wantPull) await pull(attempt >= 2);
        await takeInbox();
        if (!(await push({ own, force: force || attempt > 0 }))) return;
        wantPull = true;
      }
      throw syncError('conflict');
    });
    running = round;
    return round;
  }
  return { run, canTakeAll: true, hello, leave, post, close: () => { closed = true; } };
}

module.exports = { createSyncEngine, newState, encode, decode };
