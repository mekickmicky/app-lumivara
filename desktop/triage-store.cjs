'use strict';
// What the user changed by hand on the "จัดของ" page. Two files in userData:
// triage-choices.json = the category chosen or confirmed for each piece now, triage-history.jsonl = every change ever made (or confirmed), every market price typed and every piece sold or salvaged from there, for tuning the rules.
const fs = require('node:fs/promises');
const path = require('node:path');

const CATEGORIES = ['keep', 'market', 'shop', 'salvage'];
const text = (value, max) => String(value ?? '').slice(0, max);
const numbers = (value) => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {}).filter(([, number]) => Number.isFinite(number)).slice(0, 20).map(([key, number]) => [text(key, 40), number]));

// What a piece looks like, kept with every record so the rules can be compared with the user's choices after the piece is gone.
function itemFacts(raw) {
  const item = raw || {};
  return { name: text(item.name, 120), slot: text(item.slot, 24), set: text(item.set, 40), tier: Number(item.tier) || 0, refine: Number(item.refine) || 0,
    cards: (Array.isArray(item.cards) ? item.cards : []).slice(0, 8).map((card) => text(card, 60)), twoHand: item.twoHand === true, lines: numbers(item.lines), source: text(item.source, 12) };
}
const priceValue = (value) => Math.max(0, Math.round(Number(value) || 0));

function createTriageStore(dir) {
  const choicesFile = path.join(dir, 'triage-choices.json');
  const historyFile = path.join(dir, 'triage-history.jsonl');
  let queue = Promise.resolve();

  // A damaged file is an error, not an empty list, so the next change cannot wipe what was saved.
  async function read() {
    let raw;
    try { raw = await fs.readFile(choicesFile, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    const choices = JSON.parse(raw)?.choices;
    if (!choices || typeof choices !== 'object') throw new Error('triage-choices.json is damaged');
    return choices;
  }

  // Puts one change into choices and returns its line for the history file.
  function apply(choices, change, at) {
    const id = text(change?.id, 200); const to = change?.to;
    if (!id || !CATEGORIES.includes(to) || !CATEGORIES.includes(change.auto)) throw new Error('invalid change');
    const character = text(change.character, 48);
    // The same piece may have been saved under another id before it moved between bag and storage.
    delete choices[text(change.choiceId, 200)];
    // Kept even when it equals what the rules say now, so a later change of the rules cannot move the piece again.
    choices[id] = { category: to, character, signature: text(change.signature, 600), at };
    return {
      at, id, character, from: CATEGORIES.includes(change.from) ? change.from : change.auto, to, auto: change.auto, reason: text(change.reason, 200), unsure: change.unsure === true,
      confirmed: change.from === to, // the user agreed with the category the piece was already in
      ...(to === 'market' ? { price: priceValue(change.price), suggested: priceValue(change.suggested) } : {}),
      item: itemFacts(change.item),
    };
  }
  async function write(choices, events) {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(`${choicesFile}.tmp`, JSON.stringify({ version: 1, choices }), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(`${choicesFile}.tmp`, choicesFile);
    await fs.appendFile(historyFile, events.map((event) => `${JSON.stringify(event)}\n`).join(''), { encoding: 'utf8', mode: 0o600 });
  }
  // Several pieces changed with one press: all of them are saved or none. Returns the saved choices as they were, for undo.
  async function saveAll(changes) {
    const choices = await read(); const at = Date.now(); const before = {};
    for (const change of changes) for (const id of [text(change?.id, 200), text(change?.choiceId, 200)]) if (id && !Object.hasOwn(before, id)) before[id] = choices[id] || null;
    const events = changes.map((change) => ({ ...apply(choices, change, at), ...(changes.length > 1 ? { together: changes.length } : {}) }));
    await write(choices, events);
    return before;
  }
  // before: what saveAll returned.
  async function restore(before) {
    const choices = await read(); const ids = Object.keys(before);
    for (const id of ids) {
      const old = before[id];
      if (old === null) delete choices[id];
      else if (CATEGORIES.includes(old?.category)) choices[id] = { category: old.category, character: text(old.character, 48), signature: text(old.signature, 600), at: Number(old.at) || Date.now() };
      else throw new Error('invalid undo');
    }
    await write(choices, [{ at: Date.now(), undone: ids.map((id) => text(id, 200)) }]);
  }

  // The whole list as agreed with the user's other computers. The history file only holds what was done on this one.
  async function replace(next) {
    const choices = Object.fromEntries(Object.entries(next).filter(([, choice]) => CATEGORIES.includes(choice?.category)));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(`${choicesFile}.tmp`, JSON.stringify({ version: 1, choices }), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(`${choicesFile}.tmp`, choicesFile);
  }

  // A market price the user typed (or put back to the suggested one).
  async function savePrice(change) {
    const id = text(change?.id, 200); const price = priceValue(change?.price);
    if (!id || !price) throw new Error('invalid price');
    await fs.mkdir(dir, { recursive: true });
    await fs.appendFile(historyFile, `${JSON.stringify({ at: Date.now(), id, character: text(change.character, 48), price, suggested: priceValue(change.suggested), item: itemFacts(change.item) })}\n`, { encoding: 'utf8', mode: 0o600 });
  }

  // Pieces that really left the bag, and how.
  async function logDone(character, entries) {
    const at = Date.now();
    await fs.mkdir(dir, { recursive: true });
    await fs.appendFile(historyFile, entries.map((entry) => `${JSON.stringify({ at, done: entry.action, gameId: text(entry.id, 60), character: text(character, 48), auto: text(entry.auto, 12), ...(entry.action === 'market' ? { price: priceValue(entry.price) } : {}), item: itemFacts({ ...entry.item, name: entry.item?.name || entry.name }) })}\n`).join(''), { encoding: 'utf8', mode: 0o600 });
  }

  const queued = (work) => { const result = queue.then(work); queue = result.catch(() => {}); return result; };
  return {
    logDone,
    savePrice,
    read: () => queue.then(read),
    save: (change) => queued(() => saveAll([change])),
    saveAll: (changes) => queued(() => saveAll(changes)),
    restore: (before) => queued(() => restore(before)),
    replace: (choices) => queued(() => replace(choices)),
  };
}

module.exports = { createTriageStore };
