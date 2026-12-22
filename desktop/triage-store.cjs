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

  async function save(change) {
    const id = text(change?.id, 200); const to = change?.to;
    if (!id || !CATEGORIES.includes(to) || !CATEGORIES.includes(change.auto)) throw new Error('invalid change');
    const at = Date.now(); const character = text(change.character, 48);
    const choices = await read();
    // The same piece may have been saved under another id before it moved between bag and storage.
    delete choices[text(change.choiceId, 200)];
    // Kept even when it equals what the rules say now, so a later change of the rules cannot move the piece again.
    choices[id] = { category: to, character, signature: text(change.signature, 600), at };
    const event = {
      at, id, character, from: CATEGORIES.includes(change.from) ? change.from : change.auto, to, auto: change.auto, reason: text(change.reason, 200), unsure: change.unsure === true,
      confirmed: change.from === to, // the user agreed with the category the piece was already in
      ...(to === 'market' ? { price: priceValue(change.price), suggested: priceValue(change.suggested) } : {}),
      item: itemFacts(change.item),
    };
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(`${choicesFile}.tmp`, JSON.stringify({ version: 1, choices }), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(`${choicesFile}.tmp`, choicesFile);
    await fs.appendFile(historyFile, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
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

  return {
    logDone,
    savePrice,
    read: () => queue.then(read),
    save(change) { const result = queue.then(() => save(change)); queue = result.catch(() => {}); return result; },
  };
}

module.exports = { createTriageStore };
