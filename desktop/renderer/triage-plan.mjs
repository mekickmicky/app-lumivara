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

// Worst first for the shop and salvage, best first for the market.
const ordered = (ready, action) => { const list = ready.filter((row) => row.category === action); return action === 'market' ? list : list.reverse(); };

// What is ticked at first: from storage one piece of one kind, from the bag everything for the shop and one of the others.
export function firstPicks(ready, place) {
  const picks = {}; let first = true;
  for (const [action] of ACTIONS) {
    const count = ready.filter((row) => row.category === action).length;
    picks[action] = { on: count > 0 && (place === 'bag' || first), count: place === 'bag' && action === 'shop' ? Infinity : 1 };
    if (count) first = false;
  }
  return picks;
}
export const picked = (ready, picks) => ACTIONS.flatMap(([action]) => (picks[action].on ? ordered(ready, action).slice(0, picks[action].count) : []));

// One block per kind of work: a tick, how many, and exactly which pieces.
export function planNodes(ready, picks, { statText, priceOf, changed }) {
  const nodes = [];
  for (const [action, name] of ACTIONS) {
    const list = ordered(ready, action); const pick = picks[action];
    if (!list.length) continue;
    const count = Math.min(pick.count, list.length);
    const line = el('div', 'triage-run-actions'); const label = el('label');
    const box = el('input'); box.type = 'checkbox'; box.checked = pick.on; box.addEventListener('change', () => { pick.on = box.checked; changed(); });
    label.append(box, ` ${name}`);
    const amount = el('input', 'triage-count'); amount.type = 'number'; amount.min = '1'; amount.max = String(list.length); amount.value = String(count); amount.setAttribute('aria-label', `จำนวนที่จะ${name}`);
    amount.addEventListener('change', () => { pick.count = Math.min(list.length, Math.max(1, Math.round(Number(amount.value)) || 1)); pick.on = true; changed(); });
    const all = el('button', 'icon-action text-action', 'ทั้งหมด'); all.type = 'button'; all.addEventListener('click', () => { pick.count = Infinity; pick.on = true; changed(); });
    line.append(label, amount, el('span', '', `จาก ${fmt(list.length)} ชิ้น`), all);
    nodes.push(line);
    if (!pick.on) continue;
    const pieces = el('ul', 'triage-plan');
    for (const row of list.slice(0, Math.min(count, LISTED))) {
      const price = action === 'market' ? ` · ตั้งขาย ${fmt(priceOf(row))}` : action === 'shop' ? ` · ${fmt(row.shopPrice)} Silver` : '';
      pieces.appendChild(el('li', '', `${row.item.name} · ${statText(row)}${price}`));
    }
    if (count > LISTED) pieces.appendChild(el('li', '', `และอีก ${fmt(count - LISTED)} ชิ้น`));
    nodes.push(pieces);
  }
  return nodes;
}
