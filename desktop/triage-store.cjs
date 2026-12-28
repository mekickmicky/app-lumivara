'use strict';
// What the user changed by hand on the "จัดของ" page. Two files in userData:
// triage-choices.json = the category chosen or confirmed for each piece now, triage-history.jsonl = every change ever made (or confirmed), every market price typed and every piece sold or salvaged from there, for tuning the rules.
const fs = require('node:fs/promises');
const path = require('node:path');

const { text, itemFacts, priceValue, applyAll, putBack, takeLines } = require('./triage-choices.cjs');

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

  async function write(choices, events) {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(`${choicesFile}.tmp`, JSON.stringify({ version: 1, choices }), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(`${choicesFile}.tmp`, choicesFile);
    if (events.length) await fs.appendFile(historyFile, events.map((event) => `${JSON.stringify(event)}\n`).join(''), { encoding: 'utf8', mode: 0o600 });
  }
  // Several pieces changed with one press: all of them are saved or none. Returns the saved choices as they were, for undo.
  async function saveAll(changes) {
    const choices = await read(); const { before, events } = applyAll(choices, changes, Date.now());
    await write(choices, events);
    return before;
  }
  // before: what saveAll returned.
  async function restore(before) {
    const choices = await read(); putBack(choices, before);
    await write(choices, [{ at: Date.now(), undone: Object.keys(before).map((id) => text(id, 200)) }]);
  }

  // The whole list as agreed with the user's other computers. The history file holds what was done on this one, and what was
  // done on the web page.
  async function replace(next) {
    const { choices, events } = takeLines(next);
    await write(choices, events);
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
