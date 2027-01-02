// "ส่งของทั้งเซต" on the จัดเซต page: one mail for each character that holds pieces of the set. The list is fixed when the panel opens,
// because a sent piece leaves the sender's bag and the set would otherwise be picked again from other pieces.
import { MAX_PIECES, STORAGE_FEE, chosen, createMailer, feeOf, groupPieces, nextStep } from './mail-run.mjs';

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const button = (className, text, onClick) => { const node = el('button', className, text); node.type = 'button'; node.addEventListener('click', onClick); return node; };
const fmt = (value) => Number(value).toLocaleString('en-US');
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

export function createSetMail({ api, buildItems, getProfiles, getAllProfiles, statText }) {
  const root = el('section', 'sb-mail'); root.hidden = true;
  let items = []; let target = ''; let plan = { groups: [], already: 0 }; let busy = '';
  const profileOf = (name) => getProfiles().find((profile) => same(profile.characterName, name));
  const mailer = createMailer({ api, buildItems });

  async function work(group, run) {
    const profile = profileOf(group.character);
    group.asking = false; group.note = '';
    if (!profile) { group.note = `⚠ เปิดเกมของ ${group.character} ก่อน`; render(); return; }
    busy = group.character; render();
    try { await run(profile); } catch (error) { console.error('set mail: failed', error); group.note = `⚠ ${error.message || error}`; } finally { busy = ''; render(); }
  }
  const say = (group, problem) => { if (problem) group.note = `⚠ ${problem}`; };
  const readBag = (group) => work(group, async (profile) => say(group, await mailer.readBag(profile, group)));
  const readStorage = (group) => work(group, async (profile) => say(group, await mailer.readStorage(profile, group)));
  const mail = (group, real) => work(group, async (profile) => {
    const list = chosen(group); const result = await mailer.mail(profile, group, list, target, real);
    group.note = !result.ok ? `⚠ ${result.message}${result.notes}` : real ? `✓ ส่งให้ ${target} แล้ว ${list.length} ชิ้น ไปกดรับที่ตัวปลายทางได้เลย${result.notes}` : `✓ ใส่ในจดหมายได้ครบ ${list.length} ชิ้น ยังไม่ได้ส่ง${result.notes}`;
  });

  function pieceRow(group, entry) {
    const row = el('label', `sb-mail-piece${entry.sent ? ' sent' : ''}`); const box = el('input'); box.type = 'checkbox';
    box.checked = entry.sent || (entry.on && !entry.blocked); box.disabled = Boolean(busy || entry.sent || entry.blocked || group.uncertain);
    box.addEventListener('change', () => { entry.on = box.checked; group.asking = false; render(); });
    const place = entry.sent ? 'ส่งแล้ว' : entry.blocked || { bag: 'กระเป๋า', storage: 'คลัง', gone: 'หาไม่พบแล้ว' }[entry.place] || entry.place;
    const stats = Object.entries(entry.item.stats).filter(([, value]) => value).slice(0, 6).map(([key, value]) => statText(key, value)).join(' · ');
    row.append(box, el('strong', '', entry.item.name), el('small', '', `${place} · ${stats}`)); return row;
  }
  function actions(group) {
    const box = el('div', 'sb-mail-actions'); const list = chosen(group); const step = nextStep(group);
    const add = (primary, label, run) => { const node = button(`icon-action text-action${primary ? ' primary' : ''}`, label, run); node.disabled = Boolean(busy) || group.uncertain; box.append(node); };
    if (busy === group.character) { box.append(el('span', '', 'กำลังทำในเกม…')); return box; }
    if (group.uncertain) { box.append(button('icon-action text-action', 'ดูในเกมแล้ว อ่านกระเป๋าใหม่', () => { group.uncertain = false; group.read = false; for (const entry of group.entries) if (!entry.sent) entry.id = ''; readBag(group); })); return box; }
    if (step === 'bag') add(true, 'อ่านกระเป๋า (ฟรี)', () => readBag(group));
    else if (step === 'storage') add(true, `อ่านคลัง (${STORAGE_FEE} Silver)`, () => readStorage(group));
    else if (step === 'lost') { box.append(el('span', 'sb-missing', 'มีชิ้นที่หาไม่พบหรืออ่านไม่ตรง เอาติ๊กออก หรือกดซิงก์ข้อมูลแล้วจัดเซตใหม่')); }
    else if (step === 'ready' && group.asking) {
      box.append(el('span', '', `ส่ง ${list.length} ชิ้นจาก ${group.character} ให้ ${target} · รวม ${fmt(feeOf(group))} Silver · ส่งแล้วยกเลิกไม่ได้`));
      add(true, 'ยืนยันส่ง', () => mail(group, true)); add(false, 'ยกเลิก', () => { group.asking = false; render(); });
    } else if (step === 'ready') {
      add(true, `ส่งฉบับนี้ (${fmt(feeOf(group))} Silver)`, () => { group.asking = true; render(); });
      add(false, 'ลองใส่แต่ไม่ส่ง', () => mail(group, false));
    }
    return box;
  }
  function render() {
    const head = el('div', 'sb-mail-head'); const label = el('label', '', 'ส่งให้ตัวไหน '); const select = el('select'); select.disabled = Boolean(busy);
    const names = [...new Set(getAllProfiles().map((profile) => profile.characterName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    select.append(new Option('เลือกตัวละคร', ''), ...names.map((name) => new Option(name, name))); select.value = target;
    select.addEventListener('change', () => { target = select.value; plan = groupPieces(items.filter((item) => !sentKeys().has(item.key)), target); render(); });
    label.append(select); const close = button('icon-action text-action', 'ปิด', () => { root.hidden = true; }); close.disabled = Boolean(busy);
    head.append(el('strong', '', `ส่งของทั้งเซตทางจดหมาย · ${items.length} ชิ้น`), label, close);
    const nodes = [head, el('small', '', 'รายการนี้ไม่เปลี่ยนตามเซตด้านล่าง ถ้าจัดเซตใหม่ ให้กดปุ่มส่งด้านบนอีกครั้ง')];
    if (target) {
      const total = plan.groups.reduce((sum, group) => sum + feeOf(group), 0);
      nodes.push(el('p', 'sb-mail-total', `${plan.groups.length} ตัวต้องส่ง · ค่าส่งที่เหลือรวม ${fmt(total)} Silver${plan.already ? ` · อยู่กับ ${target} แล้ว ${plan.already} ชิ้น` : ''}`));
      for (const group of plan.groups) {
        const card = el('div', 'sb-mail-group'); card.append(el('h4', '', `${group.character} · ${chosen(group).length} ชิ้น · ${fmt(feeOf(group))} Silver`), ...group.entries.map((entry) => pieceRow(group, entry)));
        if (group.note) card.append(el('p', group.note.startsWith('⚠') ? 'sb-missing' : 'sb-mail-ok', group.note));
        card.append(actions(group)); nodes.push(card);
      }
    }
    root.replaceChildren(...nodes);
  }
  const sent = new Set(); const sentKeys = () => { for (const group of plan.groups) for (const entry of group.entries) if (entry.sent) sent.add(entry.item.key); return sent; };
  return {
    root,
    get open() { return !root.hidden; },
    start(pieces) { if (busy) return; items = pieces.slice(0, MAX_PIECES); sent.clear(); plan = target ? groupPieces(items, target) : { groups: [], already: 0 }; root.hidden = false; render(); },
  };
}
