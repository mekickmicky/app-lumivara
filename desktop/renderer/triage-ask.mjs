// The "ถามก่อน" tab of the "จัดของ" page: held pieces in groups, one answer for each group. The answers are remembered on this computer
// for later pieces of the same kind (ask-rules.mjs) and can be taken back. Nothing here talks to the game.
import { ALWAYS_ASKED, ASK_REASONS } from './ask-rules.mjs';
import { isAsked } from './triage-core.mjs';

const ANSWERS_KEY = 'lumivara-triage-answers';
const LABEL = { keep: 'เก็บ', market: 'ลงตลาด', shop: 'ขาย Silver' };
const SAME_PRESS_MS = 10_000; // a choice saved later than this after the answer was made by hand and stays
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const fmt = (value) => Number(value).toLocaleString('en-US');

export function readAnswers() {
  try { const value = JSON.parse(localStorage.getItem(ANSWERS_KEY) || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  catch (error) { console.warn(`triage: the answers in ${ANSWERS_KEY} are unreadable, every group is asked about again`, error); return {}; }
}
export function groupAsked(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!isAsked(row) || !row.ask) continue;
    if (!groups.has(row.ask.key)) groups.set(row.ask.key, { key: row.ask.key, reason: row.ask.reason, title: row.ask.title, rows: [] });
    groups.get(row.ask.key).rows.push(row);
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || (a.key < b.key ? -1 : 1));
}
const needsPrice = (group) => group.rows.some((row) => !row.worth?.price); // for some piece there is no price to suggest
// What has to be put back to undo an answer: the choices as they were, without pieces the user has changed since.
export function beforeAnswer(answer, choices) {
  return Object.fromEntries((answer.ids || []).filter((id) => choices[id]?.category === answer.category && choices[id].at <= answer.at + SAME_PRESS_MS).map((id) => [id, answer.before?.[id] || null]));
}

// hooks: rows(), inScope(row), busy(), setBusy(on), canSave(), changeOf(row, to), setPrices(ids, price), clearPrices(ids, price), refresh(), render(), renderRow(row), statText(row), setStatus(text)
export function createAskList({ api, hooks }) {
  const open = new Set(); const typed = new Map();
  const save = (answers) => { try { localStorage.setItem(ANSWERS_KEY, JSON.stringify(answers)); return true; } catch (error) { console.warn(`triage: could not save ${ANSWERS_KEY}`, error); return false; } };

  async function answer(group, category) {
    if (hooks.busy() || !hooks.canSave()) return;
    const price = category === 'market' && needsPrice(group) ? typed.get(group.key) || 0 : 0;
    if (needsPrice(group) && category === 'market' && !price) { hooks.setStatus('กลุ่มนี้ไม่มีราคาเทียบ ใส่ราคาก่อนแล้วกดลงตลาด'); return; }
    hooks.setBusy(true); const ids = group.rows.map((row) => row.id);
    try {
      if (price) hooks.setPrices(ids, price);
      const result = await api.saveTriageChoice({ many: group.rows.map((row) => hooks.changeOf(row, category)) }).catch((error) => { console.warn('triage: saving a group answer failed', error); return null; });
      if (!result?.success || !result.before) { if (price) hooks.clearPrices(ids, price); hooks.setStatus('บันทึกคำตอบไม่สำเร็จ ของทั้งกลุ่มยังพักไว้เหมือนเดิม'); return; }
      const answers = readAnswers();
      answers[group.key] = { category, price, max: Math.max(0, ...group.rows.map((row) => row.worth?.price || 0)), at: Date.now(), title: group.title, reason: group.reason, ids, before: Object.fromEntries(Object.entries(result.before).filter(([, old]) => old)) };
      const kept = save(answers); await hooks.refresh();
      hooks.setStatus(`${LABEL[category]} ${fmt(ids.length)} ชิ้นแล้ว${!kept ? ' แต่จำคำตอบไว้ใช้ครั้งหน้าไม่ได้' : ALWAYS_ASKED.has(group.reason) ? ' กลุ่มแบบนี้จะถามใหม่ทุกครั้ง' : ' ของแบบเดียวกันที่ราคาไม่สูงกว่านี้จะทำตามคำตอบนี้'} · ยังไม่มีอะไรขยับในเกม`);
    } finally { hooks.setBusy(false); hooks.render(); }
  }
  async function takeBack(key) {
    const answers = readAnswers(); const old = answers[key];
    if (hooks.busy() || !old) return;
    hooks.setBusy(true);
    try {
      const saved = await api.getTriageChoices();
      const before = saved?.success ? beforeAnswer(old, saved.choices) : null;
      const result = before && (Object.keys(before).length ? await api.saveTriageChoice({ restore: before }) : { success: true });
      if (!result?.success) { hooks.setStatus('ยกเลิกคำตอบไม่สำเร็จ'); return; }
      if (old.price) hooks.clearPrices(old.ids || [], old.price);
      delete answers[key]; save(answers); await hooks.refresh(); hooks.setStatus(`ยกเลิกคำตอบของ "${old.title}" แล้ว`);
    } catch (error) { console.warn('triage: taking an answer back failed', error); hooks.setStatus('ยกเลิกคำตอบไม่สำเร็จ'); } finally { hooks.setBusy(false); hooks.render(); }
  }

  function groupNode(group) {
    const node = el('section', 'triage-ask'); const prices = group.rows.map((row) => row.worth?.price || 0).filter(Boolean); const low = Math.min(...prices); const high = Math.max(...prices);
    const best = group.rows[0]; const off = hooks.busy() || !hooks.canSave();
    const head = el('div', 'triage-ask-text');
    head.append(el('strong', '', `${group.title} · ${fmt(group.rows.length)} ชิ้น`), el('span', 'triage-ask-why', ASK_REASONS[group.reason]),
      el('small', '', `${prices.length ? `ราคาแนะนำ ${fmt(low)}${high > low ? `–${fmt(high)}` : ''}` : 'ไม่มีราคาแนะนำ'} · กติกาจะ${best.category === 'shop' ? 'ขาย Silver' : 'ลงตลาด'} · ตัวอย่าง: ${best.item.name} ${hooks.statText(best)}`));
    const actions = el('div', 'ts-choices'); const button = (label, press, primary) => { const item = el('button', `ts-choice${primary ? ' primary' : ''}`, label); item.type = 'button'; item.disabled = off; item.addEventListener('click', press); return item; };
    if (needsPrice(group)) {
      const input = el('input', 'triage-price'); input.type = 'number'; input.min = '1'; input.step = '500'; input.placeholder = 'ราคา'; input.value = typed.get(group.key) || ''; input.setAttribute('aria-label', `ราคาตั้งขายของ ${group.title}`);
      input.addEventListener('input', () => { const value = Math.round(Number(input.value) || 0); if (value > 0) typed.set(group.key, value); else typed.delete(group.key); }); actions.append(input);
    }
    actions.append(button('เก็บ', () => { void answer(group, 'keep'); }), button('ลงตลาดราคานี้', () => { void answer(group, 'market'); }), button('Silver', () => { void answer(group, 'shop'); }));
    const more = el('button', 'ts-link', open.has(group.key) ? 'ซ่อนรายชิ้น' : 'ดู/ตอบทีละชิ้น'); more.type = 'button'; more.addEventListener('click', () => { if (!open.delete(group.key)) open.add(group.key); hooks.render(true); }); actions.append(more);
    node.append(head, actions);
    if (open.has(group.key)) { const list = el('div', 'triage-ask-rows'); list.append(...group.rows.slice(0, 200).map(hooks.renderRow)); if (group.rows.length > 200) list.append(el('p', 'settings-status', `และอีก ${fmt(group.rows.length - 200)} ชิ้น`)); node.append(list); }
    return node;
  }
  // A group is shown when any piece of it fits the filters; the answer is always for the whole group.
  const groups = () => groupAsked(hooks.rows()).filter((group) => group.rows.some(hooks.inScope));
  function draw(into) {
    const list = groups(); const answers = Object.entries(readAnswers()).sort(([, a], [, b]) => b.at - a.at);
    into.replaceChildren(...list.map(groupNode));
    if (!answers.length) return;
    const past = el('details', 'triage-answers'); past.append(el('summary', '', `คำตอบที่จำไว้ ${fmt(answers.length)} กลุ่ม`));
    for (const [key, old] of answers) {
      const line = el('div', 'triage-run-actions'); const undo = el('button', 'ts-link', 'ยกเลิกคำตอบ'); undo.type = 'button'; undo.disabled = hooks.busy(); undo.addEventListener('click', () => { void takeBack(key); });
      line.append(el('span', '', `${old.title} · ${ASK_REASONS[old.reason] || ''} → ${LABEL[old.category] || old.category}${old.price ? ` ${fmt(old.price)}` : ''}`), undo); past.append(line);
    }
    into.append(past);
  }
  return { draw, count: () => groups().length };
}
