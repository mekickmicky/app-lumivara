// Passive panel of the drawer: three sets for each game Preset of the character + job on screen, and the learned passives to fill them with.
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };

export function createPassiveView({ api, panel, badge }) {
  const stateLine = panel.querySelector('#passive-state');
  const presetTabs = panel.querySelector('#passive-presets');
  const setList = panel.querySelector('#passive-sets');
  const picker = panel.querySelector('#passive-picker');
  const pickerTitle = panel.querySelector('#passive-picker-title');
  const message = panel.querySelector('#passive-message');
  const images = new Map();
  const requested = new Set();
  let catalog = null; let accountId = null; let snapshot = null; let viewing = 0; let editing = 0; let busy = false;

  const setsShown = () => snapshot.presets[viewing].sets;
  // The Preset on screen in the game is the only one that can be worn or copied from.
  const inUse = () => viewing === snapshot.preset;
  const nameOf = (id) => catalog.passives[id]?.name || id;
  function say(text, error = false) { message.hidden = !text; message.textContent = text || ''; message.dataset.error = String(error); }

  function tile(id, onClick) {
    const button = el('button', 'passive-tile'); button.type = 'button'; button.disabled = busy;
    if (images.has(id)) { const img = el('img'); img.src = images.get(id); img.alt = ''; button.append(img); }
    button.append(el('span', '', nameOf(id)));
    button.addEventListener('click', onClick);
    return button;
  }

  async function run(work) {
    if (busy) return;
    const owner = accountId;
    busy = true; render();
    try {
      const result = await work();
      if (owner !== accountId) return;
      if (result?.snapshot) snapshot = result.snapshot;
      say(result?.success ? result.message || '' : result?.message || 'ทำไม่สำเร็จ', !result?.success);
    } catch (error) { if (owner === accountId) say(error.message || 'ทำไม่สำเร็จ', true); }
    finally { busy = false; render(); }
  }
  const saveSet = (index, ids) => run(() => api.savePassiveSet(accountId, snapshot.key, viewing, index, ids));

  function toggle(id) {
    const set = setsShown()[editing];
    if (set.includes(id)) { void saveSet(editing, set.filter((item) => item !== id)); return; }
    if (set.length >= catalog.slots) { say(`Set ${editing + 1} เต็มแล้ว กดตัวที่ใส่อยู่เพื่อเอาออกก่อน`, true); return; }
    void saveSet(editing, [...set, id]);
  }

  function renderSet(ids, index) {
    const worn = inUse() && index === snapshot.presets[viewing].active;
    const card = el('div', `passive-set${index === editing ? ' editing' : ''}`);
    const head = el('div', 'passive-set-head');
    const name = el('button', 'passive-set-name', `Set ${index + 1}${worn ? ' · ใช้อยู่' : ''}`); name.type = 'button';
    name.title = 'เลือก set นี้เพื่อแก้'; name.setAttribute('aria-pressed', String(index === editing));
    name.addEventListener('click', () => { editing = index; say(''); render(); });
    const use = el('button', 'primary', 'ใช้'); use.type = 'button'; use.title = inUse() ? 'เปลี่ยน passive ในเกมเป็น set นี้' : `สลับเป็น Preset ${viewing + 1} ในเกมก่อน`;
    use.disabled = busy || !inUse() || !ids.length || worn;
    use.addEventListener('click', () => { void run(() => api.applyPassiveSet(accountId, snapshot.key, viewing, index)); });
    const copy = el('button', '', 'ดึงจากเกม'); copy.type = 'button'; copy.title = 'ใส่ passive ที่ใช้อยู่ในเกมลง set นี้';
    copy.disabled = busy || !inUse() || !snapshot.current.length;
    copy.addEventListener('click', () => { editing = index; void saveSet(index, snapshot.current); });
    head.append(name, use, copy);
    const slots = el('div', 'passive-slots');
    for (let slot = 0; slot < catalog.slots; slot += 1) {
      const id = ids[slot];
      if (id) {
        const button = tile(id, () => { editing = index; void saveSet(index, ids.filter((item) => item !== id)); });
        const usable = snapshot.choices.includes(id);
        button.classList.toggle('blocked', !usable);
        button.title = `${nameOf(id)} · ${usable ? 'กดเพื่อเอาออก' : 'อาชีพนี้ใส่ไม่ได้หรือยังไม่ได้เรียน'}`;
        slots.append(button);
      } else {
        const empty = el('button', 'passive-tile empty', '+'); empty.type = 'button'; empty.disabled = busy; empty.title = `เลือก passive ใส่ Set ${index + 1}`;
        empty.addEventListener('click', () => { editing = index; say(''); render(); });
        slots.append(empty);
      }
    }
    card.append(head, slots);
    return card;
  }

  function render() {
    // "2-1" = Preset 2 in the game, set 1 of that Preset.
    const active = snapshot?.available ? snapshot.presets[snapshot.preset].active : -1;
    badge.textContent = snapshot?.available ? `${snapshot.preset + 1}-${active >= 0 ? active + 1 : '?'}` : '–';
    badge.title = !snapshot?.available ? 'ยังอ่าน passive จากเกมไม่ได้'
      : active >= 0 ? `Preset ${snapshot.preset + 1} · Set ${active + 1}` : `Preset ${snapshot.preset + 1} · passive ที่ใส่อยู่ไม่ตรงกับ set ไหน`;
    if (panel.hidden || !catalog) return;
    if (!snapshot?.available) {
      stateLine.textContent = 'ยังอ่าน passive จากเกมไม่ได้ เข้าเกมก่อน (ถ้าเข้าเกมอยู่แล้ว กดโหลดใหม่)';
      presetTabs.replaceChildren(); setList.replaceChildren(); picker.replaceChildren(); pickerTitle.textContent = 'เลือก passive';
      return;
    }
    const className = catalog.classes[snapshot.classId] || snapshot.classId;
    stateLine.textContent = `${snapshot.name} · ${className} · Preset ในเกม ${snapshot.preset + 1}\nใส่อยู่: ${snapshot.current.map(nameOf).join(', ') || 'ไม่มี'}\nคีย์ Set 1/2/3: ${snapshot.shortcuts.map((key) => key || 'ยังไม่ได้ตั้ง').join(' · ')}`;
    presetTabs.replaceChildren(...snapshot.presets.map((_group, index) => {
      const tab = el('button', '', `Preset ${index + 1}${index === snapshot.preset ? ' · ใช้อยู่' : ''}`); tab.type = 'button';
      tab.setAttribute('aria-pressed', String(index === viewing));
      tab.addEventListener('click', () => { viewing = index; editing = Math.max(0, snapshot.presets[index].active); say(''); render(); });
      return tab;
    }));
    setList.replaceChildren(...setsShown().map(renderSet));
    pickerTitle.textContent = `เลือก passive ใส่ Preset ${viewing + 1} · Set ${editing + 1} (${setsShown()[editing].length}/${catalog.slots})`;
    const groups = new Map();
    for (const id of snapshot.choices) { const owner = catalog.passives[id].classId; groups.set(owner, [...(groups.get(owner) || []), id]); }
    const nodes = [];
    for (const [owner, ids] of groups) {
      const grid = el('div', 'passive-slots');
      for (const id of ids) { const button = tile(id, () => toggle(id)); button.setAttribute('aria-pressed', String(setsShown()[editing].includes(id))); grid.append(button); }
      nodes.push(el('h4', '', catalog.classes[owner] || owner), grid);
    }
    picker.replaceChildren(...(nodes.length ? nodes : [el('p', 'empty-state', 'ยังไม่มี passive จากอาชีพอื่นที่เรียนแล้ว')]));
    void loadImages([...snapshot.choices, ...snapshot.presets.flatMap((group) => group.sets.flat())]);
  }

  async function loadImages(ids) {
    const wanted = [...new Set(ids)].filter((id) => !images.has(id) && !requested.has(id));
    if (!wanted.length) return;
    for (const id of wanted) requested.add(id);
    const loaded = await api.getPassiveImages(wanted).catch(() => ({}));
    for (const [id, url] of Object.entries(loaded || {})) images.set(id, url);
    if (Object.keys(loaded || {}).length) render();
  }

  function update(next) {
    if (!next || next.accountId !== accountId) return;
    if (!next.available) { snapshot = next; render(); return; }
    // Another character or job, or a Preset switch in the game: show the sets of the Preset now in use.
    if (next.key !== snapshot?.key || next.preset !== snapshot?.preset) { viewing = next.preset; editing = Math.max(0, next.presets[next.preset].active); say(''); }
    snapshot = next;
    render();
  }

  async function open() {
    // Opening the panel tries again for pictures that failed earlier.
    requested.clear();
    const owner = accountId;
    if (!catalog) catalog = await api.getPassiveCatalog().catch(() => null);
    render();
    if (owner) update(await api.getPassives(owner).catch(() => null));
  }

  function setAccount(id) {
    accountId = id || null; snapshot = null; viewing = 0; editing = 0; say(''); render();
    if (accountId && api) void api.getPassives(accountId).then(update).catch(() => {});
  }

  return { open, setAccount, update };
}
