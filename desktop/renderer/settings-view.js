// "ตั้งค่า" panel, opened from the Dashboard and from the page of an account: connects this computer to the user's own
// Cloudflare account step by step (main-cloud.cjs does the work) and then shows how the sync is doing.
import { qrcode } from './qrcode.mjs';

const time = (at) => (at ? new Date(at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'ยังไม่เคย');
const platformName = { darwin: 'Mac', win32: 'Windows' };
const machine = (device) => `${platformName[device.platform] || device.platform} · ${device.name}`;
const WORK = [['account', 'อ่านบัญชี Cloudflare'], ['database', 'สร้างฐานข้อมูล D1'], ['worker', 'ติดตั้งตัวกลาง sync'], ['address', 'เปิดที่อยู่เว็บ workers.dev'], ['device', 'ลงทะเบียนเครื่องนี้'], ['check', 'ทดสอบว่าใช้ได้จริง']];
const STAGES = ['เชื่อมต่อ', 'แอปติดตั้งให้', 'เริ่ม sync'];

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'onclick') node.addEventListener('click', value);
    else if (key === 'class') node.className = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== ''));
  return node;
}

// Black on white with the empty edge that cameras need, also in the dark panel.
function qrImage(value) {
  const code = qrcode(0, 'M'); code.addData(value); code.make();
  const size = code.getModuleCount(); let path = '';
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (code.isDark(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${size + 8} ${size + 8}`); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'QR สำหรับเปิดเว็บบนมือถือ'); svg.setAttribute('shape-rendering', 'crispEdges');
  const dark = document.createElementNS('http://www.w3.org/2000/svg', 'path'); dark.setAttribute('d', path); svg.append(dark);
  return svg;
}

const REASONS = { connect: 'ก่อนเชื่อมต่ออีกครั้ง', cloud: 'ก่อนใช้ข้อมูลจาก Cloudflare ทั้งหมด', restore: 'ก่อนคืนค่า' };
const backupName = (backup) => `${backup.first ? 'ก่อน sync ครั้งแรก' : REASONS[backup.reason] || REASONS.connect} · ${time(backup.at)}`;

export function createSettingsView({ api, openButtons, dialog, setOverlay }) {
  const body = dialog.querySelector('#cloud-body'); const stages = dialog.querySelector('#cloud-stages'); const statusEl = dialog.querySelector('#cloud-status');
  let sync = null; let cloud = null; let way = ''; let busy = false; let message = null; let again = false; let link = '';
  let backups = []; let asking = ''; let chosenBackup = ''; // asking: 'cloud' | 'restore' while the panel asks before it does that
  let typed = { token: '', client: '', pin: '' }; let settingPin = false; // kept while the panel is drawn again

  const button = (text, onclick, { primary = false, danger = false, disabled = false } = {}) => el('button', { type: 'button', class: primary ? 'primary' : danger ? 'danger' : '', disabled: disabled || busy, onclick }, text);
  const open = (page, text, options) => button(text, () => { void act(() => api.openCloudPage(page), { quiet: true }); }, options);
  const numbered = (...items) => el('ol', { class: 'cloud-steps' }, ...items.map((item) => el('li', {}, el('div', {}, ...item))));
  const text = (value) => el('p', {}, value);
  const field = (label, name, placeholder, type = 'text') => {
    const input = el('input', { type, autocomplete: 'off', spellcheck: false, placeholder, value: typed[name] });
    input.addEventListener('input', () => { typed[name] = input.value; });
    return el('label', { class: 'settings-field' }, label, input);
  };

  function tokenWay() {
    return numbered(
      [text('ล็อกอินที่หน้าที่เปิดขึ้น สิทธิ์ถูกเลือกไว้ให้แล้ว เลื่อนลงล่างสุดแล้วกด Continue to summary'), open('token', 'เปิดหน้าสร้าง token', { primary: true })],
      [text('กด Create token แล้วกด Copy')],
      [text('กลับมากดปุ่มนี้ แอปอ่านจากคลิปบอร์ดแล้วทำต่อเองทั้งหมด'), button('วาง token แล้วติดตั้ง', () => { void act(() => api.useCloudToken('')); }, { primary: true }),
        el('details', { open: Boolean(typed.token) }, el('summary', {}, 'หรือวางเอง'), field('API Token', 'token', 'วาง token', 'password'), button('ใช้ token นี้', () => { void act(async () => { const result = await api.useCloudToken(typed.token || ' '); if (result?.success) typed.token = ''; return result; }); }))],
    );
  }
  function copyRow(label, value, name) {
    return el('div', { class: 'cloud-copy' }, el('span', {}, label), el('code', {}, value), name ? button('คัดลอก', (event) => { const target = event.currentTarget; void api.copyCloudValue(name).then(() => { target.textContent = 'คัดลอกแล้ว'; }); }) : null);
  }
  function loginWay() {
    if (cloud.clientId && !typed.client) {
      return el('div', { class: 'cloud-box' }, text('ล็อกอินแล้วกดอนุญาตในเบราว์เซอร์ จากนั้นแอปทำต่อเอง'), button('ล็อกอิน Cloudflare', () => { void act(() => api.loginCloud('')); }, { primary: true }));
    }
    return numbered(
      [text('ลงทะเบียนครั้งเดียว: เปิดหน้านี้แล้วกด Create client'), open('clients', 'เปิดหน้า OAuth clients', { primary: true })],
      [text('กรอกและเลือกตามนี้ แล้วกด Continue'), copyRow('Client name', cloud.copy.name, 'name'), copyRow('Redirect URL', cloud.copy.redirect, 'redirect'), copyRow('Response type', 'code'), copyRow('Grant type', 'authorization code'), copyRow('Token authentication method', 'none')],
      [text('เลือกสิทธิ์ 3 อย่าง แล้วกด Create client ปล่อยเป็น Private ไว้'), copyRow('Account Settings', 'Read'), copyRow('Workers Scripts', 'Write'), copyRow('D1', 'Write')],
      [text('คัดลอก Client ID มาวาง แล้วล็อกอิน'), field('Client ID', 'client', 'วาง Client ID'), button('ล็อกอิน Cloudflare', () => { void act(async () => { const result = await api.loginCloud(typed.client || ' '); return result; }); }, { primary: true })],
    );
  }
  function connect() {
    const chosen = way || (cloud.clientId ? 'login' : 'token');
    const tab = (name, label) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(chosen === name), onclick: () => { way = name; message = null; render(); } }, label);
    return [
      el('p', { class: 'settings-description' }, 'ใช้บัญชี Cloudflare ของคุณเอง แบบฟรี ไม่ต้องใส่บัตร เครื่องที่สองทำขั้นตอนเดียวกันด้วยบัญชีเดิม แอปจะหาของที่สร้างไว้ให้เอง'),
      el('div', { class: 'cloud-tabs', role: 'tablist', 'aria-label': 'วิธีเชื่อมต่อ' }, tab('token', cloud.clientId ? 'สร้าง token' : 'สร้าง token (กดน้อยสุด)'), tab('login', cloud.clientId ? 'ล็อกอินแล้วกดอนุญาต (กดน้อยสุด)' : 'ล็อกอินแล้วกดอนุญาต')),
      chosen === 'login' ? loginWay() : tokenWay(),
      el('footer', {}, again ? button('ยกเลิก', () => { again = false; render(); }) : open('signup', 'ยังไม่มีบัญชี Cloudflare'), !again && backups.length ? button('คืนค่าก่อน sync', () => ask('restore')) : null),
    ];
  }
  const cancel = (label = 'ยกเลิก') => button(label, () => { void act(() => api.cancelCloud(), { quiet: true }); });
  function work() {
    const at = WORK.findIndex(([name]) => name === cloud.step); const failed = cloud.phase === 'failed';
    const list = el('ul', { class: 'cloud-work' }, ...WORK.map(([, label], index) => el('li', { 'data-state': index < at ? 'done' : index > at ? 'later' : failed ? 'failed' : 'now' }, label)));
    if (!failed) return [list, el('p', { class: 'settings-description' }, cloud.step === 'check' ? 'ที่อยู่เว็บใหม่อาจใช้เวลา 1–2 นาทีกว่าจะตอบ' : 'ไม่ต้องกดอะไร เกมที่เปิดอยู่เล่นต่อได้'), el('footer', {}, cancel())];
    return [cloud.step ? list : null, el('p', { class: 'cloud-error', role: 'alert' }, cloud.error),
      el('footer', {}, cancel('เริ่มใหม่'), cloud.askAgain ? null : button('ลองต่อจากจุดนี้', () => { void act(() => api.retryCloud(), { quiet: true }); }, { primary: true }))];
  }
  const ask = (name) => { asking = name; message = null; chosenBackup = backups[0]?.id || ''; render(); };
  const points = (...items) => el('ul', { class: 'cloud-points' }, ...items.map((item) => el('li', {}, item)));
  const back = () => button('ยกเลิก', () => { asking = ''; message = null; render(); });
  function askCloud() {
    const first = cloud.phase === 'ready';
    return [
      el('h3', {}, 'ใช้ข้อมูลจาก Cloudflare ทั้งหมด?'),
      points('จุดฟาร์ม preset passive รายชื่อ PK ยอดตาย ปาร์ตี้ ปุ่มลัด ราคาและตัวกรองของเครื่องนี้ จะเปลี่ยนเป็นของบน Cloudflare',
        'ค่าที่ตั้งไว้เฉพาะเครื่องนี้และไม่มีบน Cloudflare จะหายจากเครื่องนี้',
        'ค่าของเครื่องอื่นไม่เปลี่ยน ล็อกอินเกมและบัญชีในเครื่องนี้ยังอยู่ครบ',
        'คลังใช้ชุดที่อ่านล่าสุด สถิติยังนับรวมทุกเครื่องเหมือนเดิม',
        'ตัวที่ฟาร์มอยู่จะรับค่าใหม่หลังหยุดฟาร์ม',
        'แอปสำรองค่าปัจจุบันก่อน กลับมาได้ด้วยปุ่ม "คืนค่าก่อน sync"'),
      el('footer', {}, back(), button('สำรองแล้วใช้ข้อมูลจาก Cloudflare', () => { void act(() => (first ? api.startCloudSync(true) : api.useCloudData())); }, { primary: true })),
    ];
  }
  function askRestore() {
    const select = el('select', { onchange: () => { chosenBackup = select.value; } }, ...backups.map((backup) => el('option', { value: backup.id, selected: backup.id === chosenBackup }, backupName(backup))));
    return [
      el('h3', {}, 'คืนค่าก่อน sync?'),
      el('label', { class: 'settings-field' }, 'กลับไปใช้ข้อมูลสำรอง', select),
      points('ค่าที่ตั้งไว้ รายชื่อ PK และยอดตายของเครื่องนี้ จะกลับเป็นของวันนั้น',
        'เครื่องนี้จะหยุด sync ค่าเก่าจึงไม่ไปทับเครื่องอื่น ข้อมูลบน Cloudflare ยังอยู่',
        'ถ้าเชื่อมต่ออีกครั้ง เครื่องนี้จะกลับไปใช้ค่าบน Cloudflare ยกเว้นค่าที่แก้หลังคืนค่า',
        'ล็อกอินเกมและบัญชีที่ใช้ในเครื่องนี้ยังอยู่ครบ บัญชีที่ sync เพิ่มมาและยังไม่เคยเปิดจะหายไป',
        'คลังและสถิติของเครื่องนี้ไม่ย้อนกลับ',
        'ต้องหยุดฟาร์มก่อน แอปสำรองค่าปัจจุบันไว้ก่อนคืนค่า'),
      el('footer', {}, back(), button('สำรองแล้วคืนค่า', () => { void act(() => api.restoreSyncBackup(chosenBackup)); }, { danger: true })),
    ];
  }
  function dataPart() {
    return el('section', { class: 'cloud-web' }, el('h3', {}, 'ค่าของเครื่องนี้'),
      el('div', { class: 'cloud-buttons' }, button('ใช้ข้อมูลจาก Cloudflare ทั้งหมด', () => ask('cloud'), { disabled: sync.running }),
        backups.length ? button('คืนค่าก่อน sync', () => ask('restore'), { disabled: sync.running }) : null));
  }
  function ready() {
    const { here, found } = cloud;
    const others = found?.devices || []; const hasData = found?.docs > 0;
    return [
      el('p', { class: 'cloud-done' }, 'ติดตั้งบน Cloudflare เสร็จแล้ว'),
      el('div', { class: 'cloud-copy' }, el('span', {}, 'เครื่องนี้มี'), el('strong', {}, `${here.accounts} ตัวละคร · ${here.presets} preset · ${here.pk} รายชื่อ PK`)),
      found ? el('div', { class: 'cloud-copy' }, el('span', {}, 'บน Cloudflare'), el('strong', {}, hasData ? `มีข้อมูลแล้ว${others.length ? ` จาก ${others.map(machine).join(', ')}` : ''}` : 'ยังว่าง เครื่องนี้เป็นเครื่องแรก')) : null,
      el('p', { class: 'settings-description' }, `${found && !hasData ? 'ข้อมูลของเครื่องนี้จะถูกส่งขึ้นไปเป็นชุดแรก' : 'ถ้าค่าที่ตั้งไว้ไม่ตรงกัน จะใช้ของที่อยู่บน Cloudflare ที่มีเฉพาะในเครื่องนี้จะเก็บไว้'} แอปสำรองข้อมูลเครื่องนี้ก่อนเริ่ม ล็อกอินเกมและ Telegram ไม่ถูกส่งขึ้น`),
      cloud.way === 'token' ? el('p', { class: 'settings-description' }, 'token ชื่อ Lumivara ไม่ต้องใช้แล้ว แอปไม่ได้เก็บไว้ และลบออกจาก Cloudflare ได้เลย') : null,
      el('footer', {}, cloud.way === 'token' ? open('tokens', 'เปิดหน้าลบ token') : null, hasData ? button('ใช้ข้อมูลจาก Cloudflare ทั้งหมด', () => ask('cloud')) : null, button('เริ่ม sync', () => { void act(() => api.startCloudSync()); }, { primary: true })),
    ];
  }
  function pinForm() {
    const input = field('PIN เข้าเว็บ (ตัวเลข 6 ตัว)', 'pin', '6 ตัว');
    const box = input.querySelector('input'); box.inputMode = 'numeric'; box.maxLength = 6;
    const done = (result) => { if (result?.success) { typed.pin = ''; settingPin = false; link = ''; } return result; };
    return el('div', { class: 'cloud-box' }, input,
      el('p', { class: 'settings-description' }, 'ใส่ผิด 3 ครั้งต้องรอ 1 นาที ผิดอีกรอเพิ่มครั้งละ 1 นาที · แอปไม่เก็บ PIN ไว้ ถ้าลืมให้ตั้งใหม่ที่นี่'),
      sync.webPin ? el('p', { class: 'settings-description' }, 'เมื่อเปลี่ยน PIN ทุกเครื่องที่เข้าอยู่จะหลุดและต้องใส่ PIN ใหม่') : null,
      el('div', { class: 'cloud-buttons' }, button('บันทึก PIN', () => { void act(async () => done(await api.setWebPin(typed.pin))); }, { primary: true }),
        button('ยกเลิก', () => { settingPin = false; typed.pin = ''; message = null; render(); }),
        sync.webPin ? button('เลิกใช้ PIN', () => { void act(async () => done(await api.setWebPin(null))); }, { danger: true }) : null));
  }
  function webPart() {
    const openPin = () => { settingPin = true; message = null; render(); };
    return el('section', { class: 'cloud-web' }, el('h3', {}, 'เว็บ: ดูการ์ด คลัง จัดของ ขายของ จัดเซต'),
      el('div', { class: 'cloud-copy' }, el('code', {}, sync.url), button('คัดลอก url', () => { void act(() => api.copyWebAddress()); })),
      !sync.webPins ? null : settingPin ? pinForm() : el('p', { class: 'settings-description' }, sync.webPin ? 'เปิด url นี้จากเบราว์เซอร์ไหนก็ได้ แล้วใส่ PIN ที่ตั้งไว้' : 'ตั้ง PIN ครั้งเดียว แล้วเปิด url นี้จากเบราว์เซอร์ไหนก็ได้'),
      link ? el('div', { class: 'cloud-qr' }, qrImage(link), el('p', { class: 'settings-description' }, 'ทางลัด เข้าได้โดยไม่ต้องใส่ PIN QR ใช้ได้ครั้งเดียวภายใน 10 นาที')) : null,
      el('p', { class: 'settings-description' }, `เว็บแก้ได้แค่ราคา หมวด และตัวกรองที่บันทึกไว้ สั่งงานในเกมไม่ได้ · ${sync.viewers ? `เข้าอยู่ ${sync.viewers} เบราว์เซอร์` : 'ยังไม่มีเบราว์เซอร์ที่เข้าอยู่'}`),
      el('div', { class: 'cloud-buttons' }, sync.webPins && !settingPin ? button(sync.webPin ? 'เปลี่ยน PIN' : 'ตั้ง PIN เข้าเว็บ', openPin, { primary: !sync.webPin }) : null,
        button(link ? 'สร้าง QR ใหม่' : 'เข้าด้วย QR', () => { void act(async () => { const result = await api.getWebLink(); link = result?.link || ''; return result; }); }),
        button('เปิดบนคอมนี้', () => { void act(() => api.openWebPage()); }),
        sync.viewers ? button('ให้ทุกเครื่องออก', () => { void act(() => { link = ''; return api.closeWebPages(); }); }, { danger: true }) : null));
  }
  function connected() {
    const notes = [
      sync.storeOld ? 'ตัวกลาง sync บน Cloudflare เป็นรุ่นเก่า กด "อัปเดต" แล้วเชื่อมต่ออีกครั้ง ถึงจะตั้ง PIN เข้าเว็บและดูคลังบนเว็บได้' : '',
      sync.needLogin.length ? `ต้องเปิดสวิตช์แล้วล็อกอินครั้งแรกในเครื่องนี้: ${sync.needLogin.join(', ')}` : '',
      sync.waiting.length ? `จะรับค่าใหม่เมื่อหยุดฟาร์มหรือจบ World Boss: ${sync.waiting.join(', ')}` : '',
      sync.needsReload ? 'ลำดับบัญชี สีของตัวละคร หรือค่าหน้าจัดเซตจากอีกเครื่อง จะขึ้นเมื่อเปิดแอปครั้งถัดไป' : '',
    ].filter(Boolean);
    return [
      el('p', { class: sync.error ? 'cloud-error' : 'cloud-done' }, sync.error || (sync.running ? 'กำลัง sync…' : `sync ล่าสุด ${time(sync.lastAt)}`)),
      el('ul', { class: 'cloud-list', 'aria-label': 'เครื่องที่เชื่อมแล้ว' }, ...sync.devices.map((device) => el('li', {}, el('span', {}, machine(device)), el('small', {}, device.here ? 'เครื่องนี้' : `ล่าสุด ${time(device.seen)}`)))),
      notes.length ? el('ul', { class: 'cloud-notes' }, ...notes.map((note) => el('li', {}, note))) : null,
      sync.web ? webPart() : null,
      dataPart(),
      el('footer', {}, button('เลิกเชื่อมเครื่องนี้', () => { void act(() => api.disconnectSync()); }, { danger: true }),
        sync.storeOld || sync.error ? button(sync.storeOld ? 'อัปเดต' : 'เชื่อมต่อใหม่', () => { again = true; render(); }) : null,
        button('Sync ตอนนี้', () => { void act(() => api.syncNow()); }, { primary: true, disabled: sync.running })),
    ];
  }
  function choose() {
    return [text('บัญชีนี้เข้าถึง Cloudflare ได้หลายบัญชี เลือกที่จะเก็บข้อมูล'),
      el('div', { class: 'cloud-box' }, ...cloud.accounts.map((account) => button(account.name, () => { void act(() => api.chooseCloudAccount(account.id), { quiet: true }); }))), el('footer', {}, cancel())];
  }
  function browser() {
    return [text('ไปที่เบราว์เซอร์ ล็อกอิน Cloudflare แล้วกดอนุญาต หน้านี้จะทำต่อเองเมื่อได้รับอนุญาต'), el('footer', {}, cancel())];
  }

  function render() {
    if (!sync || !cloud) return;
    const on = sync.connected === true;
    const { phase } = cloud;
    if (phase !== 'idle' || !on) again = again && phase === 'idle' && on;
    const showConnected = on && phase === 'idle' && !again;
    for (const opener of openButtons) {
      opener.dataset.state = !on ? 'off' : sync.error ? 'error' : 'on';
      opener.title = !on ? 'ตั้งค่า Cloudflare และ sync ระหว่างเครื่อง' : sync.error || `sync ล่าสุด ${time(sync.lastAt)}`;
    }
    statusEl.textContent = message?.text || ''; statusEl.classList.toggle('error', message?.error === true);
    if (!dialog.open) return;
    if (asking && !['idle', 'ready'].includes(phase)) asking = '';
    const stage = phase === 'ready' ? 2 : ['working', 'failed', 'choose'].includes(phase) && !(phase === 'failed' && !cloud.step) ? 1 : 0;
    stages.hidden = showConnected || Boolean(asking);
    stages.replaceChildren(...STAGES.map((label, index) => el('li', { 'data-state': index < stage ? 'done' : index === stage ? 'now' : 'later', ...(index === stage ? { 'aria-current': 'step' } : {}) }, label)));
    const parts = asking === 'cloud' ? askCloud() : asking === 'restore' ? askRestore() : showConnected ? connected() : { working: work, failed: work, ready, choose, browser }[phase]?.() || connect();
    body.replaceChildren(...parts.filter(Boolean));
  }
  async function refresh() { [sync, cloud, backups] = await Promise.all([api.getSync(), api.getCloud(), api.getSyncBackups()]); }
  async function act(run, { quiet = false } = {}) {
    if (busy) return;
    busy = true; message = quiet ? null : { text: 'กำลังทำ…' }; render();
    try {
      const result = await run();
      if (result?.success) asking = '';
      message = result?.success ? (result.message ? { text: result.message } : null) : { text: result?.message || 'ทำไม่สำเร็จ', error: true };
      await refresh();
    } catch (error) { message = { text: error.message || 'ทำไม่สำเร็จ', error: true }; }
    finally { busy = false; render(); }
  }
  const close = () => { dialog.close(); setOverlay(false); };

  for (const opener of openButtons) {
    opener.addEventListener('click', async () => {
      message = null; again = false; link = ''; asking = ''; typed = { token: '', client: '', pin: '' }; settingPin = false;
      dialog.showModal(); setOverlay(true);
      try { await refresh(); } catch (error) { message = { text: error.message, error: true }; }
      render();
    });
  }
  dialog.querySelector('#cloud-close').addEventListener('click', close);
  dialog.addEventListener('cancel', () => setOverlay(false));
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
  api.on('sync:status', (next) => { sync = next; if (!isTyping()) render(); });
  api.on('cloud:status', (next) => { cloud = next; render(); });
  // A sync round must not redraw the fields under the user's cursor.
  const isTyping = () => body.contains(document.activeElement) && ['INPUT', 'SELECT'].includes(document.activeElement.tagName);
  void refresh().then(render).catch(() => {});
}
