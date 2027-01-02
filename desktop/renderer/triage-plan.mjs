// The confirm box of the "จัดของ" page when one account is chosen: which pieces, how many, and the match between the list and
// the game's storage. Nothing here talks to the game.
const ACTIONS = [['shop', 'ขายร้าน'], ['market', 'ลงตลาด'], ['salvage', 'ย่อย']];
const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
const LISTED = 30;

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const fmt = (value) => Number(value).toLocaleString('en-US');
const setText = (value) => String(value || '').replace(/^เซต\s+/, '').trim().toLowerCase();
const sameStats = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => (a[key] || 0) === (b[key] || 0));

// Explorer lists storage without the game's ids, so a row gets the id of the piece in storage that is the same in every way.
// Returns row id -> piece. A piece that fits rows that differ from each other is left out.
export function matchStored(rows, pieces, buildItems) {
  const matched = new Map(); const used = new Set();
  for (const piece of pieces) {
    const tier = ROMAN[/^(?:\+\d+ )?(I|II|III|IV|V|VI) /.exec(piece.name)?.[1]] || 0;
    // Read the way in-game pieces always are, so names and stats are spelled as in the list.
    const [item] = buildItems([{ characterName: '-', gear: [], bagGear: [{ serial: piece.id, name: piece.name, refine: piece.refine, tier, slot: '', set: '', cards: [], stats: piece.stats, source: 'bag' }] }]);
    if (!item || piece.locked) continue;
    const full = item.base.toLowerCase();
    const fits = rows.filter((row) => {
      const base = row.item.base.toLowerCase();
      return !used.has(row.id) && row.item.tier === tier && row.item.refine === piece.refine && row.item.cards.length === piece.cards
        && (full === base || full.endsWith(` ${base}`)) && setText(row.item.setName) === setText(piece.setName) && Object.keys(item.stats).length > 0 && sameStats(row.item.stats, item.stats);
    });
    if (!fits.length || fits.some((row) => row.signature !== fits[0].signature)) continue;
    used.add(fits[0].id); matched.set(fits[0].id, piece);
  }
  return matched;
}

// Worst first for the shop and salvage. For the market best first, and what should wait (armor-rules.mjs) after what can be listed now.
const waits = (row) => row.queue === 'wait';
const ordered = (ready, action) => { const list = ready.filter((row) => row.category === action); return action === 'market' ? [...list.filter((row) => !waits(row)), ...list.filter(waits)] : list.reverse(); };

// The title of a confirm box with an × that stays in view.
export function boxHead(text, closeLabel, close) {
  const head = el('div', 'triage-run-head'); const cross = el('button', 'icon-action', '×'); cross.type = 'button'; cross.title = closeLabel; cross.setAttribute('aria-label', closeLabel); cross.addEventListener('click', close);
  head.append(el('strong', '', text), cross); return head;
}

// Selling to the shop and salvage cannot be undone, so nothing is ticked at first; only the user ticks. The numbers are what a tick starts with:
// one piece from storage, everything from the bag.
// Pieces that should wait are never ticked by themselves.
export function firstPicks(place) {
  const picks = {};
  for (const [action] of ACTIONS) {
    picks[action] = { on: false, count: action === 'salvage' ? 0 : place === 'bag' ? Infinity : 1, nowOnly: true };
  }
  return picks;
}
// How many of the list are taken. nowOnly holds until the user sets a number, so a changed filter never lets a waiting piece in.
const taken = (list, pick) => Math.min(pick.count, pick.nowOnly ? list.filter((row) => !waits(row)).length : list.length);
export const picked = (ready, picks) => ACTIONS.flatMap(([action]) => { const list = ordered(ready, action); return picks[action].on ? list.slice(0, taken(list, picks[action])) : []; });

// One block per kind of work: a tick, how many, and exactly which pieces.
export function planNodes(ready, picks, { statText, priceOf, changed }) {
  const nodes = [];
  for (const [action, name] of ACTIONS) {
    const list = ordered(ready, action); const pick = picks[action];
    if (!list.length) continue;
    const count = taken(list, pick); const set = (number) => { Object.assign(pick, { count: number, on: true, nowOnly: false }); changed(); };
    const line = el('div', 'triage-run-actions'); const label = el('label');
    const box = el('input'); box.type = 'checkbox'; box.checked = pick.on && count > 0; box.addEventListener('change', () => { if (box.checked && !count) { set(1); return; } pick.on = box.checked; changed(); });
    label.append(box, ` ${name}`);
    const amount = el('input', 'triage-count'); amount.type = 'number'; amount.min = '0'; amount.max = String(list.length); amount.value = String(count); amount.setAttribute('aria-label', `จำนวนที่จะ${name}`);
    amount.addEventListener('change', () => set(Math.min(list.length, Math.max(1, Math.round(Number(amount.value)) || 1))));
    const all = el('button', 'icon-action text-action', 'ทั้งหมด'); all.type = 'button'; all.addEventListener('click', () => set(Infinity));
    line.append(label, amount, el('span', '', `จาก ${fmt(list.length)} ชิ้น`), all);
    const waiting = action === 'market' ? list.filter(waits).length : 0;
    if (waiting) {
      const now = el('button', 'icon-action text-action', `เฉพาะลงได้ตอนนี้ ${fmt(list.length - waiting)}`); now.type = 'button'; now.disabled = waiting === list.length;
      now.addEventListener('click', () => { Object.assign(pick, { count: Infinity, on: true, nowOnly: true }); changed(); });
      line.append(now, el('span', '', `รอคิว ${fmt(waiting)} ชิ้น อยู่ท้ายรายการ`));
    }
    nodes.push(line);
    if (!pick.on) continue;
    const pieces = el('ul', 'triage-plan');
    for (const row of list.slice(0, Math.min(count, LISTED))) {
      const price = action === 'market' ? ` · ตั้งขาย ${fmt(priceOf(row))}${waits(row) ? ' · รอคิว' : ''}` : action === 'shop' ? ` · ${fmt(row.shopPrice)} Silver` : '';
      pieces.appendChild(el('li', '', `${row.item.name} · ${statText(row)}${price}`));
    }
    if (count > LISTED) pieces.appendChild(el('li', '', `และอีก ${fmt(count - LISTED)} ชิ้น`));
    nodes.push(pieces);
  }
  return nodes;
}
