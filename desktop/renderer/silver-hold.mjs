// Silver is sold only from accounts whose Silver list the user has looked at. Until then every piece that the rules put there is held: the app
// neither sells nor salvages it. Checking an account covers the pieces that are in its list at that moment; one that comes later is held again.
import { MAIN_STATS, setIdOf } from './set-builder-core.mjs';
import { isAsked } from './triage-core.mjs';

const KEY = 'lumivara-silver-checked'; // { character: { at, ids } }
export const HELD = 'รอคุณตรวจ';

// Unreadable counts as not checked.
let checked = {}; try { checked = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (error) { console.warn('triage: the list of checked accounts is unreadable, all Silver is held', error); }
const nameOf = (name) => String(name).toLowerCase();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(checked)); return true; } catch (error) { console.warn('triage: could not save which accounts are checked', error); return false; } };
const idsOf = (row) => [row.id, row.item.gameId].filter(Boolean);
const leaves = (row) => ['shop', 'salvage'].includes(row.category);

export const checkedAt = (name) => checked[nameOf(name)]?.at || 0;
export const isHeld = (row) => leaves(row) && !row.chosen && !idsOf(row).some((id) => checked[nameOf(row.item.character)]?.ids.includes(id));
export function setChecked(name, rows, at = Date.now()) {
  checked[nameOf(name)] = { at, ids: rows.filter((row) => nameOf(row.item.character) === nameOf(name) && leaves(row) && !isAsked(row)).flatMap(idsOf) };
  return save();
}
export function dropChecked(name) { checked[nameOf(name)] = { at: 0, ids: [] }; return save(); }

// Armor Breaker, Spell Breaker and Executioner with 2 to 4 lines and a main stat of 13 or more: the user has put such pieces on the market by hand.
const SETS = new Set(['breaker', 'spellbreaker', 'executioner']);
export const likeMarket = (row) => leaves(row) && !row.chosen && SETS.has(setIdOf(row.item)) && row.roll.count >= 2 && row.roll.count <= 4 && MAIN_STATS.some((key) => (row.roll.lines[key] || 0) >= 13);
