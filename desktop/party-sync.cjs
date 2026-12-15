'use strict';

// Party Sync (basic mirror): while on, the leader's clicks (by screen position) and
// game key presses are replayed on every party member's game view through CDP Input.
// Members get the same view size as the leader so a click lands on the same spot.

const MODIFIER_BITS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const MOUSE_BUTTONS = ['left', 'middle', 'right'];
const MAX_COORD = 10000;

function modifierMask(mods) {
  if (!mods || typeof mods !== 'object') return 0;
  return Object.entries(MODIFIER_BITS).reduce((mask, [name, bit]) => (mods[name] === true ? mask | bit : mask), 0);
}

function clampCoord(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(MAX_COORD, number));
}

// Validate an input event sent by the leader's preload. Returns null for anything unexpected.
function normalizeInput(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mods = { alt: raw.alt === true, ctrl: raw.ctrl === true, meta: raw.meta === true, shift: raw.shift === true };
  if (raw.kind === 'mouse') {
    if (!['down', 'up', 'move'].includes(raw.type)) return null;
    const x = clampCoord(raw.x); const y = clampCoord(raw.y);
    const width = clampCoord(raw.width); const height = clampCoord(raw.height);
    if (x === null || y === null || !width || !height) return null;
    const button = Number.isInteger(raw.button) && raw.button >= 0 && raw.button <= 2 ? raw.button : 0;
    const buttons = Number.isInteger(raw.buttons) && raw.buttons >= 0 && raw.buttons <= 7 ? raw.buttons : 0;
    return { kind: 'mouse', type: raw.type, x, y, width, height, button, buttons, mods };
  }
  if (raw.kind === 'key') {
    if (!['down', 'up'].includes(raw.type)) return null;
    const key = typeof raw.key === 'string' ? raw.key.slice(0, 24) : '';
    const code = typeof raw.code === 'string' ? raw.code.slice(0, 32) : '';
    if (!key || !code || /^(Escape|Meta|OS)/.test(code)) return null;
    // Ctrl/Meta combinations are app or browser shortcuts, never mirrored.
    if (mods.ctrl || mods.meta) return null;
    const keyCode = Number.isInteger(raw.keyCode) && raw.keyCode >= 0 && raw.keyCode < 512 ? raw.keyCode : 0;
    const location = Number.isInteger(raw.location) && raw.location >= 0 && raw.location <= 3 ? raw.location : 0;
    return { kind: 'key', type: raw.type, key, code, keyCode, location, mods };
  }
  return null;
}

// CDP commands that replay one leader event on a member whose view is memberWidth x memberHeight.
function toCdpCommands(input, memberWidth, memberHeight) {
  const modifiers = modifierMask(input.mods);
  if (input.kind === 'mouse') {
    const scaleX = memberWidth > 0 ? memberWidth / input.width : 1;
    const scaleY = memberHeight > 0 ? memberHeight / input.height : 1;
    const x = Math.round(input.x * scaleX); const y = Math.round(input.y * scaleY);
    const button = MOUSE_BUTTONS[input.button] || 'left';
    if (input.type === 'down') {
      return [
        ['Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0, modifiers }],
        ['Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: input.buttons || 1, clickCount: 1, modifiers }],
      ];
    }
    if (input.type === 'up') return [['Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: input.buttons, clickCount: 1, modifiers }]];
    return [['Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: input.buttons ? button : 'none', buttons: input.buttons, modifiers }]];
  }
  const params = {
    key: input.key, code: input.code, windowsVirtualKeyCode: input.keyCode, nativeVirtualKeyCode: input.keyCode,
    location: input.location, modifiers,
  };
  if (input.type === 'up') return [['Input.dispatchKeyEvent', { type: 'keyUp', ...params }]];
  const text = input.key.length === 1 ? input.key : input.key === 'Enter' ? '\r' : '';
  return [['Input.dispatchKeyEvent', text ? { type: 'keyDown', text, unmodifiedText: text, ...params } : { type: 'rawKeyDown', ...params }]];
}

function sameName(a, b) {
  return String(a || '').trim().toLocaleLowerCase() === String(b || '').trim().toLocaleLowerCase() && String(a || '').trim() !== '';
}

function createPartySync(deps) {
  const {
    listCandidates, readPartyNames, prepareMember, releaseMember, notifyLeader, viewSize, send, log,
    now = () => Date.now(), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), random = Math.random,
  } = deps;
  let state = null;
  let toggling = false;

  const isSynced = (accountId) => Boolean(state && (state.leaderId === accountId || state.members.has(accountId)));
  const isLeader = (accountId) => Boolean(state && state.leaderId === accountId);
  const snapshot = () => (state ? {
    active: true, leaderId: state.leaderId,
    members: [...state.members.values()].map((member) => ({ accountId: member.id, name: member.name, failures: member.failures })),
  } : { active: false, leaderId: null, members: [] });

  async function enable(leaderId) {
    const candidates = listCandidates(leaderId);
    let partyNames = [];
    if (typeof readPartyNames === 'function') {
      try { partyNames = await readPartyNames(leaderId); } catch { partyNames = []; }
    }
    // Prefer accounts shown in the leader's party panel; with no readable party, use every open account.
    const inParty = partyNames.length ? candidates.filter((candidate) => partyNames.some((name) => sameName(name, candidate.name))) : [];
    const chosen = inParty.length ? inParty : candidates;
    if (!chosen.length) return { success: false, reason: 'no-open-party-accounts' };
    if (state) return { success: false, reason: 'party-sync-already-on' };
    state = { leaderId, members: new Map(), startedAt: now() };
    for (const candidate of chosen) {
      state.members.set(candidate.id, {
        id: candidate.id, name: candidate.name, failures: 0, chain: Promise.resolve(),
        // A small fixed delay per member keeps them from acting in the exact same millisecond.
        offsetMs: 60 + Math.round(random() * 120),
      });
    }
    notifyLeader(leaderId, { leader: true, count: state.members.size, names: chosen.map((member) => member.name) });
    // Unlock Save Mode / prepare views one at a time (the game's slider rejects parallel swipes),
    // in the background so sync is on at once and can be toggled off while members are prepared.
    const current = state;
    current.preparing = (async () => {
      for (const member of [...current.members.values()]) {
        if (state !== current) break;
        try {
          const result = await prepareMember(member.id, leaderId);
          if (state === current && result && result.success === false) log(leaderId, 'warning', `Party Sync: ${member.name} · ${result.reason || 'prepare-failed'}`);
        } catch (error) { if (state === current) log(leaderId, 'warning', `Party Sync: ${member.name} · ${error.message || 'prepare-failed'}`); }
      }
    })();
    return { success: true, reason: inParty.length ? 'party-panel-members' : 'party-sync-list', members: chosen.map((member) => member.name) };
  }

  async function disable(reason = 'toggled-off') {
    if (!state) return { success: true, reason: 'already-off' };
    const previous = state;
    state = null;
    notifyLeader(previous.leaderId, { leader: false, count: 0, names: [] });
    await previous.preparing?.catch(() => {});
    for (const member of previous.members.values()) {
      try { await releaseMember(member.id); } catch { /* best effort */ }
    }
    return { success: true, reason };
  }

  async function toggle(leaderId) {
    if (toggling) return { success: false, reason: 'party-sync-busy' };
    toggling = true;
    try {
      if (state) return await disable('toggled-off');
      return await enable(leaderId);
    } finally { toggling = false; }
  }

  function handleInput(senderId, raw) {
    if (!state || state.leaderId !== senderId) return false;
    const input = normalizeInput(raw);
    if (!input) return false;
    const receivedAt = now();
    const current = state;
    for (const member of current.members.values()) {
      member.chain = member.chain.then(async () => {
        if (state !== current) return;
        const delay = receivedAt + member.offsetMs - now();
        if (delay > 0) await wait(delay);
        if (state !== current) return;
        const size = viewSize(member.id);
        if (!size) { member.failures += 1; return; }
        for (const [method, params] of toCdpCommands(input, size.width, size.height)) await send(member.id, method, params);
      }).catch((error) => {
        member.failures += 1;
        if (member.failures === 1 || member.failures % 20 === 0) log(current.leaderId, 'warning', `Party Sync: ${member.name} · ${error.message || 'input-failed'}`);
      });
    }
    return true;
  }

  // Leader or member page went away: drop it (or stop entirely when it was the leader).
  function accountGone(accountId) {
    if (!state) return;
    if (state.leaderId === accountId) { void disable('leader-gone'); return; }
    state.members.delete(accountId);
    if (state.members.size) notifyLeader(state.leaderId, { leader: true, count: state.members.size, names: [...state.members.values()].map((m) => m.name) });
  }

  return { toggle, enable, disable, handleInput, isSynced, isLeader, snapshot, accountGone };
}

module.exports = { createPartySync, normalizeInput, toCdpCommands };
