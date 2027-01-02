// What to do with a listed piece that does not sell. Advice only: nothing here takes a piece back, lists or sells it.
// Later, for taking back (the game's own button "เก็บคืน" on a row; no button of ours presses it): not yet seen are whether the game asks
// first, whether the piece lands in the bag or in storage, whether it keeps its in-game id, and what happens when the bag is full. Free bag
// space and weight must be checked before. The listing fee is not given back (user, 2027-01-02).
import { cleanRules } from './market-rules.mjs';
import { feeOf } from './triage-trial.mjs';

// The numbers the user can set are in market-rules.mjs; these are fixed.
const SOON_HOURS = 48; // listings that run out within this time are shown first
const SHOP_MOST = 100; // the shop never pays more for a piece (shopPrice in triage-core.mjs)
const ENDED_DAYS = 14; // pieces that came back stay on the list this long
const DAY_MS = 24 * 60 * 60 * 1000;
const fmt = (value) => Number(value).toLocaleString('en-US');
const roundDown = (value) => { const step = value >= 100_000 ? 10_000 : value >= 10_000 ? 1_000 : 100; return Math.floor(value / step) * step; };
export const nextPrice = (price, rules = cleanRules({})) => Math.max(SHOP_MOST, roundDown(price * (100 - rules.cutPercent) / 100));
export const daysOf = (from, now = Date.now()) => Math.max(0, Math.floor((now - from) / DAY_MS));
export const isSoon = (piece, now = Date.now()) => Boolean(piece.expires) && piece.expires - now < SOON_HOURS * 3_600_000;

// record: { tries: [{ price, listed, ended, how, byUser }] } of market-own.json. Returns { what, next, text }; what: 'sold', 'wait', 'lower',
// 'silver', 'ask' or 'unknown'.
export function adviseUnsold(record, now = Date.now(), rules = cleanRules({})) {
  const last = record?.tries?.at(-1); if (!last) return { what: 'unknown', next: 0, text: 'ไม่มีประวัติ' };
  const open = !last.ended; if (last.how === 'sold') return { what: 'sold', next: 0, text: 'ขายแล้ว' };
  if (!open && last.how === 'unknown') return { what: 'unknown', next: 0, text: 'หายจากรายการ ไม่ทราบว่าขายหรือเก็บคืน ดูในเกม' };
  const dear = last.price >= rules.dearPrice; const wait = dear ? rules.dearWaitDays : rules.waitDays; const days = (now - last.listed) / DAY_MS;
  if (open && days < wait) return { what: 'wait', next: 0, text: `รออีก ${Math.max(1, Math.ceil(wait - days))} วัน` };
  const next = nextPrice(last.price, rules); const count = record.tries.filter((entry) => entry.how !== 'sold' && entry.how !== 'unknown').length; const fee = `ค่าธรรมเนียมใหม่ ${fmt(feeOf(next))}`;
  if (dear || last.byUser) return { what: 'ask', next, text: `ถามคุณก่อน (${dear ? 'ของแพง' : 'คุณตั้งราคาเอง'}) ถ้าจะลด ลองที่ ${fmt(next)} · ${fee}` };
  if (last.price <= rules.cheapPrice) return { what: 'silver', next: 0, text: 'ขายร้านเอา Silver (ของถูก ลงครั้งเดียวพอ)' };
  if (count >= rules.tries) return { what: 'silver', next: 0, text: `ขายร้านเอา Silver (ลงมา ${fmt(count)} ครั้งแล้ว)` };
  if (next <= SHOP_MOST || next >= last.price) return { what: 'silver', next: 0, text: 'ขายร้านเอา Silver (ลดต่อไม่คุ้ม)' };
  return { what: 'lower', next, text: `ลงใหม่ที่ ${fmt(next)} (ลด ${Math.round((1 - next / last.price) * 100)}%) · ${fee} · ครั้งที่ ${fmt(count + 1)}/${rules.tries}` };
}
// The records of an account that need something done, the dearest first. open: still listed.
export function unsoldOf(own, now = Date.now(), rules = cleanRules({})) {
  return (own?.book || []).map((record) => ({ record, last: record.tries.at(-1), advice: adviseUnsold(record, now, rules) })).filter(({ last, advice }) => ['lower', 'silver', 'ask'].includes(advice.what) && (!last.ended || last.ended > now - ENDED_DAYS * DAY_MS)).sort((a, b) => b.last.price - a.last.price);
}
