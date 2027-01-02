'use strict';
// Checks for "เคลียร์ Silver": which pieces may go to the Silver shop. No page and no file access here.
const { trialProblem, trialTools } = require('./market-trial.cjs');
const { readBagSpace } = require('./bag-space.cjs');

const MAX_ROUND = 300; // as many as a bag has places; the free places, the weight and the paid five minutes make a round smaller (user, 2027-01-02)
const IDLE_MS = 50_000; // the game goes back to Save Mode after an idle minute

// The highest number of pieces in the next rounds from storage. entry = { storage, size, msPer, relocked } of silver-rounds.json.
// After a round in which Save Mode came back, rounds stay short enough for the idle minute.
function nextSizes(entry) {
  return entry?.storage && entry.relocked ? [Math.max(5, Math.floor(IDLE_MS / (Number(entry.msPer) || 5000)))] : [MAX_ROUND];
}
// What one round from storage teaches about the next ones.
// takeMs: how long one piece took to come out of storage, 0 when too few came out to tell.
function learnRound(entry, { clean, sold, ms, relocks, takeMs }) {
  const next = { ...entry }; if (takeMs > 0) next.takeMs = Math.round(takeMs); if (sold) { next.storage ||= Date.now(); if (sold >= 10) next.msPer = Math.round(ms / sold); }
  if (relocks) next.relocked = true;
  else if (clean) { next.size = Math.max(Number(next.size) || 0, sold); if (ms > 65_000) delete next.relocked; }
  return next;
}
const GAME_ID = /^[\w-]{8,60}$/;

// ---- One payment opens storage for five minutes. The game shows no clock that the app knows, so the time counts from the app's own payment, with a margin on
// both sides: safe until `until`, surely over from `over`. In between nobody knows, so nothing is opened then.
const VISIT = 500; const PASS_MS = 5 * 60_000; const EARLY_MS = 20_000; const LATE_MS = 15_000;
const passFrom = (paidAt, now = Date.now()) => (paidAt && now >= paidAt && now < paidAt + PASS_MS + LATE_MS ? { until: paidAt + PASS_MS - EARLY_MS, over: paidAt + PASS_MS + LATE_MS } : null);
// May storage be opened now for a job of `need` ms that may cost at most `maxFee`? { ok, pays } or { ok: false, wait } (ms) or { ok: false, costs: true }.
function mayOpen({ pass, need, maxFee, now = Date.now() }) {
  if (pass && now + need <= pass.until) return { ok: true, pays: false };
  if (pass) return { ok: false, wait: pass.over - now };
  return maxFee >= VISIT ? { ok: true, pays: true } : { ok: false, costs: true };
}
// What a visit cost and which payment counts from then on. charged is what the game showed (storage-actions.cjs); without it the clock decides. Never less than what may have been paid.
function settle({ pass, result, startedAt }) {
  if (result && result.fee === 'none') return { cost: 0 };
  const inTime = Boolean(pass) && startedAt < pass.until; const charged = result?.charged === true || !inTime;
  // The Silver was watched and did not fall: nothing was paid (seen for a whole afternoon, 2027-01-02). The time is still counted from here.
  if (!inTime && result?.charged === false) return { cost: 0, paidAt: result.openedAt || 0 };
  if (!charged) return { cost: 0 };
  // A visit that said nothing, or an unseen payment around the end of the five minutes, counts for the sum alone. Otherwise the time starts here, also when
  // the Silver was not seen to fall: the number can be late, and an opening that still costs is seen, told and ends the work.
  const sure = result?.openedAt && (result.charged === true || !pass); return { cost: VISIT, paidAt: sure ? result.openedAt : 0, early: inTime && result?.charged === true };
}
const numbers = (stats) => Object.fromEntries(Object.entries(stats && typeof stats === 'object' ? stats : {}).slice(0, 40).map(([key, value]) => [String(key).slice(0, 40), Number(value)]).filter(([, value]) => Number.isFinite(value)));
// Why this piece of the bag must not be sold, '' when it is exactly the confirmed one. It may be refined or have cards: the user can tick any piece there.
function bagProblem(gear, piece) {
  if (gear && !gear.preset && !gear.locked && gear.cards.length !== (piece.cards || 0)) return 'ใส่หรือถอดการ์ดหลังจากที่ยืนยัน';
  return silverProblem(gear && { ...gear, cards: [] }, piece);
}

// labels: pieces from storage must say how they looked there when they were confirmed, and are never refined.
function normalizeSilver(raw, labels) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_ROUND) return null;
  const pieces = raw.map((entry) => ({ id: String(entry?.id || ''), name: String(entry?.name || '').slice(0, 120), label: String(entry?.label || '').slice(0, 600), tier: Number(entry?.tier) || 0, refine: Number(entry?.refine) || 0, cards: Number(entry?.cards) || 0, set: String(entry?.set || '').slice(0, 24), stats: numbers(entry?.stats) }));
  if (new Set(pieces.map((piece) => piece.id)).size !== pieces.length) return null;
  return pieces.every((piece) => GAME_ID.test(piece.id) && piece.name && Object.keys(piece.stats).length && (!labels || (piece.label && piece.refine === 0 && piece.cards === 0))) ? pieces : null;
}
// Why this piece must not be sold, '' when the bag shows exactly the confirmed one. gear = normalizeBagGear().
function silverProblem(gear, piece) {
  if (gear?.locked) return 'ล็อกอยู่';
  if (gear?.equipped || gear?.worn) return 'สวมอยู่';
  const { titleFits } = trialTools(); // storage and bag may write the same name differently
  return trialProblem(gear, gear && (titleFits(gear.name, piece.name) || titleFits(piece.name, gear.name)) ? { ...piece, name: gear.name } : piece);
}
// The free places and the weight, as the game shows them on the bag button.
const spaceScript = () => `(${readBagSpace.toString()})()`;
// The game's own "Save Mode when idle" is off while a job runs, and gets its value back afterwards. The old value is kept in the page, so a job that was cut
// off can still be put right by the next one. Same way as daily-tasks.cjs, with a key of its own.
// before: the value as main knows it, for a page that has lost its own note.
const idleScript = (on, was = '') => `(${((hold, known) => {
  const key = 'lumivara.silver.idleBefore'; const select = document.getElementById('battery-saver-idle'); if (!select) return { success: false, reason: 'no-idle-setting' };
  const off = [...select.options].find((option) => ['0', 'off', 'never', 'none', '-1', ''].includes(String(option.value).trim().toLowerCase()))?.value;
  const set = (value) => { if (select.value !== value) { select.value = value; for (const type of ['input', 'change']) select.dispatchEvent(new Event(type, { bubbles: true })); } return select.value === value; };
  if (off === undefined) return { success: false, reason: 'no-off-option' };
  if (hold) { const before = select.value; if (before !== off) localStorage.setItem(key, before); return { success: set(off), before, wasOff: before === off }; }
  const before = known || localStorage.getItem(key); if (!before) return { success: true };
  const success = select.value !== off || set(before); if (success) localStorage.removeItem(key); return { success }; // not off any more: something else has set it
}).toString()})(${on === true}, ${JSON.stringify(String(was || ''))})`;
const closeStorageScript = () => `(${(() => { const open = document.getElementById('storage-window'); if (open && !open.closest('[hidden]')) document.querySelector('[data-close="storage-window"]')?.click(); return { success: true }; }).toString()})()`;
module.exports = { passFrom, mayOpen, settle, bagProblem, VISIT, nextSizes, learnRound, idleScript, closeStorageScript, MAX_ROUND, normalizeSilver, silverProblem, spaceScript };
