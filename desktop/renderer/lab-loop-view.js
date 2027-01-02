// Lab Loop panel in the drawer: every setting of the Lab Loop extension, kept per character in the game page.
// The page says what is set (window.__labLoop.app.snapshot); this file only draws it and sends changes.

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const TIPS = {
  checkAuto: 'เปิด Auto เฉพาะตอนตีในห้องแล็บ บอสตายแล้วปิด Auto จนกว่าจะเข้าแล็บรอบใหม่',
  priest: 'ตายในห้องแล็บ กดเกิดจุดเดิมให้ทุกครั้ง เสีย Silver ของตัวนี้',
  dash: 'ในห้องแล็บ ตอนเดินและไม่มีเป้าหมายขึ้น dash ไปทางที่กำลังเดินทุกครั้งที่คูลดาวน์หมด',
  follow: 'สำหรับตัวที่ไม่ตีมอน ไกลกว่าที่ตั้งจะเปิด Auto เดินตาม ถึงระยะแล้วยืนรอ หัวตี้เข้ามาใกล้กว่านั้นจะถอยออก หีบขึ้นแล้วเดินไปเปิดตามปกติ',
  lateLead: 'เป้าเป็น Leader และยังมีตัวธรรมดาในจอ จะเปลี่ยนไปตีตัวธรรมดาก่อน เหลือแต่ Leader แล้วจึงตี มาก่อนลำดับตีมอน',
  longSwap: 'ตีตัวเดิมรวม 2 นาทียังไม่ล้ม เปลี่ยนไปตัวอื่น และไม่กลับไปตัวนั้น 1 นาที เว้นแต่ไม่มีตัวอื่นในจอ',
  wipeLeave: 'ตายหมดทั้งตี้ครบเท่านี้ในรอบเดียว ออกไปเริ่มรอบใหม่',
  stuckLeave: 'ไม่มีมอนตายและไม่มีตัวไหนเลือดลดลงกว่าเดิมนานเท่านี้ ออกไปเริ่มชั้นเดิมใหม่ เสีย Dungeon Ticket คนละใบต่อรอบ บอสตายแล้วไม่ออกจนกว่าจะรับหีบ',
  tank: 'ถึงมอนแล้วเดินซ้ายขวาไม่หยุด พร้อม dash, Grand Light, Shield Sacrificial Strike และ Light-Reflect Barrier มอนเหลือน้อยแล้วเลิกเดินให้ Auto ตี',
  square: 'เดินซ้าย ขึ้น ขวา ลง กลับมาที่มุมเริ่มทุกรอบ แทนการเดินซ้ายขวา',
  stallStand: 'เดินไป 21 วินาทีแล้วมอนไม่ลดเลย หยุดยืนราว 8 วินาทีให้ใช้ Grand Light อีก 2 รอบ แล้วเดินต่อ',
  prep: 'ก่อนลงดันเปลี่ยนเป็น Templar เปิด Divine ใบเคลือบธาตุมืด และยาในบอท ของหมดถอนจากคลัง (ที่ Neon ต้องมี Premium) เติมไม่ได้จะหยุดลงดัน',
  prepBuy: 'Yellow เหลือถึงที่ตั้งไว้ซื้อที่ร้าน Silver เลย อย่างอื่นถอนจากคลังก่อน หมดแล้วจึงซื้อ ไม่ซื้อถ้าชิ้นละเกิน Yellow 90 Blue 150 Berserk 3,750 เคลือบมืด 1,200 Divine 57,000 Silver',
};
const NOT_READY = {
  page: 'เปิดหน้าเกมของบัญชีนี้ก่อน',
  'old-page': 'หน้าเกมนี้เปิดไว้ก่อนมี Lab Loop ปิดแล้วเปิดเกมของบัญชีนี้ใหม่ 1 ครั้ง',
};

export function createLabLoopView({ api, panel }) {
  let accountId = null;
  let state = null;
  let request = 0;
  const say = (text, error = false) => { message.textContent = text; message.hidden = !text; message.dataset.error = String(error); };
  const change = async (patch) => {
    if (!state?.ready) return;
    const account = accountId;
    const result = await api.changeLabLoop(account, state.id, patch).catch(() => null);
    if (account !== accountId) return;
    say(result?.success ? '' : 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง', !result?.success);
    await refresh();
  };

  // ---- parts ----
  const switches = new Map();
  const numbers = new Map();
  const toggle = (key, onChange) => {
    const input = el('input', { type: 'checkbox', id: `lab-${key}` });
    input.addEventListener('change', () => onChange(input.checked));
    switches.set(key, input);
    return el('label', { className: 'switch' }, input, el('span', { className: 'switch-track' }));
  };
  const numberBox = (key, label, onChange = (value) => change({ [key]: value })) => {
    const input = el('input', { type: 'number', inputMode: 'numeric', ariaLabel: label, className: 'lab-number' });
    input.addEventListener('change', () => { void onChange(input.value); input.blur(); });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); });
    numbers.set(key, input);
    return input;
  };
  const row = (key, label, onChange = (on) => change({ [key]: on })) => {
    const text = el('label', { htmlFor: `lab-${key}` }, ...[label].flat());
    return el('div', { className: 'option-row', title: TIPS[key] || '' }, text, toggle(key, onChange));
  };
  const note = (className = 'lab-note') => el('p', { className, hidden: true });
  const choose = (key, values, label) => {
    const box = el('div', { className: 'market-toggle lab-choice', role: 'group', ariaLabel: label });
    const draw = (items, current) => {
      if (box.dataset.items !== JSON.stringify(items)) {
        box.dataset.items = JSON.stringify(items);
        box.replaceChildren(...items.map(([value, text]) => {
          const button = el('button', { type: 'button', textContent: text });
          button.dataset.value = value;
          button.addEventListener('click', () => { void change({ [key]: value }); });
          return button;
        }));
      }
      for (const button of box.children) button.setAttribute('aria-pressed', String(button.dataset.value === String(current)));
    };
    if (values) draw(values, '');
    return { box, draw };
  };
  const pick = (key, label) => {
    const select = el('select', { ariaLabel: label });
    select.addEventListener('change', () => { void change({ [key]: select.value }); });
    return select;
  };
  const group = (title, ...children) => {
    const badge = el('small', { className: 'lab-badge' });
    const box = el('details', { className: 'farm-group' }, el('summary', {}, el('span', { className: 'lab-title', textContent: title }), badge), el('div', { className: 'farm-group-body' }, ...children));
    return { box, badge };
  };

  // ---- layout ----
  const status = el('p', { className: 'drawer-state lab-status', role: 'status' });
  const message = el('p', { className: 'action-status', hidden: true });
  const lastLeave = note();
  const takeover = note();
  takeover.textContent = 'กำลังเล่นอยู่: กลับจุดฟาร์ม, PK, World Boss, Quest/Daily/Arena และ Save Mode ของบัญชีนี้หยุดไว้ชั่วคราว';

  const floors = choose('floor', [[1, 'ชั้น 1'], [2, 'ชั้น 2']], 'ชั้นที่หัวหน้าพาเข้า');
  const runs = note();
  const pay = note('lab-note lab-warn');
  pay.textContent = '💰 ตายหมดตี้จะกดเกิดจุดเดิมเอง เสีย Silver ของตัวนี้';
  const divine = note();
  const wipes = el('b', { className: 'lab-count', title: 'ตายหมดตี้ไปแล้วกี่ครั้งในรอบนี้' });
  const run = group('ลงดัน',
    row('leader', '👑 หัวหน้า', (on) => change({ role: on ? 'leader' : '' })),
    row('member', 'ลูกทีม', (on) => change({ role: on ? 'member' : '' })),
    floors.box, runs, pay, divine,
    row('wipeLeave', ['ตายหมดตี้ครบ ', numberBox('wipeLimit', 'ตายหมดตี้กี่ครั้งจึงออก'), ' ครั้ง ออก ', wipes]),
    row('stuckLeave', ['ห้องไม่คืบหน้า ', numberBox('stuckMin', 'ห้องไม่คืบหน้ากี่นาทีจึงเริ่มใหม่'), ' นาที เริ่มใหม่']));
  run.box.open = true;

  const followRow = row('follow', ['👣 ตามหัวตี้ ห่าง ', numberBox('followDist', 'ทิ้งระยะห่างจากหัวตี้กี่พิกัด'), ' พิกัด']);
  const followText = note();
  const huntList = el('ol', { className: 'lab-hunt' });
  const huntAdd = el('select', { ariaLabel: 'เพิ่มมอนที่จะตีก่อน' });
  huntAdd.addEventListener('change', () => { if (huntAdd.value) void change({ hunt: [...state.opt.hunt, huntAdd.value] }); huntAdd.value = ''; });
  const huntText = note();
  const fight = group('ต่อสู้',
    row('checkAuto', 'เช็ค Auto'), row('priest', 'เกิดจุดเดิมเอง'), row('dash', '💨 Auto Dash'), followRow, followText,
    row('lateLead', '👑 ตี Leader ทีหลัง'), row('longSwap', '⏱️ ตีตัวเดิมเกิน 2 นาที เปลี่ยนตัว'),
    el('h3', { className: 'lab-heading', textContent: '🎯 ลำดับตีมอน' }), huntList, huntAdd, huntText);

  const sides = choose('squareMs', null, 'เดินสี่เหลี่ยมด้านละกี่วินาที');
  const swapJob = pick('swapJob', 'อาชีพที่จะเปลี่ยนไปเมื่อมอนเหลือน้อย');
  const stuckJob = pick('stuckJob', 'อาชีพที่จะเปลี่ยนไปเมื่อตีตัวเดิมค้างนาน');
  const tankText = note();
  const standRow = el('div', { className: 'option-row', title: 'มอนในจอเหลือเท่านี้หรือน้อยกว่า เลิกเดินแล้วให้ Auto ตี (มี Cleric หรือ Nekobaku ในจอ: ค่านี้ + 4)' },
    el('span', {}, 'มอนเหลือ ≤ ', numberBox('tankStand', 'มอนเหลือเท่านี้หยุดเดิน'), ' ตัว หยุดเดิน'));
  const tankOnly = el('div', {},
    row('square', '◻️ เดินเป็นสี่เหลี่ยม'), sides.box, row('stallStand', '⏸️ มอนไม่ลด 21 วิ หยุดยืน'),
    standRow,
    el('div', { className: 'option-row lab-pick', title: 'เริ่มนับหลังเดินไปแล้ว 10 วินาที มอนหมดแล้วกลับเป็น Templar' },
      el('span', {}, 'มอนเหลือ ≤ ', numberBox('swapFew', 'มอนเหลือกี่ตัวจึงเปลี่ยนอาชีพ'), ' ตัว เปลี่ยนเป็น'), swapJob),
    el('div', { className: 'option-row lab-pick', title: 'ตีตัวเดิมรวม 2 นาทียังไม่ล้ม เปลี่ยนเป็นอาชีพนี้ไปสู้แทน แล้วกลับเป็น Templar' },
      el('span', { textContent: 'ตีค้าง 2 นาที เปลี่ยนเป็น' }), stuckJob), tankText);
  const tank = group('Templar', row('tank', '🛡️ Templar เดินซ้ายขวา'), tankOnly);

  const stock = el('div', { className: 'lab-stock', title: 'เหลือถึง: เหลือเท่านี้หรือน้อยกว่าเริ่มเติม (0 คือหมดก่อน) เติมครั้งละ: ใช้ทั้งตอนซื้อและตอนถอน' });
  const prepText = note();
  const prepOnly = el('div', {}, row('prepBuy', '🛒 ซื้อเพิ่มถ้าคลังหมด'), stock, prepText);
  const prepRow = row('prep', '🧪 เตรียมของก่อนลงดัน');
  const prepNeedsTank = note();
  prepNeedsTank.textContent = 'ใช้กับ Templar เปิด 🛡️ Templar เดินซ้ายขวาก่อน';
  const prep = group('เตรียมของ', prepRow, prepOnly, prepNeedsTank);

  const controls = el('div', { hidden: true }, run.box, fight.box, tank.box, prep.box);
  panel.replaceChildren(status, message, takeover, lastLeave, controls);

  // ---- drawing ----
  const show = (node, text) => { if (node.textContent !== text) node.textContent = text; node.hidden = !text; };
  const setNumber = (key, value, [low, high] = []) => {
    const input = numbers.get(key);
    if (low !== undefined) { input.min = low; input.max = high; }
    if (document.activeElement !== input && input.value !== String(value)) input.value = value;
  };
  const jobName = (job) => state.jobs.find(([id]) => id === job)?.[1] || state.jobNames[job] || job;
  // Redrawn only when something changed: an open list would close otherwise.
  const redraw = (node, key, build) => { if (node.dataset.drawn === key) return; node.dataset.drawn = key; build(); };
  const drawHunt = () => {
    const { hunt } = state.opt;
    const key = `${state.id}|${hunt.join()}`;
    redraw(huntList, key, () => huntList.replaceChildren(...hunt.map((job, index) => {
      const button = (text, label, disabled, next) => {
        const node = el('button', { type: 'button', textContent: text, title: label, ariaLabel: `${label} ${jobName(job)}`, disabled });
        node.addEventListener('click', () => { void change({ hunt: next() }); });
        return node;
      };
      const moved = (to) => () => { const list = hunt.filter((id) => id !== job); list.splice(to, 0, job); return list; };
      return el('li', {}, el('b', { textContent: index + 1 }), el('span', { textContent: jobName(job) }),
        button('↑', 'เลื่อนขึ้น', index === 0, moved(index - 1)), button('↓', 'เลื่อนลง', index === hunt.length - 1, moved(index + 1)),
        button('×', 'ลบ', false, () => hunt.filter((id) => id !== job)));
    })));
    redraw(huntAdd, key, () => {
      const part = (label, jobs) => el('optgroup', { label }, ...jobs.filter(([id]) => !hunt.includes(id)).map(([id, name]) => new Option(name, id)));
      huntAdd.replaceChildren(new Option('+ เพิ่มมอนที่จะตีก่อน', ''), part('อาชีพหลัก', state.jobs.slice(0, state.baseJobs)), part('อาชีพขั้นสูง', state.jobs.slice(state.baseJobs)));
    });
  };
  const drawJobs = (select, value) => {
    const jobs = [...state.swapJobs];
    if (value && !jobs.some(([id]) => id === value)) jobs.push([value, jobName(value)]);
    redraw(select, `${state.id}|${jobs.join()}`, () => select.replaceChildren(new Option('ไม่เปลี่ยนอาชีพ', ''), ...jobs.map(([id, name]) => new Option(name, id))));
    if (document.activeElement !== select || select.value !== value) select.value = value;
  };
  const drawStock = () => {
    redraw(stock, state.items.map(({ id }) => id).join(), () => stock.replaceChildren(el('span'), el('span', { textContent: 'เหลือถึง' }), el('span', { textContent: 'เติมครั้งละ' }),
      ...state.items.flatMap(({ id, name }) => [el('span', { textContent: name }), ...[['low', 'เหลือเท่าไรเริ่มเติม'], ['amount', 'เติมครั้งละเท่าไร']].map(([key, label]) => numberBox(`${id}:${key}`, `${name} ${label}`, (value) => {
        if (value === '') return refresh();
        return change({ refill: { item: id, key, value: Number(value) } });
      }))])));
    for (const { id, max } of state.items) {
      setNumber(`${id}:low`, state.opt.refill[id].low, [0, max]);
      setNumber(`${id}:amount`, state.opt.refill[id].amount, [1, max]);
    }
  };
  const setBadge = ({ badge }, text, on) => { badge.textContent = text; badge.classList.toggle('on', on); };

  function render() {
    controls.hidden = !state?.ready;
    takeover.hidden = !(state?.ready && state.busy);
    if (!state?.ready) {
      show(status, state?.message || NOT_READY[state?.reason] || 'เข้าเกมด้วยตัวละครก่อน');
      show(lastLeave, '');
      return;
    }
    const { opt, texts } = state;
    show(status, state.status || 'กำลังอ่านสถานะ');
    show(lastLeave, state.lastLeave);
    for (const [key, input] of switches) input.checked = key === 'leader' || key === 'member' ? opt.role === key : opt[key] === true;
    for (const [key, limits] of Object.entries(state.limits)) if (numbers.has(key)) setNumber(key, opt[key], limits);

    floors.box.hidden = opt.role === 'member'; // members go to the floor the leader picks
    floors.draw([[1, 'ชั้น 1'], [2, 'ชั้น 2']], opt.floor);
    show(runs, `รอบที่เหลือสัปดาห์นี้ ${state.runs.map((left, index) => `ชั้น ${index + 1}: ${left ?? '?'}/${state.runsMax}`).join(' · ')}`);
    pay.hidden = !opt.role;
    show(divine, texts.divine);
    wipes.textContent = `(${state.wipes})`;

    followRow.hidden = opt.role !== 'member';
    show(followText, texts.follow);
    drawHunt();
    show(huntText, texts.hunt);

    tankOnly.hidden = !opt.tank;
    sides.box.hidden = !opt.square;
    sides.draw(state.squareMs.map((ms) => [ms, `${ms / 1000} วิ`]), opt.squareMs);
    drawJobs(swapJob, opt.swapJob);
    drawJobs(stuckJob, opt.stuckJob);
    show(tankText, texts.tank);

    prepRow.hidden = !opt.tank;
    prepNeedsTank.hidden = opt.tank;
    prepOnly.hidden = !(opt.tank && opt.prep);
    drawStock();
    show(prepText, texts.prep);

    const count = (...keys) => keys.filter((key) => opt[key]).length;
    const badge = (part, on) => setBadge(part, on ? `เปิด ${on}` : 'ปิดอยู่', on > 0);
    setBadge(run, { leader: `หัวหน้า · ชั้น ${state.floorNow}`, member: 'ลูกทีม' }[opt.role] || 'ปิดอยู่', Boolean(opt.role));
    badge(fight, count('checkAuto', 'priest', 'dash', 'lateLead', 'longSwap') + (opt.role === 'member' && opt.follow ? 1 : 0) + (opt.hunt.length ? 1 : 0));
    badge(tank, opt.tank ? 1 + count('square', 'stallStand', 'swapJob', 'stuckJob') : 0);
    badge(prep, opt.tank && opt.prep ? 1 + count('prepBuy') : 0);
    // A warning inside a closed group would not be seen.
    for (const [{ box, badge: mark }, text] of [[fight, `${texts.follow} ${texts.hunt}`], [tank, opt.tank ? texts.tank : ''], [prep, texts.prep]]) {
      if (!box.open && text.includes('⚠️')) mark.textContent += ' ⚠️';
    }
  }
  async function refresh() {
    if (!api?.getLabLoop || !accountId) { state = null; render(); return; }
    const account = accountId;
    const mine = ++request;
    const next = await api.getLabLoop(account).catch(() => ({ ready: false, message: 'อ่านสถานะ Lab Loop ไม่สำเร็จ' }));
    if (account !== accountId || mine !== request || !next) return;
    state = next;
    render();
  }
  function setAccount(id, open) {
    accountId = id;
    state = null;
    request += 1;
    say('');
    render();
    if (open) void refresh();
  }
  render();
  return { refresh, setAccount };
}
