'use strict';

// Passive sets of one character + job. Each of the game's three Presets has three sets of its own (nine per job), and
// three shortcut keys wear set 1, 2 or 3 of the Preset in use. Set 1 starts as the passives the game had in
// that Preset. Switching a set only changes the passives of the Preset in use (packet passiveLoadout); stats, skills and
// gear stay as they are.
const catalog = require('./passives.json');

const SET_COUNT = catalog.setsPerClass;
const PRESET_COUNT = 3;
const SLOT_COUNT = catalog.slotsPerSet;
// Passives that come with their job instead of being learned (no entry in self.skillLevels).
const INNATE = new Set(['lightshadow', 'callpoon']);

const isSlotPassive = (id) => Object.hasOwn(catalog.passives, id) && catalog.passives[id].use === 'slot';
const cleanSet = (value) => [...new Set((Array.isArray(value) ? value : []).filter((id) => typeof id === 'string' && isSlotPassive(id)))].slice(0, SLOT_COUNT);
const sameSet = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

const inRange = (value, count) => Number.isInteger(value) && value >= 0 && value < count;
// current: the passives last seen in the game for this Preset (null = not seen yet); active: the set they match, or -1.
const newGroup = () => ({ sets: Array.from({ length: SET_COUNT }, () => []), active: -1, current: null });
const newRecord = () => ({ presets: Array.from({ length: PRESET_COUNT }, newGroup) });

function normalizeRecord(raw) {
  const record = newRecord();
  if (!raw || typeof raw !== 'object') return record;
  if (Array.isArray(raw.presets)) {
    record.presets.forEach((group, index) => {
      const saved = raw.presets[index];
      group.sets = group.sets.map((_set, slot) => cleanSet(saved?.sets?.[slot]));
      if (inRange(saved?.active, SET_COUNT)) group.active = saved.active;
      if (Array.isArray(saved?.current)) group.current = cleanSet(saved.current);
    });
  } else if (Array.isArray(raw.sets)) {
    // First version: one set per Preset. Each becomes the first set of its Preset.
    record.presets.forEach((group, index) => {
      group.sets[0] = cleanSet(raw.sets[index]);
      if (Array.isArray(raw.seen?.[index])) group.current = cleanSet(raw.seen[index]);
    });
  }
  return record;
}

// Own-job passives always work and cannot go in a slot; the others must be learned first.
function canWear(id, state) {
  const passive = catalog.passives[id];
  if (!passive || passive.use !== 'slot' || passive.classId === state.classId) return false;
  if (INNATE.has(id)) return Number(state.jobLevels?.[passive.classId]) >= passive.jobLevel;
  return Number(state.skillLevels?.[id]) > 0;
}
const wearable = (set, state) => set.filter((id) => canWear(id, state));

function findSet(group, state, current) {
  if (!current.length) return -1;
  // The set already in use wins when two sets hold the same passives.
  const order = [...new Set([group.active, ...group.sets.keys()])].filter((index) => inRange(index, SET_COUNT));
  return order.find((index) => sameSet(wearable(group.sets[index], state), current)) ?? -1;
}

// Brings the sets of the Preset in use in line with what the game shows. Returns true when something changed.
function syncRecord(record, state) {
  const group = record.presets[state.preset];
  const before = JSON.stringify(group);
  const current = cleanSet(state.loadout);
  const known = group.current;
  const match = findSet(group, state, current);
  if (match >= 0) group.active = match;
  else if (!current.length) group.active = -1;
  else if (known && !sameSet(known, current) && group.active >= 0) group.sets[group.active] = current; // Changed inside the game: the set in use follows.
  else {
    // Not worn from any set: keep it in the first set when this Preset has none yet, and never replace what the user set up.
    const fresh = !known && group.sets.every((set) => !set.length);
    if (fresh) group.sets[0] = current;
    group.active = fresh ? 0 : -1;
  }
  group.current = current;
  return JSON.stringify(group) !== before;
}

async function downloadPassiveImage(id, fetchImpl = fetch) {
  if (!Object.hasOwn(catalog.passives, id)) return null;
  const response = await fetchImpl(`${catalog.imageBase}${catalog.passives[id].image}`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok || !String(response.headers.get('content-type') || '').startsWith('image/')) return null;
  return Buffer.from(await response.arrayBuffer());
}

module.exports = { downloadPassiveImage, catalog, PRESET_COUNT, SET_COUNT, SLOT_COUNT, inRange, isSlotPassive, cleanSet, sameSet, newRecord, normalizeRecord, canWear, wearable, syncRecord };
