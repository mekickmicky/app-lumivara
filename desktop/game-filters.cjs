'use strict';

// Reads and sets the game's five salvage filters: the two the bot uses while farming (auto1, auto2) and the three saved slots of the
// "ย่อยหลายชิ้น" window (slot1-3). Runs inside the game page through the game's own window; Save Mode and the bot must be off.
// Nothing is ever salvaged here. Every click goes through click(), which only accepts the controls listed in it, so the game's salvage
// button cannot be reached.
// A filter is kept as it stands in the window (shape in FILTER_KEYS). Anything that is not recognised stops the run before a change.
// Order for every change: all of "what to salvage" off -> keep rules -> read back -> only then "what to salvage" on.

const FILTER_IDS = ['auto1', 'auto2', 'slot1', 'slot2', 'slot3'];
const TAKE = ['kinds', 'offhand', 'accessory', 'armour']; // "what to salvage"; tiers alone salvage nothing
const FILTER_TIMEOUT_MS = 240_000;

const plainText = (value, max = 80) => typeof value === 'string' && value.length <= max;
const marks = (list) => Array.isArray(list) && list.length <= 60 && list.every((entry) => entry && plainText(entry.name) && typeof entry.on === 'boolean' && Object.keys(entry).length === 2);
const rows = (list) => Array.isArray(list) && list.length <= 30 && list.every((row) => Array.isArray(row) && row.length >= 2 && row.length <= 6 && row.every((field) => field && plainText(field.label) && plainText(field.value, 40) && Object.keys(field).length === 2));
const orNull = (test) => (value) => value === null || test(value);
const FILTER_KEYS = {
  kinds: marks, tiers: marks, offhand: marks, accessory: marks, armour: marks, keepMode: (value) => plainText(value, 20), invest: marks, goodMode: orNull((value) => plainText(value, 20)),
  rolls: orNull(marks), lines: (value) => plainText(value, 8), grade: orNull((value) => plainText(value, 8)), source: orNull(marks), job: orNull((value) => typeof value === 'boolean'),
  weapons: orNull(marks), sets: orNull(marks), setIds: marks, need: (value) => /^[1-9]$/.test(value), twoHand: (value) => typeof value === 'boolean', rules: rows, skip: orNull(rows), advanced: (value) => typeof value === 'boolean',
};
const validFilter = (filter) => Boolean(filter) && typeof filter === 'object' && Object.keys(filter).length === Object.keys(FILTER_KEYS).length && Object.entries(FILTER_KEYS).every(([key, test]) => Object.hasOwn(filter, key) && test(filter[key]));

// job: { op: 'read' } or { op: 'set', characterName, filters: { auto1.. slot3, manual }, before, guard, fallback }. before is what the last
// 'read' gave; a filter changed since then stops the run. guard: { slot1: [ids] } are bag pieces a slot must not list for salvage; when slot1
// does, fallback (another filter for it) is saved instead.
function gameFilterScript(token, job) {
  return `(${async function runGameFilters(opToken, work, takeKeys, filterKeys) {
    window.__lumivaraFilterToken = opToken;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const byId = (id) => document.getElementById(id);
    const shown = (element) => Boolean(element) && !element.closest('[hidden]') && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden' && element.getClientRects().length > 0;
    const text = (element) => (element?.textContent || '').replace(/[\u0000-\u001f\u200b-\u200f\u2060-\u2064\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
    const stop = (reason, detail = '') => { throw Object.assign(new Error(reason), { detail: String(detail).slice(0, 200) }); };
    // Should the page hold a second, hidden copy of the window, only the one on screen is used. Its parts are looked for inside it.
    let frame = null; // the window that came up after the press, when it is another one than #dismantle-window
    const win = () => { if (frame?.isConnected && shown(frame)) return frame; const all = [...document.querySelectorAll('[id="dismantle-window"]')]; return all.find(shown) || all[0] || null; };
    const inside = (id) => win()?.querySelector(`[id="${id}"]`) || null;
    const isOpen = () => shown(win());
    const botState = () => byId('auto-play')?.getAttribute('aria-pressed') || '';
    let rescue = false; // switching everything off after a failure goes on even when the bot or Save Mode has come back
    const check = () => {
      if (rescue) return;
      if (window.__lumivaraFilterToken !== opToken) stop('cancelled');
      if (shown(byId('battery-saver'))) stop('save-mode-on');
      if (botState() !== 'false') stop(botState() === 'true' ? 'bot-on' : 'bot-unknown');
    };
    const waitFor = async (ready, ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) { check(); if (ready()) return true; await pause(40); }
      return Boolean(ready());
    };

    // --- the only way to press anything ---
    const INSIDE = ['dismantle-kinds', 'dismantle-tiers', 'dismantle-offhand', 'dismantle-accessory', 'dismantle-armour', 'dismantle-keep-invest', 'dismantle-keep-rolls', 'dismantle-keep-source', 'dismantle-keep-job',
      'dismantle-weapons', 'dismantle-sets', 'dismantle-set-ids', 'dismantle-two-hand', 'dismantle-rules', 'dismantle-add-rule', 'dismantle-skip-rules', 'dismantle-add-skip', 'dismantle-saved', 'dismantle-hold-ok', 'dismantle-hold-no'];
    const allowed = (element) => {
      if (!(element instanceof HTMLElement) || !element.isConnected || !element.matches('button, input[type="checkbox"], input[type="radio"]')) return false;
      if (element.closest('#dismantle-confirm, [id^="dismantle-easy"], #dismantle-reset, #dismantle-take, #dismantle-keep')) return false;
      if (win()?.contains(element)) return INSIDE.some((id) => element.closest(`#${id}`)) || element.matches('[role="tab"][id^="dismantle-mode-"], [data-close]');
      return element.matches('#bag-dismantle, button.bot-dismantle-filter, button[data-toggle], button[data-close], #menu-premium-button') && !/salvage|confirm|sell/i.test(element.id);
    };
    const click = (element, guarded = true) => {
      if (guarded) check();
      if (!allowed(element)) stop('control-not-allowed', element?.id || text(element));
      if (element.disabled) stop('control-disabled', element.id || element.getAttribute('aria-label') || text(element));
      element.click();
    };
    // The game may ask before it takes a change of the filter. The salvage button is never pressed, so this is about the filter.
    const holds = [];
    const answerHold = async () => {
      if (!shown(inside('dismantle-hold'))) return;
      const words = text(inside('dismantle-hold-text')).slice(0, 200); if (!holds.includes(words)) holds.push(words);
      const about = /ตัวกรอง|เก็บ|เปลี่ยน|ช่อง|บันทึก|ตั้งค่า/.test(words);
      click(inside(about ? 'dismantle-hold-ok' : 'dismantle-hold-no')); await waitFor(() => !shown(inside('dismantle-hold')), 1500);
      if (!about) stop('question-not-known', words);
    };
    const press = async (element) => { click(element); await pause(50); await answerHold(); if (!isOpen()) stop('window-closed'); };

    // --- reading ---
    const need = (id) => inside(id) || stop('part-missing', id);
    const has = inside;
    const chipNodes = (box) => [...box.querySelectorAll('button[aria-pressed]')];
    const chipName = (button) => text(button.querySelector('span')) || button.getAttribute('aria-label') || text(button);
    const chips = (box) => chipNodes(box).map((button) => ({ name: chipName(button), on: button.getAttribute('aria-pressed') === 'true' }));
    const boxNodes = (box) => (box.matches('input[type="checkbox"]') ? [box] : [...box.querySelectorAll('input[type="checkbox"]')]);
    const boxes = (box) => boxNodes(box).map((input, index) => ({ name: (input.getAttribute('aria-label') || text(input.closest('label')) || text(input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`)) || `#${index + 1}`).slice(0, 80), on: input.checked }));
    const radios = (box) => [...box.querySelectorAll('input[type="radio"]')];
    const field = (element) => {
      if (element.matches('select, input')) return element.value;
      const inner = element.querySelector('select'); if (inner) return inner.value;
      const on = radios(element).find((input) => input.checked); return on ? on.value : stop('part-not-known', element.id);
    };
    const pick = (words) => [...win().querySelectorAll('select')].filter((node) => (node.getAttribute('aria-label') || '').includes(words) && !node.closest('#dismantle-rules, #dismantle-skip-rules'));
    const single = (words, required) => { const found = pick(words); if (found.length > 1) stop('part-twice', words); return found[0] || (required ? stop('part-missing', words) : null); };
    const removers = (box) => [...box.querySelectorAll('button')].filter((button) => /^ลบ/.test(button.getAttribute('aria-label') || text(button)));
    const rowNodes = (box) => removers(box).map((button) => { let node = button; while (node.parentElement !== box && removers(node.parentElement).length === 1) node = node.parentElement; return node; });
    const rowFields = (row) => [...row.querySelectorAll('select, input')];
    const labelOf = (node) => node.getAttribute('aria-label') || '';
    const rowValues = (box) => {
      const all = rowNodes(box);
      if (all.reduce((sum, row) => sum + rowFields(row).length, 0) !== box.querySelectorAll('select, input').length) stop('rows-not-known', box.id);
      return all.map((row) => rowFields(row).map((node) => ({ label: labelOf(node) || stop('rows-not-known', box.id), value: String(node.value) })));
    };
    const advancedTab = () => inside('dismantle-mode-advanced');
    const modeTabs = () => [...win().querySelectorAll('[role="tab"][id^="dismantle-mode-"]')];
    // Which mode the window is in. The bot's windows were seen with no tab marked as chosen: then the page that is on screen tells.
    const modeNow = () => {
      const tab = modeTabs().find((node) => node.getAttribute('aria-selected') === 'true')?.id; if (tab) return tab;
      const advanced = shown(inside('dismantle-kinds')); const easy = shown(inside('dismantle-easy')); return advanced === easy ? '' : `dismantle-mode-${advanced ? 'advanced' : 'easy'}`;
    };
    // The control for "any / all": by its id, or the only list with exactly these two choices and the game's own words.
    const keepModeNode = () => {
      if (has('dismantle-keep-mode')) return has('dismantle-keep-mode');
      const found = [...win().querySelectorAll('select')].filter((node) => [...node.options].map((option) => option.value).sort().join() === 'all,any' && /ข้อใดข้อหนึ่ง/.test(text(node)));
      return found.length === 1 ? found[0] : stop('part-missing', 'dismantle-keep-mode');
    };
    // The build of the window for a report: tags, names and states. No pieces, no character name.
    const outline = () => {
      if (!win()) return ''; const lines = []; let size = 0; const name = text(byId('mm-player-name'));
      const words = (value) => { const line = String(value).replace(/\s+/g, ' ').trim().slice(0, 80); return name ? line.split(name).join('***') : line; };
      const walk = (node, depth) => {
        if (size > 24000) return;
        const marks = ['type', 'role', 'aria-selected', 'aria-pressed', 'aria-label', 'data-scope', 'data-set-rarity', 'data-close', 'for', 'min', 'max'].filter((key) => node.hasAttribute(key)).map((key) => `${key}=${words(node.getAttribute(key))}`);
        if (node.hidden) marks.push('hidden'); else if (!shown(node)) marks.push('not-shown'); if (node.disabled) marks.push('disabled');
        if (node.matches('input[type="checkbox"], input[type="radio"]')) marks.push(node.checked ? 'checked' : 'unchecked'); else if (node.matches('select, input[type="number"]')) marks.push(`value=${words(node.value)}`);
        const own = words([...node.childNodes].filter((child) => child.nodeType === 3).map((child) => child.data).join(' '));
        const line = `${' '.repeat(Math.min(depth, 12))}${node.tagName.toLowerCase()}${node.id ? `#${words(node.id)}` : ''}${node.classList.length ? `.${words([...node.classList].join('.'))}` : ''}${marks.length ? ` [${marks.join(' ')}]` : ''}${own ? ` "${own}"` : ''}`;
        lines.push(line); size += line.length + 1;
        if (node.matches('select')) { const all = `${' '.repeat(Math.min(depth, 12) + 1)}options: ${[...node.options].slice(0, 45).map((option) => `${option.value}=${words(option.textContent)}`).join(' | ').slice(0, 900)}`; lines.push(all); size += all.length; return; }
        if (node.matches('#dismantle-take, #dismantle-keep, .dismantle-item, svg')) return;
        for (const child of node.children) walk(child, depth + 1);
      };
      walk(win(), 0); if (size > 24000) lines.push('(cut)'); return lines.join('\n');
    };
    const optional = (id, run) => (has(id) ? run(has(id)) : null);
    const PARTS = {
      kinds: () => chips(need('dismantle-kinds')), tiers: () => chips(need('dismantle-tiers')), offhand: () => chips(need('dismantle-offhand')), accessory: () => chips(need('dismantle-accessory')), armour: () => chips(need('dismantle-armour')),
      keepMode: () => field(keepModeNode()), invest: () => boxes(need('dismantle-keep-invest')), goodMode: () => optional('dismantle-good-mode', field),
      rolls: () => optional('dismantle-keep-rolls', boxes), lines: () => single('จำนวนบรรทัดออปชั่น', true).value, grade: () => single('เกรดขั้นต่ำ', false)?.value ?? null,
      source: () => optional('dismantle-keep-source', boxes), job: () => optional('dismantle-keep-job', (box) => boxNodes(box)[0]?.checked ?? null),
      weapons: () => optional('dismantle-weapons', chips), sets: () => optional('dismantle-sets', chips), setIds: () => chips(need('dismantle-set-ids')),
      need: () => String(Number(field(need('dismantle-need')))), twoHand: () => boxNodes(need('dismantle-two-hand'))[0]?.checked ?? stop('part-not-known', 'dismantle-two-hand'),
      rules: () => rowValues(need('dismantle-rules')), skip: () => optional('dismantle-skip-rules', rowValues), advanced: () => true,
    };
    // problems: every part that cannot be read is added there and the reading goes on, for a report. Without it the first one stops the run.
    const readFilter = (problems = null) => {
      if (!isOpen()) stop('window-closed');
      const out = {};
      for (const key of filterKeys) {
        try {
          out[key] = PARTS[key]();
          if ([...takeKeys, 'tiers', 'setIds'].includes(key) && (!out[key].length || new Set(out[key].map((entry) => entry.name)).size !== out[key].length)) stop('chips-not-known', key);
          if (problems && ['rolls', 'source'].includes(key) && out[key] === null) stop('part-missing', key);
        } catch (cause) { if (!problems) throw cause; problems.push(`${key}: ${cause.message} ${cause.detail || ''}`.trim()); }
      }
      return out;
    };
    // The weapon list follows what the character owns, so only the ones that are on count. "need" means nothing without rows.
    const plain = (key, filter) => {
      if (['rules', 'skip'].includes(key) && filter[key]) return filter[key].map((row) => JSON.stringify(row)).sort();
      if (key === 'weapons' && filter[key]) return filter[key].filter((entry) => entry.on).map((entry) => entry.name).sort();
      return key === 'need' && !filter.rules.length ? '' : filter[key];
    };
    const canon = (filter) => Object.fromEntries(filterKeys.filter((key) => key !== 'advanced').map((key) => [key, JSON.stringify(plain(key, filter))]));
    const differences = (a, b) => { const x = canon(a); const y = canon(b); return Object.keys(x).filter((key) => x[key] !== y[key]); };
    // The page may take a moment to show a change, so the same values must be read twice in a row.
    const settled = async () => { let seen = win(); let last = readFilter(); for (let i = 0; i < 20; i += 1) { await pause(60); check(); await answerHold(); const next = readFilter(); if (win() === seen && !differences(last, next).length) return next; last = next; seen = win(); } return stop('window-not-steady'); };
    const counts = () => { const number = (id) => { const found = /\d[\d,]*/.exec(text(inside(id))); return found && shown(inside(id)) ? Number(found[0].replace(/,/g, '')) : null; }; return { take: number('dismantle-take-count'), keep: number('dismantle-keep-count') }; };

    // --- setting ---
    const IDS = { kinds: 'dismantle-kinds', tiers: 'dismantle-tiers', offhand: 'dismantle-offhand', accessory: 'dismantle-accessory', armour: 'dismantle-armour', invest: 'dismantle-keep-invest', rolls: 'dismantle-keep-rolls', source: 'dismantle-keep-source', weapons: 'dismantle-weapons', sets: 'dismantle-sets', setIds: 'dismantle-set-ids' };
    const CHIPS = new Set([...takeKeys, 'tiers', 'weapons', 'sets', 'setIds']);
    const nodesOf = (key) => (CHIPS.has(key) ? chipNodes : boxNodes)(need(IDS[key]));
    const listOf = (key) => (CHIPS.has(key) ? chips : boxes)(need(IDS[key]));
    const setMarks = async (key, wanted) => {
      if (wanted === null) return;
      const names = listOf(key).map((entry) => entry.name); const on = new Map(wanted.map((entry) => [entry.name, entry.on]));
      const gone = wanted.find((entry) => !names.includes(entry.name) && (key !== 'weapons' || entry.on)); if (gone) stop('part-changed', `${key} ${gone.name}`);
      const added = names.find((name) => !on.has(name) && key !== 'weapons'); if (added) stop('part-changed', `${key} ${added}`);
      for (let i = 0; i < names.length; i += 1) if (listOf(key)[i]?.on !== (on.get(names[i]) || false)) await press(nodesOf(key)[i]);
    };
    const onNames = (list) => JSON.stringify(list.filter((entry) => entry.on).map((entry) => entry.name).sort());
    const wrongIn = (keys, filter) => keys.filter((key) => filter[key] && onNames(filter[key]) !== onNames(listOf(key)));
    const setGroups = async (keys, filter) => { // one press can change others (a kind and its parts), so it is gone over again
      for (let round = 0; round < 4; round += 1) { for (const key of keys) await setMarks(key, filter[key]); if (!wrongIn(keys, filter).length) return; }
      stop('chips-not-set', wrongIn(keys, filter).join(', '));
    };
    const allOff = () => Object.fromEntries(takeKeys.map((key) => [key, listOf(key).map((entry) => ({ ...entry, on: false }))]));
    const takeNothing = () => setGroups(takeKeys, allOff());
    const enter = async (node, value) => {
      check();
      if (node.matches('select') && ![...node.options].some((option) => option.value === value && !option.disabled)) stop('option-missing', `${labelOf(node) || node.id} = ${value}`);
      node.value = value; node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true }));
      await pause(50); await answerHold(); if (!isOpen()) stop('window-closed');
    };
    const setField = async (element, value) => {
      if (value === null || field(element) === value) return;
      const node = element.matches('select, input') ? element : element.querySelector('select');
      if (node) await enter(node, value); else await press(radios(element).find((input) => input.value === value) || stop('option-missing', `${element.id} = ${value}`));
    };
    const setRows = async (id, addId, wanted) => {
      if (wanted === null || JSON.stringify(rowValues(need(id)).map((row) => JSON.stringify(row)).sort()) === JSON.stringify(wanted.map((row) => JSON.stringify(row)).sort())) return;
      for (let left = rowNodes(need(id)).length; left; left -= 1) { await press(removers(need(id)).at(-1)); if (!await waitFor(() => rowNodes(need(id)).length === left - 1, 1500)) stop('row-not-removed', id); }
      for (let i = 0; i < wanted.length; i += 1) {
        await press(need(addId));
        if (!await waitFor(() => rowNodes(need(id)).length === i + 1, 1500)) stop('row-not-added', id);
        for (let j = 0; j < wanted[i].length; j += 1) {
          const { label, value } = wanted[i][j]; const node = () => rowFields(rowNodes(need(id))[i] || stop('rows-not-known', id))[j];
          if (!node() || labelOf(node()) !== label) stop('rows-not-known', `${id} ${label}`);
          if (node().value !== value) await enter(node(), value);
          if (!await waitFor(() => node()?.value === value, 800)) stop('value-not-taken', `${label} = ${value}`);
        }
      }
    };
    const setKeepRules = async (filter) => {
      for (const [id, value] of [['dismantle-good-mode', filter.goodMode]]) if (value !== null) await setField(need(id), value);
      await setField(keepModeNode(), filter.keepMode);
      await setGroups(['invest', 'rolls', 'source'].filter((key) => filter[key]), filter); await setGroups(['tiers', 'weapons', 'sets', 'setIds'].filter((key) => filter[key]), filter);
      await setField(single('จำนวนบรรทัดออปชั่น', true), filter.lines); if (filter.grade !== null) await setField(single('เกรดขั้นต่ำ', true), filter.grade);
      for (const [id, on] of [['dismantle-keep-job', filter.job], ['dismantle-two-hand', filter.twoHand]]) if (on !== null && boxNodes(need(id))[0].checked !== on) await press(boxNodes(need(id))[0]);
      await setRows('dismantle-rules', 'dismantle-add-rule', filter.rules); await setRows('dismantle-skip-rules', 'dismantle-add-skip', filter.skip);
      if (filter.rules.length) await setField(need('dismantle-need'), filter.need); // its choices follow the number of rows
    };
    // Leaves the window with exactly this filter, or with nothing to salvage.
    const setFilter = async (filter, state) => {
      if (!differences(filter, await settled()).length) return;
      const first = readFilter();
      try { await takeNothing(); } catch (cause) {
        // Not one keep rule has been changed yet, so the filter goes back to what it was.
        try { await setGroups(takeKeys, first); if (!isOpen()) stop('window-closed'); } catch (again) { state.left = 'unknown'; throw cause; } // a closed window may still hold old text
        state.left = 'unchanged'; throw cause;
      }
      state.left = 'nothing';
      await pause(120); const { take } = counts(); if (take) stop('nothing-chosen-still-takes', take);
      const empty = { ...filter, ...allOff() };
      await setKeepRules(filter); const wrong = differences(empty, await settled()); if (wrong.length) stop('not-as-asked', wrong.join(', '));
      await setGroups(takeKeys, filter); const last = differences(filter, await settled()); if (last.length) stop('not-as-asked', last.join(', '));
      state.left = 'set';
    };

    // --- windows ---
    const TITLES = { auto1: 'ตั้งตัวกรองชุด 1', auto2: 'ตั้งตัวกรองชุด 2' }; const panels = []; let ours = false; // the window is open because of this run
    // The bot's filter buttons stand in the panel that B opens. It is opened when they are not on screen and closed again at the end.
    const botKey = () => { // the player may have given the panel another key in the game's settings
      try { return Object.entries(JSON.parse(localStorage.getItem('pixelrpg.keybinds.v1') || 'null')?.key || {}).find(([name, code]) => /^panel:.*bot/.test(name) && typeof code === 'string')?.[1] || 'KeyB'; } catch { return 'KeyB'; }
    };
    const pressB = async () => {
      const code = botKey(); const options = { key: code.replace(/^Key/, '').toLowerCase(), code, bubbles: true, cancelable: true };
      document.dispatchEvent(new KeyboardEvent('keydown', options)); await pause(60); document.dispatchEvent(new KeyboardEvent('keyup', options));
    };
    const openPanel = async (find, withKey) => {
      const panel = find()?.closest('[id$="-window"], [id$="-panel"]'); const toggle = panel && document.querySelector(`button[data-toggle="${CSS.escape(panel.id)}"]`);
      const visible = () => shown(find());
      if (toggle && !shown(panel)) {
        click(toggle);
        if (await waitFor(visible, 3000)) { panels.push(() => { const close = document.querySelector(`[data-close="${CSS.escape(panel.id)}"]`) || toggle; if (visible()) click(close, false); }); return; }
      }
      if (!withKey || visible()) return;
      check(); await pressB(); if (await waitFor(visible, 3000)) panels.push(async () => { if (visible()) await pressB(); });
    };
    const openWindow = async (which) => {
      check(); window.__lumivaraFilterStep = work.op === 'read' ? 0 : out.step; if (isOpen()) stop('window-in-use');
      const find = () => { const found = which === 'manual' ? [byId('bag-dismantle')].filter(Boolean) : [...document.querySelectorAll('button.bot-dismantle-filter')].filter((button) => text(button) === TITLES[which]); return found.length === 1 ? found[0] : null; };
      if (!shown(find())) await openPanel(find, which !== 'manual');
      if (!find()) stop('open-button-missing', which === 'manual' ? 'ย่อยหลายชิ้น' : TITLES[which]);
      if (which !== 'manual') { // whether the bot uses these filters at all: only read, never ticked
        const states = ['bot-auto-dismantle', 'bot-auto-dismantle-2'].map((id) => byId(id)); states.forEach((box, i) => { if (box?.matches('input[type="checkbox"]')) out.inUse[`auto${i + 1}`] = box.checked; });
      }
      const sections = () => [...document.querySelectorAll('section, dialog, [role="dialog"], .window, [id$="-window"]')].filter(shown); const before = new Set(sections());
      ours = true; click(find() || stop('open-button-missing', which));
      if (!await waitFor(isOpen, 3000)) {
        // Only a window with the filter's own parts is used. Anything else that came up (a chat, a notice) is named by its id and left alone.
        const fresh = sections().filter((node) => !before.has(node)); frame = fresh.find((node) => node.querySelector('[id="dismantle-kinds"]')) || null;
        if (!frame) stop('window-not-opened', `${which} ${fresh.map((node) => node.id || node.tagName.toLowerCase()).slice(0, 4).join(', ')}`.trim());
      }
      await pause(150);
      // The bot's window may be filled a moment after it is shown.
      await waitFor(() => inside('dismantle-kinds')?.querySelector('button') && advancedTab(), 2500);
      const scope = win().dataset.scope || ''; const title = text(inside('dismantle-title'));
      if (which === 'manual' ? scope !== 'bag' : scope === 'bag' && title === 'ย่อยหลายชิ้น') stop('wrong-window', `${which}: ${scope || '-'} ${title}`);
      const tab = advancedTab() || stop('part-missing', 'dismantle-mode-advanced'); await waitFor(modeNow, 2500);
      const mode = modeNow() || stop('part-not-known', 'dismantle-mode'); const advanced = mode === tab.id; let other = null;
      if (!advanced) {
        other = inside(mode) ? mode : stop('part-missing', mode);
        await press(tab); if (!await waitFor(() => modeNow() === tab.id, 1500)) stop('advanced-not-opened');
      }
      return { which, scope, title, other, advanced };
    };
    const closeWindow = async (page, asBefore = true) => {
      if (!isOpen()) return;
      if (asBefore && page?.other) { click(inside(page.other), false); await pause(100); }
      click(win().querySelector('[data-close="dismantle-window"]') || win().querySelector('[data-close]') || document.querySelector('[data-close="dismantle-window"]') || stop('window-not-closed', 'no close button'), false);
      for (let i = 0; i < 50 && isOpen(); i += 1) await pause(40);
      if (isOpen()) stop('window-not-closed');
      frame = null;
    };
    const slotButton = (n, words) => {
      const all = [...need('dismantle-saved').querySelectorAll('button')].filter((button) => `${button.getAttribute('aria-label') || ''} ${text(button)}`.includes(words));
      return all.length === 3 ? all[n - 1] : stop('slots-not-known', `${words} ${all.length}`);
    };
    const slotEmpty = (n) => slotButton(n, 'เรียกใช้').disabled || /ว่าง/.test(text(slotButton(n, 'เรียกใช้').closest('li, .dismantle-slot') || slotButton(n, 'เรียกใช้')));
    const loadSlot = async (n) => { await press(slotButton(n, 'เรียกใช้')); await pause(250); return settled(); };

    const out = { filters: {}, pages: {}, results: {}, manualLeft: 'unchanged', step: 0, problems: [], outlines: {}, seen: {}, inUse: {}, holds, characterName: text(byId('mm-player-name')), warnings: [] };
    let page = null; let manualBefore = null; let manualTouched = false; let reason = ''; let detail = ''; let at = '';
    const putManualBack = async () => { // the window's own working filter, which loading a slot replaces
      if (!manualTouched || !manualBefore) return;
      const state = {}; await setFilter(work.op === 'set' ? work.filters.manual || manualBefore : manualBefore, state); manualTouched = false; out.manualLeft = 'restored';
    };
    try {
      check();
      if (!out.characterName) stop('name-unknown');
      if (work.characterName && out.characterName.toLowerCase() !== work.characterName.toLowerCase()) stop('other-character', out.characterName);
      if (isOpen()) await closeWindow(null); // left open by the player; closing it keeps what is set there
      if (work.op === 'read') {
        // A window that is not as expected does not end the reading: the others are looked at too, so that one run shows everything.
        // Nothing is changed on the way, and what stops the run for another reason (bot, Save Mode, a question, no time) still does.
        const halt = new Set(['cancelled', 'save-mode-on', 'bot-on', 'bot-unknown', 'question-not-known', 'window-not-closed', 'window-in-use', 'control-not-allowed']); let firstProblem = null;
        const whole = (filter) => { for (const key of ['rolls', 'source']) if (filter[key] === null) stop('part-missing', key); return filter; };
        const look = async (name, run) => {
          at = name;
          try { await run(); } catch (cause) {
            if (halt.has(cause?.message)) throw cause;
            firstProblem ||= { cause, name }; out.problems.push(`${name}: ${cause?.message || cause} ${cause?.detail || ''}`.trim());
            const id = name.startsWith('slot') ? 'manual' : name;
            if (isOpen() && !out.outlines[id]) { out.outlines[id] = outline(); const more = []; readFilter(more); out.problems.push(...more.map((line) => `${name}: ${line}`)); }
          }
        };
        await look('manual', async () => { page = await openWindow('manual'); manualBefore = { ...whole(await settled()), advanced: page.advanced }; out.seen.manual = outline(); out.filters.manual = manualBefore; out.pages.manual = { scope: page.scope, title: page.title }; });
        if (manualBefore) {
          for (const n of [1, 2, 3]) await look(`slot${n}`, async () => { if (slotEmpty(n)) { out.filters[at] = null; return; } manualTouched = true; out.filters[at] = await loadSlot(n); });
          at = 'manual'; await putManualBack();
        }
        await closeWindow(page); page = null;
        for (const id of ['auto1', 'auto2']) {
          await look(id, async () => { page = await openWindow(id); out.filters[id] = { ...whole(await settled()), advanced: page.advanced }; out.seen[id] = outline(); out.pages[id] = { scope: page.scope, title: page.title }; });
          await closeWindow(page); page = null;
        }
        if (firstProblem) { at = firstProblem.name; throw firstProblem.cause; }
      } else {
        // Slots first: a mistake there salvages nothing. The bot's filters are only touched when all of that has worked.
        at = 'manual'; page = await openWindow('manual'); manualBefore = await settled(); manualTouched = true;
        for (const n of [1, 2, 3]) {
          at = `slot${n}`; const old = work.before[at];
          if (slotEmpty(n) ? old !== null : old === null || differences(old, await loadSlot(n)).length) stop('changed-since-read');
        }
        // Most rows first: if the game has a limit for them, it shows before anything is saved.
        const rowsOf = (n) => work.filters[`slot${n}`]?.rules.length || 0; const listed = () => new Set([...need('dismantle-take').querySelectorAll('[data-item-detail^="gear:"]')].map((node) => node.dataset.itemDetail.slice(5)));
        for (const n of [1, 2, 3].sort((a, b) => rowsOf(b) - rowsOf(a))) {
          const id = `slot${n}`; const wanted = work.filters[id]; at = id; out.step += 1; window.__lumivaraFilterStep = out.step;
          if (!wanted) { out.results[id] = { status: slotEmpty(n) ? 'same' : 'cannot-empty' }; continue; }
          out.results[id] = { status: 'failed' };
          const guard = work.guard?.[id] || []; const wrongly = () => { const list = listed(); return guard.filter((piece) => list.has(piece)); };
          await setFilter(wanted, {}); await pause(300); let taken = wrongly(); let fallback = false;
          if (taken.length && id === 'slot1' && work.fallback) { fallback = true; work.filters[id] = work.fallback; await setFilter(work.fallback, {}); await pause(300); taken = wrongly(); }
          const seen = { ...counts(), fallback, guarded: guard.length, taken: taken.slice(0, 40) };
          await press(slotButton(n, 'บันทึกลงช่อง')); await pause(300); await answerHold();
          out.results[id] = { status: 'saved', ...seen };
        }
        for (const n of [1, 2, 3]) { // what the slots really hold
          const id = `slot${n}`; if (!work.filters[id]) continue; at = id;
          const wrong = differences(work.filters[id], await loadSlot(n)); if (wrong.length) { out.results[id].status = 'different'; stop('not-as-asked', wrong.join(', ')); }
          out.results[id].status = 'ok';
        }
        at = 'manual'; await putManualBack(); await closeWindow(page); page = null;
        for (const id of ['auto1', 'auto2']) {
          at = id; out.step += 1; const state = { left: 'unchanged' }; out.results[id] = { status: 'failed', left: state.left };
          page = await openWindow(id);
          if (differences(work.before[id], await settled()).length) stop('changed-since-read');
          try { await setFilter(work.filters[id], state); } catch (cause) {
            if (state.left !== 'unchanged') {
              rescue = true;
              try { if (!isOpen()) page = await openWindow(id); await takeNothing(); if (!isOpen()) stop('window-closed'); state.left = 'nothing'; } catch (again) { state.left = 'unknown'; out.warnings.push(`${id}: ${again?.message || again}`); } finally { rescue = false; }
            }
            throw cause;
          } finally { out.results[id].left = state.left; }
          await closeWindow(page, work.filters[id].advanced === false); page = null; // the advanced page stays chosen: that is the filter that was set
          out.results[id] = { status: 'saved', left: 'set' };
        }
        for (const id of ['auto1', 'auto2']) { // opened again: closing must have kept it, and the two must not be one and the same
          at = id; page = await openWindow(id); const wrong = differences(work.filters[id], await settled());
          if (wrong.length || (work.filters[id].advanced && !page.advanced)) { out.results[id] = { status: 'different', left: 'unknown' }; rescue = true; try { await takeNothing(); out.results[id].left = 'nothing'; } finally { rescue = false; } stop('not-kept', wrong.join(', ') || 'advanced'); }
          await closeWindow(page); page = null; out.results[id] = { status: 'ok', left: 'set' };
        }
      }
    } catch (cause) {
      if (work.op !== 'read' && isOpen()) { try { out.outlines[at] = outline(); } catch (again) { out.warnings.push(`outline: ${again?.message || again}`); } }
      reason = cause?.message || 'filters-failed'; detail = `${at}${cause?.detail ? `: ${cause.detail}` : ''}`; } finally {
      try { if (page?.which === 'manual' && isOpen()) await putManualBack(); } catch (cause) { out.warnings.push(`manual: ${cause?.message || cause}`); }
      if (manualTouched) out.manualLeft = 'changed';
      try { if (isOpen() && ours) await closeWindow(page, !reason || page?.which === 'manual' || work.op === 'read'); } catch (cause) { out.warnings.push(`close: ${cause?.message || cause}`); }
for (const close of panels) { try { await close(); } catch (cause) { out.warnings.push(`panel: ${cause?.message || cause}`); } }
    }
    return { success: !reason, reason, detail, ...out };
  }.toString()})(${JSON.stringify(token)}, ${JSON.stringify(job)}, ${JSON.stringify(TAKE)}, ${JSON.stringify(Object.keys(FILTER_KEYS))})`;
}

// What every recommended filter must have, whatever the page sends: refined, carded, rerolled and traded pieces stay, and the group of
// "good options" is off, as a top FLEE alone would keep a piece.
const ticked = (list, words) => Boolean(list?.some((entry) => entry.name.includes(words) && entry.on));
const isRecommended = (filter) => validFilter(filter) && ['ตีบวกแล้ว', 'มีการ์ด', 'สุ่มออฟแล้ว'].every((words) => ticked(filter.invest, words)) && ticked(filter.source, 'ชิ้นที่ซื้อ')
  && Boolean(filter.rolls) && !filter.rolls.some((entry) => entry.on) && [null, '0'].includes(filter.grade) && filter.rules.length > 0 && filter.advanced;

// A filter written with the names we know, laid over what the game shows. A choice that has to be on and is not there throws, so nothing is
// changed; one that the game has and we do not know stays off.
function fitFilter(filter, now) {
  const missing = (key, name) => { throw Object.assign(new Error('part-changed'), { reason: 'part-changed', detail: `${key} ${name}` }); };
  const list = (key) => {
    if (now[key] === null) { const on = filter[key].find((entry) => entry.on); if (on || key === 'rolls') missing(key, on?.name || ''); return null; }
    for (const entry of filter[key]) if (entry.on && !now[key].some((other) => other.name === entry.name)) missing(key, entry.name);
    return now[key].map(({ name }) => ({ name, on: filter[key].some((entry) => entry.on && entry.name === name) }));
  };
  const out = { ...filter };
  for (const key of ['kinds', 'tiers', 'offhand', 'accessory', 'armour', 'invest', 'rolls', 'source', 'weapons', 'sets', 'setIds']) out[key] = list(key);
  // All tiers, whatever the game calls them.
  out.tiers = now.tiers.map(({ name }) => ({ name, on: true }));
  for (const key of ['goodMode', 'grade', 'job', 'skip']) if (now[key] === null) out[key] = null;
  return out;
}
// The window is not the one this was written for: the next character would stop at the same place.
const WINDOW_REASONS = new Set(['open-button-missing', 'window-not-opened', 'wrong-window', 'advanced-not-opened', 'part-missing', 'part-twice', 'part-not-known', 'part-changed', 'chips-not-known', 'rows-not-known', 'slots-not-known',
  'question-not-known', 'control-not-allowed', 'control-disabled', 'option-missing', 'value-not-taken', 'row-not-added', 'row-not-removed', 'chips-not-set', 'not-as-asked', 'nothing-chosen-still-takes', 'not-kept', 'window-not-closed']);

module.exports = { FILTER_IDS, FILTER_TIMEOUT_MS, WINDOW_REASONS, validFilter, isRecommended, fitFilter, gameFilterScript };
