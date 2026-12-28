'use strict';
// Changing the user's categories of the "จัดของ" page in memory. No files: the app (triage-store.cjs) and the web page use the same code.
const CATEGORIES = ['keep', 'market', 'shop', 'salvage'];
const text = (value, max) => String(value ?? '').slice(0, max);
const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const numbers = (value) => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {}).filter(([, number]) => Number.isFinite(number)).slice(0, 20).map(([key, number]) => [text(key, 40), number]));

// What a piece looks like, kept with every record so the rules can be compared with the user's choices after the piece is gone.
function itemFacts(raw) {
  const item = raw || {};
  return { name: text(item.name, 120), slot: text(item.slot, 24), set: text(item.set, 40), tier: Number(item.tier) || 0, refine: Number(item.refine) || 0,
    cards: (Array.isArray(item.cards) ? item.cards : []).slice(0, 8).map((card) => text(card, 60)), twoHand: item.twoHand === true, lines: numbers(item.lines), source: text(item.source, 12) };
}
const priceValue = (value) => Math.max(0, Math.round(Number(value) || 0));

// Puts one change into choices and returns its line for the history file.
function applyChange(choices, change, at) {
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

// Several pieces changed with one press. before: the saved choices as they were, for undo; events: the lines for the history file.
function applyAll(choices, changes, at) {
  const before = {};
  for (const change of changes) for (const id of [text(change?.id, 200), text(change?.choiceId, 200)]) if (id && !Object.hasOwn(before, id)) before[id] = choices[id] || null;
  const events = changes.map((change) => ({ ...applyChange(choices, change, at), ...(changes.length > 1 ? { together: changes.length } : {}) }));
  return { before, events };
}
// before: what applyAll returned.
function putBack(choices, before) {
  for (const [id, old] of Object.entries(before)) {
    if (old === null) delete choices[id];
    else if (CATEGORIES.includes(old?.category)) choices[id] = { category: old.category, character: text(old.character, 48), signature: text(old.signature, 600), at: Number(old.at) || Date.now() };
    else throw new Error('invalid undo');
  }
}

// The web page has no history file. It leaves the line inside the choice; the first computer that takes the choice moves it to its file.
function withLine(choice, event) {
  const { at: _at, id: _id, character: _character, to: _to, ...line } = event;
  return { ...choice, web: line };
}
function takeLines(next) {
  const choices = {}; const events = [];
  for (const [id, choice] of Object.entries(next)) {
    if (!CATEGORIES.includes(choice?.category)) continue;
    const { web, ...plain } = choice; choices[id] = plain;
    if (isMap(web)) events.push({ ...web, at: plain.at, id, character: plain.character, to: plain.category, web: true });
  }
  return { choices, events };
}

module.exports = { CATEGORIES, text, itemFacts, priceValue, applyAll, putBack, withLine, takeLines };
