'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

// Daily tasks per account: claim the quest reward, claim the login reward, fight the Arena tickets.
// User 2026-12-22: one account at a time, in the order the toggles were switched on; the game resets at
// 00:00 but the run starts at 01:00 so quests have time to complete. An enabled task with no record for
// the current run day is done straight away.

const DAILY_TASK_KINDS = Object.freeze(['quest', 'daily', 'arena']);
const DAILY_TASK_LABELS = Object.freeze({ quest: 'Quest', daily: 'Daily', arena: 'Arena' });
const RUN_DAY_OFFSET_MS = 60 * 60 * 1000; // a run day starts at 01:00 local time
const QUEST_RECHECK_MS = 30 * 60 * 1000; // quest not complete yet: look again
const DEFER_MS = 60 * 1000;
const RETRY_BASE_MS = 5 * 60 * 1000;
const RETRY_MAX_MS = 60 * 60 * 1000;
const MAX_RELOCKS_PER_RUN = 4; // Save Mode came back in the middle of a fight: unlock and carry on this many times
const MAX_ARENA_ROUNDS_PER_RUN = 20; // safety stop only; the ticket count decides when Arena is finished

function dailyRunDay(timestamp) {
  const date = new Date(timestamp - RUN_DAY_OFFSET_MS);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// Dev runs keep a log inside the project (logs/daily-tasks.log): the Dashboard row is gone once the page is reopened.
function devLog(account, message) {
  if (/\.asar([\\/]|$)/.test(__dirname)) return;
  const dir = path.join(__dirname, '..', 'logs');
  const line = `${new Date().toISOString()} [${account?.name || account?.id || '-'}] ${message}\n`;
  void fs.mkdir(dir, { recursive: true }).then(() => fs.appendFile(path.join(dir, 'daily-tasks.log'), line)).catch(() => {});
}

// getTasks(account) -> stored { quest: { enabled, enabledAt, doneDay, doneAt, note }, ... }
// saveTask(account, kind, patch) -> merges and persists
// isEligible(account) -> { eligible, reason }
// openSession(account) -> { ensureUnlocked(), run(kind), close() }
function createDailyTasksController({ getAccounts, getTasks, saveTask, isEligible, openSession, onChange = () => {}, log = () => {}, now = Date.now, intervalMs = 5000 }) {
  const runtime = new Map(); // `${accountId}:${kind}` -> { day, status, note, notBefore, failures }
  const idleOwed = new Set(); // accounts whose game idle Save Mode setting still has to be put back
  let timer = null;
  let stopped = true;
  let running = false;

  const keyOf = (accountId, kind) => `${accountId}:${kind}`;
  const taskOf = (account, kind) => getTasks(account)?.[kind] || {};
  const runtimeOf = (accountId, kind) => {
    const entry = runtime.get(keyOf(accountId, kind));
    return entry && entry.day === dailyRunDay(now()) ? entry : null; // waits and errors do not carry into a new day
  };
  const setRuntime = (account, kind, patch) => {
    const previous = runtimeOf(account.id, kind) || { status: 'queued', note: '', notBefore: 0, failures: 0 };
    const next = { ...previous, ...patch, day: dailyRunDay(now()) };
    const changed = next.status !== previous.status || next.note !== previous.note || !runtime.has(keyOf(account.id, kind));
    runtime.set(keyOf(account.id, kind), next);
    if (changed) onChange(account);
  };
  const exists = (account) => getAccounts().includes(account);
  const isDone = (account, kind) => taskOf(account, kind).doneDay === dailyRunDay(now());
  const pendingKinds = (account, onlyReady = true) => DAILY_TASK_KINDS
    .filter((kind) => taskOf(account, kind).enabled === true && !isDone(account, kind)
      && (!onlyReady || (runtimeOf(account.id, kind)?.notBefore || 0) <= now()))
    .sort((a, b) => (taskOf(account, a).enabledAt || 0) - (taskOf(account, b).enabledAt || 0));

  const markDone = async (account, kind, note) => {
    await saveTask(account, kind, { doneDay: dailyRunDay(now()), doneAt: now(), note });
    runtime.delete(keyOf(account.id, kind));
    log(account, 'info', `${DAILY_TASK_LABELS[kind]}: ${note}`);
    devLog(account, `${kind} done: ${note}`);
    onChange(account);
  };
  const markFailed = (account, kind, message) => {
    const failures = (runtimeOf(account.id, kind)?.failures || 0) + 1;
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
    setRuntime(account, kind, { status: 'error', note: message, notBefore: now() + wait, failures });
    log(account, 'warning', `${DAILY_TASK_LABELS[kind]}: ${message} · ลองใหม่ใน ${Math.round(wait / 60000)} นาที`);
    devLog(account, `${kind} failed: ${message} · retry in ${Math.round(wait / 60000)} min`);
  };
  const markDeferred = (account, kind, reason) => {
    setRuntime(account, kind, { status: 'waiting', note: reason, notBefore: now() + DEFER_MS });
    devLog(account, `${kind} deferred: ${reason}`);
  };

  // User 2026-12-26: the game's idle Save Mode is off while the tasks run and goes back to its old value afterwards.
  // World Boss and dungeons manage the same setting, so an account that went into one is put back once it is free again.
  const restoreIdle = async (account, session) => {
    if (!(await isEligible(account)).eligible) return;
    const result = await session.run('idle-restore');
    if (result?.success) { idleOwed.delete(account.id); devLog(account, `idle Save Mode restored: ${result.value || 'unchanged'}`); }
  };

  // Returns false when the whole session must stop (the account became busy).
  const runTask = async (account, kind, session) => {
    setRuntime(account, kind, { status: 'running', note: 'กำลังทำ' });
    if (kind !== 'arena') {
      await session.ensureUnlocked();
      const result = await session.run(kind);
      if (!result?.success) throw new Error(result?.reason || 'ทำไม่สำเร็จ');
      if (result.claimed > 0) await markDone(account, kind, result.claimed > 1 ? `รับรางวัลแล้ว ${result.claimed} ครั้ง` : 'รับรางวัลแล้ว');
      else if (result.state === 'claimed') await markDone(account, kind, 'รับไปแล้วก่อนหน้านี้');
      else {
        setRuntime(account, kind, { status: 'waiting', note: 'ยังรับรางวัลไม่ได้ · จะเช็กอีกครั้งใน 30 นาที', notBefore: now() + QUEST_RECHECK_MS });
        log(account, 'info', `${DAILY_TASK_LABELS[kind]}: ยังรับรางวัลไม่ได้ (ปุ่ม: ${result.buttonText || 'ไม่พบ'})`);
      }
      return true;
    }
    let fought = 0;
    let relocks = 0;
    for (let round = 0; round < MAX_ARENA_ROUNDS_PER_RUN; round += 1) {
      if (stopped || !exists(account)) return false;
      if (taskOf(account, kind).enabled !== true) { runtime.delete(keyOf(account.id, kind)); onChange(account); return true; }
      if (round > 0) {
        const eligibility = await isEligible(account);
        if (!eligibility.eligible) { markDeferred(account, kind, eligibility.reason); return false; }
      }
      await session.ensureUnlocked();
      const result = await session.run(kind);
      devLog(account, `arena round ${round + 1}: ${JSON.stringify(result)}`);
      if (result?.resumed) fought += 1;
      if (result?.saveMode === true && relocks < MAX_RELOCKS_PER_RUN) {
        relocks += 1; // the next round unlocks again and first closes the fight that was left on screen
        continue;
      }
      if (!result?.success) throw new Error(`${result?.reason || 'สู้ไม่สำเร็จ'}${fought ? ` (สู้ไปแล้ว ${fought} รอบ)` : ''}`);
      if (result.fought) fought += 1;
      if (result.remaining === 0) { await markDone(account, kind, fought ? `สู้ครบแล้ว ${fought} รอบ` : 'ตั๋ววันนี้หมดแล้ว'); return true; }
      setRuntime(account, kind, { status: 'running', note: `สู้แล้ว ${fought} รอบ · เหลือตั๋ว ${result.remaining}` });
    }
    throw new Error(`หยุดที่ ${MAX_ARENA_ROUNDS_PER_RUN} รอบเพื่อความปลอดภัย`);
  };

  const runAccount = async (account) => {
    let session = null;
    try {
      session = await openSession(account);
      idleOwed.add(account.id);
      devLog(account, `session start: ${pendingKinds(account).join(', ')}`);
      const attempted = new Set();
      // Re-read the list every time so a toggle switched on meanwhile joins this same unlock.
      while (!stopped && exists(account)) {
        const kind = pendingKinds(account).find((item) => !attempted.has(item));
        if (!kind) break;
        attempted.add(kind);
        const eligibility = await isEligible(account);
        if (!eligibility.eligible) { markDeferred(account, kind, eligibility.reason); break; }
        try { if (!await runTask(account, kind, session)) break; }
        catch (error) { if (!stopped) markFailed(account, kind, error?.message || 'ทำไม่สำเร็จ'); }
      }
    } catch (error) {
      if (!stopped) for (const kind of pendingKinds(account)) markFailed(account, kind, error?.message || 'ปลด Save Mode ไม่สำเร็จ');
    } finally {
      if (session) {
        if (idleOwed.has(account.id)) await restoreIdle(account, session).catch(() => {});
        await session.close().catch(() => {});
      }
    }
  };

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      for (const id of [...idleOwed]) {
        const account = getAccounts().find((item) => item.id === id);
        if (!account) idleOwed.delete(id);
        else if ((await isEligible(account)).eligible) await restoreIdle(account, await openSession(account)).catch(() => {});
      }
      if (stopped) return;
      const queue = getAccounts().map((account) => ({ account, kinds: pendingKinds(account) })).filter((row) => row.kinds.length)
        .sort((a, b) => (taskOf(a.account, a.kinds[0]).enabledAt || 0) - (taskOf(b.account, b.kinds[0]).enabledAt || 0));
      let picked = null;
      for (const row of queue) {
        const eligibility = await isEligible(row.account);
        if (stopped) return;
        if (eligibility.eligible && !picked) picked = row.account;
        else if (eligibility.eligible) for (const kind of row.kinds) setRuntime(row.account, kind, { status: 'queued', note: 'รอคิว' });
        // Checked again on the next tick: an account that has just come back must not wait a full minute.
        else for (const kind of row.kinds) setRuntime(row.account, kind, { status: 'waiting', note: eligibility.reason });
      }
      if (picked) await runAccount(picked);
    } catch (error) { console.warn('[App Lumivara] Daily tasks tick failed:', error?.message || error); }
    finally { running = false; }
  };

  async function setEnabled(account, kind, enabled) {
    const task = taskOf(account, kind);
    if ((task.enabled === true) !== enabled) {
      await saveTask(account, kind, enabled ? { enabled: true, enabledAt: now() } : { enabled: false });
      const entry = runtimeOf(account.id, kind);
      if (entry?.status !== 'running') runtime.delete(keyOf(account.id, kind));
    }
    onChange(account);
    void tick();
  }

  function snapshot(account) {
    return Object.fromEntries(DAILY_TASK_KINDS.map((kind) => {
      const task = taskOf(account, kind);
      const entry = runtimeOf(account.id, kind);
      const done = isDone(account, kind);
      return [kind, { enabled: task.enabled === true, status: entry?.status === 'running' ? 'running' : done ? 'done' : task.enabled === true ? entry?.status || 'queued' : 'off',
        note: entry?.status === 'running' ? entry.note : done ? task.note || '' : entry?.note || '', doneAt: done ? task.doneAt || null : null }];
    }));
  }

  return {
    start() { if (!stopped) return; stopped = false; timer = setInterval(() => { void tick(); }, intervalMs); },
    stop() { stopped = true; if (timer) clearInterval(timer); timer = null; },
    setEnabled, snapshot, tick,
  };
}

// Runs inside the game page. Save Mode must already be off (the caller holds game access).
// Arena: one call is one fight. It only ever clicks #arena-fight while tickets remain and never touches the
// "ซื้อรอบเพิ่ม" button (data-ar-extra), which costs Gold.
function dailyTaskScript(kind, token) {
  return `(${async function runDailyTask(task, opToken) {
    window.__lumivaraDailyTaskToken = opToken;
    // The old value is kept in the page's storage, so a run cut off by a reload can still put it back later.
    const idleKey = 'lumivara.dailyTasks.idleBefore';
    const setIdle = (value) => {
      const select = document.getElementById('battery-saver-idle');
      if (!select || ![...select.options].some((option) => option.value === value)) return false;
      if (select.value !== value) {
        select.value = value;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return select.value === value;
    };
    const idleValue = () => document.getElementById('battery-saver-idle')?.value || '';
    if (task === 'idle-restore') {
      const before = localStorage.getItem(idleKey);
      // Not 'off' any more: something else (World Boss, dungeon) has already set it, leave that alone.
      if (before && idleValue() === 'off' && !setIdle(before)) return { success: false, reason: 'idle-restore-failed' };
      localStorage.removeItem(idleKey);
      return { success: true, value: idleValue() };
    }
    const idleBefore = idleValue();
    if (idleBefore && idleBefore !== 'off') { localStorage.setItem(idleKey, idleBefore); setIdle('off'); }
    const pause = async (ms) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (window.__lumivaraDailyTaskToken !== opToken) throw new Error('ยกเลิกแล้ว');
      if (visible(document.getElementById('battery-saver'))) throw Object.assign(new Error('Save Mode กลับมาล็อคระหว่างทำ'), { saveMode: true });
    };
    const visible = (element) => {
      if (!element || element.closest('[hidden], [aria-hidden="true"]')) return false;
      return typeof element.checkVisibility === 'function' ? element.checkVisibility({ visibilityProperty: true })
        : getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden';
    };
    const enabled = (button) => visible(button) && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
    const waitFor = async (check, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const value = check();
        if (value) return value;
        await pause(100);
      }
      return check() || null;
    };
    const label = (element) => (element?.textContent || '').replace(/\s+/g, ' ').trim();
    const windowId = { quest: 'quest-window', daily: 'daily-window', arena: 'arena-window' }[task];
    const isOpen = () => visible(document.getElementById(windowId));
    const toggleButton = () => document.querySelector(`button[data-toggle="${windowId}"]`);
    // Remembered on the page: a run cut off by Save Mode leaves its window open, and the next run must still close it.
    let opened = window.__lumivaraDailyOpenedWindow === windowId;

    const openWindow = async () => {
      if (isOpen()) return;
      const button = toggleButton();
      if (!button || button.disabled) throw new Error('ไม่พบปุ่มเปิดหน้าต่าง');
      button.click();
      opened = true;
      window.__lumivaraDailyOpenedWindow = windowId;
      if (!await waitFor(isOpen, 10000)) throw new Error('เปิดหน้าต่างไม่สำเร็จ');
      await pause(1500); // let the window load its live numbers
    };
    const closeWindow = async () => {
      if (!opened || !isOpen()) return;
      const close = [...document.querySelectorAll(`button[data-close="${windowId}"]`)].find(visible);
      (close || toggleButton())?.click();
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && isOpen()) await new Promise((resolve) => setTimeout(resolve, 100));
      if (!isOpen()) window.__lumivaraDailyOpenedWindow = null;
    };

    const claimReward = async () => {
      const button = () => document.getElementById(`${task}-claim`);
      // The badge's own state only: its menu group may be folded, which must not read as "nothing to claim".
      const badge = () => {
        const element = document.getElementById(`${task}-badge`);
        if (!element || element.hidden) return '';
        const style = getComputedStyle(element);
        return style.display === 'none' || style.visibility === 'hidden' ? '' : label(element);
      };
      const signature = () => [enabled(button()), label(button()), badge()].join('|');
      await waitFor(() => enabled(button()), 5000);
      let claimed = 0;
      const limit = task === 'quest' ? 10 : 1;
      while (claimed < limit && enabled(button())) {
        const before = signature();
        button().click();
        await waitFor(() => signature() !== before, 8000);
        await pause(1200); // a refused claim puts the button back as it was
        if (signature() === before) throw new Error('กดรับรางวัลแล้วแต่เกมยังไม่ยืนยัน');
        claimed += 1;
      }
      if (claimed) return { success: true, claimed };
      const buttonText = label(button());
      const already = /แล้ว|claimed/i.test(buttonText);
      // The login reward is always claimable once a day, so no button and no badge means it was taken.
      if (task === 'daily') {
        if (already || !badge()) return { success: true, claimed: 0, state: 'claimed', buttonText };
        throw new Error('ยังมีรางวัลค้างอยู่ แต่ปุ่มรับรางวัลกดไม่ได้');
      }
      return { success: true, claimed: 0, state: already ? 'claimed' : 'not-ready', buttonText };
    };

    const tickets = () => {
      const match = label(document.querySelector('#arena-tickets b') || document.getElementById('arena-tickets')).match(/(\d+)\s*\/\s*(\d+)/);
      return match ? Number(match[1]) : null;
    };
    const find = (selector) => [...document.querySelectorAll(selector)].find(enabled) || null;
    const skipButton = () => find('button[data-ar-skip]');
    const backButton = () => find('button[data-ar-close]');
    // Press "ข้าม" while it is offered, then "กลับ" once the result is shown.
    const finishFight = async () => {
      const deadline = Date.now() + 90000;
      let skippedAt = 0;
      while (Date.now() < deadline) {
        // "ข้าม" stays on screen for the whole replay; "กลับ" only shows once the result is up.
        const skip = skipButton(); const back = backButton();
        if (!back && skip && Date.now() - skippedAt > 5000) { skip.click(); skippedAt = Date.now(); }
        else if (back) {
          back.click();
          if (await waitFor(() => !backButton(), 5000)) return;
          throw new Error('กดกลับแล้วหน้าต่อสู้ไม่ปิด');
        }
        await pause(200);
      }
      // The server has already decided this fight, so leave the replay instead of covering the game with it.
      document.querySelector('#arena-replay button[data-ar-close]')?.click();
      throw new Error('รอผลการต่อสู้นานเกินไป');
    };
    const fightArena = async () => {
      let before = await waitFor(() => tickets(), 5000);
      if (before === null) before = tickets();
      if (before === null) throw new Error('อ่านจำนวนตั๋ว Arena ไม่ได้');
      if (before === 0) return { success: true, fought: false, remaining: 0 };
      const fight = await waitFor(() => { const button = document.getElementById('arena-fight'); return enabled(button) ? button : null; }, 10000);
      if (!fight) throw new Error('ปุ่มหาคู่ต่อสู้กดไม่ได้');
      fight.click();
      if (!await waitFor(() => skipButton() || backButton(), 45000)) throw new Error('หาคู่ต่อสู้ไม่สำเร็จ');
      await finishFight();
      if (!await waitFor(() => { const left = tickets(); return left !== null && left < before; }, 10000)) throw new Error('สู้แล้วแต่จำนวนตั๋วไม่ลด');
      return { success: true, fought: true, remaining: tickets() };
    };

    // Second guard next to the idle setting above. The game enters Save Mode after an idle minute and button.click() does not count as activity. Save Mode puts the game
    // loop to sleep, so an Arena replay never ends and "กลับ" never shows (user 2026-12-26: every account stuck at 2 rounds
    // left). The game's idle timer listens for pointermove on window, so report one while a task runs.
    const stayAwake = () => window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: Math.round(innerWidth / 2), clientY: Math.round(innerHeight / 2) }));
    stayAwake();
    const awakeTimer = setInterval(stayAwake, 5000);
    let resumed = false;
    try {
      const name = label(document.getElementById('mm-player-name'));
      if (!name || name === '-') throw new Error('ยังไม่ได้เข้าตัวละคร');
      // A fight left on screen must be closed first: while it shows, the game hides every other window
      // (body.arena-watching), so no window can be opened and each retry failed the same way.
      if (skipButton() || backButton()) {
        await finishFight();
        resumed = true;
        document.querySelector('button[data-close="arena-window"]')?.click(); // "กลับ" brings this window back
        await pause(300);
      }
      await openWindow();
      const result = task === 'arena' ? await fightArena() : await claimReward();
      return { ...result, resumed, idle: idleValue() };
    } catch (error) {
      return { success: false, reason: error && error.message ? error.message : String(error), saveMode: Boolean(error?.saveMode), resumed, idle: idleValue(), tickets: tickets() };
    } finally {
      try { await closeWindow(); } catch {}
      clearInterval(awakeTimer);
    }
  }.toString()})(${JSON.stringify(kind)}, ${JSON.stringify(token)})`;
}

module.exports = { DAILY_TASK_KINDS, createDailyTasksController, dailyTaskScript, dailyRunDay };
