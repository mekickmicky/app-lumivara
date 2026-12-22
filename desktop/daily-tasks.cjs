'use strict';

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
const MAX_ARENA_ROUNDS_PER_RUN = 20; // safety stop only; the ticket count decides when Arena is finished

function dailyRunDay(timestamp) {
  const date = new Date(timestamp - RUN_DAY_OFFSET_MS);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// getTasks(account) -> stored { quest: { enabled, enabledAt, doneDay, doneAt, note }, ... }
// saveTask(account, kind, patch) -> merges and persists
// isEligible(account) -> { eligible, reason }
// openSession(account) -> { ensureUnlocked(), run(kind), close() }
function createDailyTasksController({ getAccounts, getTasks, saveTask, isEligible, openSession, onChange = () => {}, log = () => {}, now = Date.now, intervalMs = 5000 }) {
  const runtime = new Map(); // `${accountId}:${kind}` -> { day, status, note, notBefore, failures }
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
    onChange(account);
  };
  const markFailed = (account, kind, message) => {
    const failures = (runtimeOf(account.id, kind)?.failures || 0) + 1;
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
    setRuntime(account, kind, { status: 'error', note: message, notBefore: now() + wait, failures });
    log(account, 'warning', `${DAILY_TASK_LABELS[kind]}: ${message} · ลองใหม่ใน ${Math.round(wait / 60000)} นาที`);
  };
  const markDeferred = (account, kind, reason) => setRuntime(account, kind, { status: 'waiting', note: reason, notBefore: now() + DEFER_MS });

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
    for (let round = 0; round < MAX_ARENA_ROUNDS_PER_RUN; round += 1) {
      if (stopped || !exists(account)) return false;
      if (taskOf(account, kind).enabled !== true) { runtime.delete(keyOf(account.id, kind)); onChange(account); return true; }
      if (round > 0) {
        const eligibility = await isEligible(account);
        if (!eligibility.eligible) { markDeferred(account, kind, eligibility.reason); return false; }
      }
      await session.ensureUnlocked();
      const result = await session.run(kind);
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
      if (session) await session.close().catch(() => {});
    }
  };

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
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
    const pause = async (ms) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (window.__lumivaraDailyTaskToken !== opToken) throw new Error('ยกเลิกแล้ว');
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
    let opened = false;

    const openWindow = async () => {
      if (isOpen()) return;
      const button = toggleButton();
      if (!button || button.disabled) throw new Error('ไม่พบปุ่มเปิดหน้าต่าง');
      button.click();
      opened = true;
      if (!await waitFor(isOpen, 10000)) throw new Error('เปิดหน้าต่างไม่สำเร็จ');
      await pause(1500); // let the window load its live numbers
    };
    const closeWindow = async () => {
      if (!opened || !isOpen()) return;
      const close = [...document.querySelectorAll(`button[data-close="${windowId}"]`)].find(visible);
      (close || toggleButton())?.click();
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && isOpen()) await new Promise((resolve) => setTimeout(resolve, 100));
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
      let skips = 0; let skippedAt = 0;
      while (Date.now() < deadline) {
        const skip = skipButton(); const back = backButton();
        const settled = Date.now() - skippedAt > 1500;
        if (skip && skips < 3 && settled) { skip.click(); skips += 1; skippedAt = Date.now(); }
        else if (back && (!skip || settled)) {
          back.click();
          if (await waitFor(() => !backButton(), 5000)) return;
          throw new Error('กดกลับแล้วหน้าต่อสู้ไม่ปิด');
        }
        await pause(200);
      }
      throw new Error('รอผลการต่อสู้นานเกินไป');
    };
    const fightArena = async () => {
      if (skipButton() || backButton()) await finishFight(); // left over from an interrupted fight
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

    try {
      const name = label(document.getElementById('mm-player-name'));
      if (!name || name === '-') throw new Error('ยังไม่ได้เข้าตัวละคร');
      await openWindow();
      return task === 'arena' ? await fightArena() : await claimReward();
    } catch (error) {
      return { success: false, reason: error && error.message ? error.message : String(error) };
    } finally {
      try { await closeWindow(); } catch {}
    }
  }.toString()})(${JSON.stringify(kind)}, ${JSON.stringify(token)})`;
}

module.exports = { DAILY_TASK_KINDS, createDailyTasksController, dailyTaskScript, dailyRunDay };
