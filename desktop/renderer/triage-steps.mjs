// The step panel of the "จัดของ / ขายของ" page and the ticks of the list under it. Every tab describes what it is doing now (a model) and this
// draws it: the steps, one sentence on what the step does and costs, and one big button. Nothing here talks to the game.
export const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
export const fmt = (value) => Number(value).toLocaleString('en-US');
const SETTLE_MS = 600; // a press counts only when the button has said the same thing for this long

// model: { steps, at, title, text, warn, lines, main: { label, press, disabled }, back: { label, press }, links: [{ label, press, disabled, title }], extra: [nodes] }
// The big button stays the same element, so a price that is saved when its field is left does not take the button away from under the press.
export function createPanel({ root, notice, now = () => Date.now() }) {
  const steps = el('ol', 'ts-steps'); const say = el('div', 'ts-say'); const act = el('div', 'ts-act');
  const main = el('button', 'ts-main'); main.type = 'button'; const back = el('button', 'ts-link'); back.type = 'button'; act.append(main, back);
  const body = el('div', 'ts-body'); body.append(say, act); root.append(steps, body);
  let model = {}; let label = ''; let since = 0;
  main.addEventListener('click', () => {
    if (!model.main || model.main.disabled) return;
    if (now() - since < SETTLE_MS) { notice('ข้อความบนปุ่มเพิ่งเปลี่ยน อ่านอีกครั้งแล้วกดใหม่'); return; }
    model.main.press();
  });
  back.addEventListener('click', () => model.back?.press());
  const link = ({ label: text, press, disabled = false, title = '' }) => { const node = el('button', 'ts-link', text); node.type = 'button'; node.disabled = disabled; if (title) node.title = title; node.addEventListener('click', press); return node; };
  return function draw(next) {
    model = next; const list = next.steps || [];
    steps.hidden = !list.length;
    steps.replaceChildren(...list.map((text, index) => {
      const state = index < next.at || next.at >= list.length - 1 ? 'done' : index === next.at ? 'now' : 'later'; const node = el('li', state); if (index === next.at) node.setAttribute('aria-current', 'step');
      node.append(el('i', '', state === 'done' ? '✓' : String(index + 1)), el('span', '', text)); return node;
    }));
    const links = el('div', 'ts-links'); links.append(...(next.links || []).filter(Boolean).map(link));
    const top = say.scrollTop;
    // What happened last. A long report folds after its first lines, but never a warning.
    const told = (next.lines || []).map((line) => el('p', `ts-result${line.includes('⚠') ? ' bad' : ''}`, line)); const over = told.length > 4 ? told.slice(2).filter((node) => !node.classList.contains('bad')) : []; const fold = el('details'); if (over.length) fold.append(el('summary', '', `ดูอีก ${fmt(over.length)} บรรทัด`), ...over);
    say.replaceChildren(...told.filter((node) => !over.includes(node)), ...(over.length ? [fold] : []), el('h3', '', next.title || ''), ...[next.text].flat().filter(Boolean).map((text) => el('p', '', text)),
      ...(next.warn ? [el('p', 'ts-warn', next.warn)] : []), ...(next.extra || []), ...(links.lastChild ? [links] : []));
    say.scrollTop = top;
    const text = next.main?.label || ''; if (text !== label) { label = text; since = now(); }
    main.hidden = !next.main; main.textContent = text; main.disabled = Boolean(next.main?.disabled); main.classList.toggle('stop', Boolean(next.main?.stop));
    back.hidden = !next.back; back.textContent = next.back?.label || '';
  };
}

// The ticks of one list. What is proposed stays put while the user looks at it: taking a tick off brings nothing else in. It is only made anew when
// key changes (another tab, account, filter, size, or a finished round).
// saved: { read(), write(object) } for the pieces whose tick the user took off; the app does not tick those by itself again.
export function createTicks({ saved }) {
  const off = new Map(Object.entries(saved.read())); const hand = new Map(); let batch = new Map(); let key = null; let none = false; let limit = 0;
  const keep = () => { const all = [...off]; if (all.length > 4000) for (const [id] of all.slice(0, all.length - 4000)) off.delete(id); saved.write(Object.fromEntries(off)); };
  const holds = (map, row) => map.has(row.id) && map.get(row.id) === row.signature;
  const isOn = (row) => holds(batch, row) && !holds(off, row) && !(none && !holds(hand, row));
  return {
    // list: what can be taken now, in order. auto(row): may be ticked by the app. Returns { top, chosen }; chosen is never more than limit.
    draw(list, { key: next, limit: most, auto }) {
      limit = most; const full = `${next}|${most}`;
      if (full !== key) {
        if (key !== null && String(next).split('\n')[0] !== String(key).split('\n')[0]) { none = false; hand.clear(); } // another tab or account
        key = full; const first = list.filter((row) => holds(hand, row)).slice(0, most);
        batch = new Map([...first, ...(none ? [] : list.filter((row) => !first.includes(row) && !holds(off, row) && auto(row)))].slice(0, Number.isFinite(most) ? most : undefined).map((row) => [row.id, row.signature]));
      }
      const byId = new Map(list.map((row) => [row.id, row])); const top = [...batch.keys()].map((id) => byId.get(id)).filter((row) => row && holds(batch, row));
      return { top, chosen: top.filter(isOn).slice(0, Number.isFinite(most) ? most : undefined) };
    },
    isOn, wasOff: (row) => holds(off, row),
    // False when the round is full already.
    set(row, on, chosen) {
      if (!on) { off.set(row.id, row.signature); hand.delete(row.id); keep(); return true; }
      if (limit === 1) { hand.clear(); batch = new Map([[row.id, row.signature]]); } else if (chosen.length >= limit) return false;
      batch.set(row.id, row.signature); hand.set(row.id, row.signature); if (off.delete(row.id)) keep(); return true;
    },
    // All of the round on or off. Off is for now only: these pieces are proposed again later.
    all(on, top) { none = !on; hand.clear(); if (on) { for (const row of top) off.delete(row.id); keep(); this.renew(); } },
    renew() { key = key === null ? null : `${key.split('\n')[0]}\n?`; },
  };
}

// A button that opens a small box under it. Closed by a press outside or Esc.
export function createMenu(label, title = '') {
  const node = el('div', 'ts-menu'); const button = el('button', 'ts-quiet', label); button.type = 'button'; if (title) button.title = title; button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-haspopup', 'true');
  const box = el('div', 'ts-menu-box'); box.hidden = true; node.append(button, box);
  const set = (open) => { box.hidden = !open; button.setAttribute('aria-expanded', String(open)); };
  button.addEventListener('click', () => set(box.hidden));
  document.addEventListener('pointerdown', (event) => { if (!box.hidden && !node.contains(event.target)) set(false); });
  return { node, button, box, close() { if (box.hidden) return false; set(false); button.focus({ preventScroll: true }); return true; } };
}
