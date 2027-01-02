// "ตั้งค่ากรอง" on the คลัง page: tick online characters, press one button, and the game's five salvage filters are set, one character at a time.
// The values are fixed in filter-plan.mjs; main does the work in the game (game-filters.cjs), saves the old filters first and looks after Auto.
// Built here and not in index.html, because the web page is made from the same dialog and has no game to set.
import { buildItems, onlineSnapshots } from './inventory-view.js';
import { presetUnknownFor, sortItems } from './triage-core.mjs';
import { FILTER_IDS, FILTER_NAMES, guards, recommended, review, summary } from './filter-plan.mjs';

const STORE = 'lumivara-game-filters';
const LEFT = { unchanged: 'ค่าเดิมยังอยู่', nothing: 'ปิดการย่อยของชุดนี้ไว้ ไม่ย่อยอะไร', unknown: 'ไม่รู้ว่าค้างแบบไหน เข้าไปดูในเกมก่อนเปิด Auto', set: 'ตั้งแล้ว' };
const STATUS = { ok: 'ตรวจแล้วตรง', saved: 'ตั้งแล้ว ยังไม่ได้ตรวจซ้ำ', same: 'ว่างเหมือนเดิม', 'cannot-empty': 'เดิมเป็นช่องว่าง ล้างช่องไม่ได้ จึงไม่ได้คืน', different: 'อ่านกลับมาไม่ตรง', failed: 'ไม่สำเร็จ' };
const AUTO = { on: 'เปิด Auto กลับแล้ว', off: 'Auto ปิดอยู่', 'was-off': 'Auto ปิดอยู่เหมือนเดิม', 'not-back': 'เปิด Auto กลับไม่ได้ เปิดเองได้เลย' };
const node = (tag, className = '', text = '') => { const element = document.createElement(tag); element.className = className; element.textContent = text; return element; };
const button = (text, className = '') => { const element = node('button', className, text); element.type = 'button'; return element; };

export function createFilterPanel({ api, before, getProfiles }) {
  const nameOf = (profile) => profile?.characterName || profile?.name || '';
  let ticked = [];
  try { ticked = JSON.parse(localStorage.getItem(STORE))?.ticked || []; } catch (error) { console.warn('filters: the last ticks could not be read', error); }

  const openButton = button('ตั้งค่ากรอง', 'icon-action text-action'); openButton.id = 'filter-panel-open'; openButton.title = 'ตั้งตัวกรองย่อยในเกมให้ครบ 5 ชุด'; before.before(openButton);
  const dialog = node('dialog', 'settings-dialog filter-dialog'); dialog.setAttribute('aria-labelledby', 'filter-title'); document.body.append(dialog);
  const head = node('header'); const title = node('h2', '', 'ตั้งค่ากรอง'); title.id = 'filter-title'; const closeButton = button('ปิด', 'text-action'); head.append(title, closeButton);
  const picks = node('div', 'open-set-list-actions'); const allButton = button('ติ๊กทั้งหมด'); const noneButton = button('เอาออกทั้งหมด'); picks.append(allButton, noneButton);
  const accounts = node('div', 'open-set-rows filter-accounts');
  const note = node('p', 'filter-note', 'แทนที่ตัวกรองย่อยในเกมทั้ง 5 ชุด (ออโต้ 2 ชุด ช่องบันทึก 3 ช่อง) ค่าเดิมเก็บไว้ให้คืนได้');
  const actions = node('div', 'filter-actions'); const startButton = button('เริ่มตั้งค่า', 'primary'); const stopButton = button('หยุดหลังตัวนี้'); const backButton = button('คืนค่าเดิม', 'filter-back'); actions.append(startButton, stopButton, backButton);
  const status = node('p', 'settings-status'); status.setAttribute('role', 'status');
  const more = node('details', 'filter-plan'); const log = node('div', 'filter-log'); const copyButton = button('คัดลอกรายละเอียด');
  more.append(node('summary', '', 'ดูรายละเอียด'), copyButton, log, node('p', '', 'ทุกชุดเก็บ: ตีบวกแล้ว, มีการ์ด, สุ่มออฟแล้ว, ชิ้นที่ซื้อหรือได้จากผู้เล่นอื่น'),
    ...summary().map((filter) => { const box = node('div', 'filter-plan-row'); box.append(node('b', '', filter.name), node('span', '', `ย่อย: ${filter.take}`), ...filter.keep.map((line) => node('span', '', `เก็บ: ${line}`))); return box; }));
  dialog.append(head, picks, accounts, note, actions, status, more);

  let saved = {}; let elsewhere = false; // elsewhere: a run that was started before this page was loaded again
  let running = false; let stopping = false; const lines = new Map(); // accountId -> { text, bad }
  let reports = []; // how the game's window was built when it was not as expected: only goes into the copied text
  const chosen = () => getProfiles().filter((profile) => ticked.includes(profile.id));

  function render() {
    const picked = chosen(); const busy = running || elsewhere;
    accounts.replaceChildren(...getProfiles().map((profile) => {
      const row = node('label'); const box = node('input'); box.type = 'checkbox'; box.checked = ticked.includes(profile.id); box.disabled = busy; box.addEventListener('change', () => tick([profile.id], box.checked));
      const line = lines.get(profile.id); row.append(box, node('span', '', nameOf(profile)), node('small', line?.bad ? 'bad' : '', line?.text || '')); return row;
    }));
    if (!getProfiles().length) accounts.replaceChildren(node('p', '', 'ไม่มีตัวที่ออนไลน์'));
    allButton.disabled = busy; noneButton.disabled = busy;
    startButton.disabled = busy || !picked.length; startButton.textContent = picked.length ? `เริ่มตั้งค่า (${picked.length} ตัว)` : 'เริ่มตั้งค่า';
    backButton.disabled = busy || !picked.some((profile) => saved[profile.id]); backButton.title = 'คืนตัวกรองของตัวที่ติ๊กเป็นค่าก่อนตั้งครั้งแรก';
    stopButton.hidden = !running; stopButton.disabled = stopping; stopButton.textContent = stopping ? 'จะหยุดเมื่อตัวนี้เสร็จ' : 'หยุดหลังตัวนี้';
  }
  function tick(ids, on) {
    ticked = on ? [...new Set([...ticked, ...ids])] : ticked.filter((id) => !ids.includes(id));
    try { localStorage.setItem(STORE, JSON.stringify({ ticked })); } catch (error) { console.warn('filters: the ticks were not saved', error); }
    render();
  }
  const say = (profile, text, bad = false) => { lines.set(profile.id, { text, bad }); render(); };
  const detail = (text) => log.append(node('p', '', text));

  async function rowsOf(profile) {
    const snapshots = onlineSnapshots(await api.listInventory(), [profile]); const { choices } = await api.getTriageChoices();
    return sortItems(buildItems(snapshots), { choices, presetUnknown: presetUnknownFor(snapshots) });
  }
  function detailOf(result, rows) {
    for (const id of result.results ? FILTER_IDS : []) {
      const entry = result.results[id]; if (!entry) { detail(`${FILTER_NAMES[id]}: ยังไม่ได้ทำ`); continue; }
      const numbers = Number.isFinite(entry.take) ? ` · จะย่อย ${entry.take}${Number.isFinite(entry.keep) ? ` เก็บ ${entry.keep}` : ''}` : '';
      detail(`${FILTER_NAMES[id]}: ${STATUS[entry.status] || entry.status}${entry.left && entry.status !== 'ok' ? ` · ${LEFT[entry.left] || entry.left}` : ''}${numbers}`);
    }
    if (result.manualLeft === 'changed') detail('ค่าที่ตั้งค้างไว้ในหน้าต่างย่อย (ไม่ใช่ช่องบันทึก) ยังไม่ได้คืน');
    for (const text of result.notes || []) detail(text);
    if (result.report) { reports.push(result.report); detail('เก็บหน้าตาของหน้าต่างในเกมไว้แล้ว จะไปกับข้อความที่คัดลอก'); }
    if (!result.before || !rows) return;
    if (!rows.length) { detail('ยังไม่มีข้อมูลของของตัวนี้ จึงบอกไม่ได้ว่าตัวกรองก่อนตั้งพลาดอะไรไปบ้าง'); return; }
    detail('ตัวกรองก่อนตั้ง เทียบกับของที่มีอยู่ตอนนี้ (ประมาณ)');
    for (const entry of review(result.before, rows)) {
      if (entry.empty) { detail(`${entry.name}: ช่องว่าง`); continue; }
      const lost = entry.lostKeep + entry.lostMarket;
      detail(`${entry.name}: จะย่อย ${entry.takes} จาก ${entry.pieces} ชิ้น · ${lost ? `เป็นของน่าเก็บ ${entry.lostKeep} น่าขาย ${entry.lostMarket}${entry.tank ? ` (แหวน AGI/VIT 16+ ${entry.tank})` : ''}` : 'ไม่มีของดี'}${entry.noPrice ? ` · ยังไม่มีราคาเทียบ ${entry.noPrice}` : ''}${entry.unsure ? ' · คิดแทนเกมได้ไม่ครบ' : ''}`);
      if (lost) detail(`สาเหตุหลัก: ${entry.cause} · เช่น ${entry.examples.join(', ')}`);
      if (entry.loose.length) detail(`ติ๊ก "${entry.loose.join('" และ "')}" ไว้ ทำให้กระเป๋าเต็มไว`);
    }
  }
  function lineOf(kind, result) {
    const at = result.results || {}; const auto = AUTO[result.auto] ? ` · ${AUTO[result.auto]}` : '';
    if (!result.success) {
      const half = ['auto1', 'auto2'].filter((id) => ['nothing', 'unknown'].includes(at[id]?.left)).map((id) => ` · ${FILTER_NAMES[id]}: ${LEFT[at[id].left]}`).join('');
      return [`${result.skipped ? 'ข้าม' : 'ไม่สำเร็จ'} เพราะ${result.message || 'ไม่ได้รับผลลัพธ์'}${half}${auto}`, true];
    }
    const wrong = FILTER_IDS.filter((id) => at[id]?.taken?.length).map((id) => ` · ${FILTER_NAMES[id]} จะย่อยของที่ควรเก็บ ${at[id].taken.length} ชิ้น ดูรายการก่อนกดย่อย`).join('');
    const empty = FILTER_IDS.some((id) => at[id]?.status === 'cannot-empty') ? ' · ช่องที่เดิมว่างไม่ได้คืน' : '';
    return [`${kind === 'set' ? 'สำเร็จ 5/5' : 'คืนค่าเดิมแล้ว'}${at.slot1?.fallback ? ' · ช่อง 1 เก็บ 4 เซตทุกจำนวนออฟ' : ''}${wrong}${empty}${result.unused ? ` · ${result.unused}` : ''}${auto}`, Boolean(wrong) || result.auto === 'not-back'];
  }
  async function one(kind, profile) {
    let rows = null; const word = kind === 'set' ? 'กำลังตั้ง' : 'กำลังคืน'; say(profile, 'กำลังอ่านและเก็บค่าเดิม');
    const work = { op: kind };
    if (kind === 'set') {
      Object.assign(work, recommended());
      // The list of pieces only backs the check of the slots against the game's own list; without it the filters are the same.
      try { rows = await rowsOf(profile); work.guard = guards(work.filters, rows); } catch (error) { console.warn('filters: the pieces could not be read for the check', error); detail(`อ่านรายการของไม่ได้ จึงไม่ได้เทียบกับของ: ${error.message}`); }
    }
    let done = false; let asking = false;
    const timer = setInterval(async () => {
      if (asking) return; asking = true;
      try { const { step } = await api.runTriage(profile.id, { gameFilters: { op: 'step' } }); if (!done && step > 0) say(profile, `${word}ชุดที่ ${step}/5`); }
      catch (error) { console.warn('filters: no progress', error); } finally { asking = false; }
    }, 700);
    let result;
    try { result = await api.runTriage(profile.id, { gameFilters: work }) || { success: false }; } catch (error) { console.warn(`filters: ${kind} failed`, error); result = { success: false, message: error.message }; }
    finally { done = true; clearInterval(timer); }
    const [text, bad] = lineOf(kind, result); say(profile, text, bad); detail(`— ${nameOf(profile)} · ${new Date().toLocaleString('th-TH')}`); detail(text);
    try { detailOf(result, rows); } catch (error) { console.warn('filters: the details failed', error); detail(`สรุปรายละเอียดไม่สำเร็จ: ${error.message}`); }
    return result;
  }
  async function run(kind) {
    if (running || elsewhere) return; const queue = chosen().filter((profile) => kind === 'set' || saved[profile.id]); if (!queue.length) return;
    running = true; stopping = false; lines.clear(); log.replaceChildren(); reports = []; let good = 0; let reason = '';
    try {
      for (const [index, profile] of queue.entries()) {
        if (stopping) { reason = 'หยุดแล้ว · '; break; }
        status.textContent = `ตัวที่ ${index + 1}/${queue.length} · ${nameOf(profile)}`;
        if (!getProfiles().some((item) => item.id === profile.id)) { say(profile, 'ข้าม เพราะออฟไลน์ไปแล้ว', true); continue; }
        const result = await one(kind, profile); if (result.success) good += 1;
        if (result.windowChanged && index < queue.length - 1) { reason = 'หยุดก่อนตัวถัดไป เพราะหน้าต่างในเกมไม่ตรงกับที่รู้จัก ตัวอื่นจะติดเหมือนกัน · '; break; }
      }
    } catch (error) { console.warn('filters: the run failed', error); reason = `หยุดเพราะ ${error.message} · `; } finally { running = false; await load(); }
    status.textContent = `${reason}สำเร็จ ${good} จาก ${queue.length} ตัว`;
  }
  async function load() {
    try { const result = await api.runTriage('', { gameFilters: { op: 'saved' } }); if (!result?.success) throw new Error(result?.message || 'ไม่ได้รับผลลัพธ์'); saved = result.accounts; elsewhere = !running && result.running.length > 0; if (elsewhere) { status.textContent = 'กำลังตั้งค่าอยู่ รอสักครู่'; setTimeout(() => { void load(); }, 2000); } else if (status.textContent === 'กำลังตั้งค่าอยู่ รอสักครู่') status.textContent = ''; }
    catch (error) { console.warn('filters: the saved filters could not be read', error); saved = {}; status.textContent = `อ่านค่าเดิมที่เก็บไว้ไม่ได้: ${error.message}`; }
    render();
  }

  openButton.addEventListener('click', () => { if (!running) { status.textContent = ''; lines.clear(); } render(); dialog.showModal(); if (!running) void load(); });
  closeButton.addEventListener('click', () => dialog.close());
  allButton.addEventListener('click', () => tick(getProfiles().map((profile) => profile.id), true)); noneButton.addEventListener('click', () => tick([...ticked], false));
  startButton.addEventListener('click', () => { void run('set'); }); backButton.addEventListener('click', () => { void run('restore'); });
  stopButton.addEventListener('click', () => { stopping = true; render(); });
  copyButton.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText([status.textContent, ...[...log.children].map((line) => line.textContent), ...reports].join('\n')); copyButton.textContent = 'คัดลอกแล้ว'; }
    catch (error) { console.warn('filters: copying failed', error); copyButton.textContent = 'คัดลอกไม่สำเร็จ'; }
    setTimeout(() => { copyButton.textContent = 'คัดลอกรายละเอียด'; }, 2000);
  });
}
