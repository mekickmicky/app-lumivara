// Sending pieces by the game's mail, step by step for one character that holds them. Shared by the จัดเซต page (set-mail.mjs) and the
// คลัง page (inventory-send.mjs). Nothing here draws anything.
import { matchStored } from './triage-plan.mjs';

export const MAIL_FEE = 10_000; export const STORAGE_FEE = 500; export const MAX_PIECES = 10;
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const signature = (item) => [item.slot.replace(/\d$/, ''), item.tier, item.refine, item.cards.length, item.base.toLowerCase(), Object.entries(item.stats).map(([key, value]) => `${key}=${value}`).sort().join(',')].join('|');
export const blockedText = (item) => (item.locked ? 'ล็อกอยู่ ส่งไม่ได้' : item.source === 'preset' ? 'อยู่ใน Preset ส่งไม่ได้' : item.source === 'worn' ? 'สวมอยู่ ส่งไม่ได้' : '');

// entries: { item, blocked, on, id, label, place, sent }. Grouped by the character that holds the piece.
export function groupPieces(items, target) {
  const groups = new Map(); let already = 0;
  for (const item of items) {
    if (same(item.character, target)) { already += 1; continue; }
    const blocked = blockedText(item);
    if (!groups.has(item.character)) groups.set(item.character, { character: item.character, entries: [], read: false, note: '', asking: false, uncertain: false });
    groups.get(item.character).entries.push({ item, blocked, on: !blocked, id: '', label: '', place: item.source, sent: false });
  }
  return { groups: [...groups.values()], already };
}
export const chosen = (group) => group.entries.filter((entry) => entry.on && !entry.sent && !entry.blocked);
// What to do next with a group: read the bag (free), read the storage (500), then send.
export function nextStep(group) {
  const list = chosen(group);
  if (!list.length) return group.entries.some((entry) => entry.sent) ? 'done' : 'none';
  if (!group.read) return 'bag';
  if (list.some((entry) => entry.place === 'storage' && !entry.id)) return 'storage';
  return list.every((entry) => entry.id) ? 'ready' : 'lost';
}
export const mailsOf = (group) => Math.ceil(chosen(group).length / MAX_PIECES);
// The storage is paid once and then stays open to the player for five minutes.
export const feeOf = (group) => mailsOf(group) * MAIL_FEE + (chosen(group).some((entry) => entry.place === 'storage') ? STORAGE_FEE : 0);

// Each step returns '' or what went wrong.
export function createMailer({ api, buildItems }) {
  const call = (profile, job) => api.runTriage(profile.id, job).catch((error) => { console.warn('mail: the call failed', error); return { success: false, uncertain: job.mail?.send === true, message: error.message || String(error) }; });
  // The pieces as they are now: where they lie and their id in the game.
  async function locate(group) {
    const now = buildItems((await api.listInventory()).filter((snapshot) => same(snapshot.characterName, group.character)));
    for (const entry of group.entries) {
      if (entry.sent || entry.id) continue;
      const item = now.find((other) => other.key === entry.item.key && signature(other) === signature(entry.item));
      entry.place = item?.source || 'gone';
      if (item?.source === 'bag') { if (item.gameId) Object.assign(entry, { id: item.gameId, label: item.gameName }); else entry.place = 'gone'; }
      if (item) entry.blocked = blockedText(item);
    }
    return now;
  }
  return {
    async readBag(profile, group) {
      const result = await call(profile, { mail: { op: 'bag' } });
      if (!result?.success) return result?.message || 'อ่านกระเป๋าไม่สำเร็จ';
      await locate(group); group.read = true; return '';
    },
    async readStorage(profile, group) {
      const result = await call(profile, { storage: 'read' });
      if (!result?.success) return result?.message || 'อ่านคลังไม่สำเร็จ';
      const stored = (await locate(group)).filter((item) => item.source === 'storage').map((item, index) => ({ id: `${index}`, item, signature: signature(item) }));
      const found = matchStored(stored, result.pieces, buildItems);
      for (const entry of chosen(group).filter((piece) => piece.place === 'storage' && !piece.id)) {
        const row = stored.find((other) => other.item.key === entry.item.key); const piece = row && found.get(row.id);
        if (piece) Object.assign(entry, { id: piece.id, label: piece.label }); else entry.place = 'gone';
      }
      return '';
    },
    // One mail with up to ten pieces. real = false fills it and closes it again.
    async mail(profile, group, list, target, real) {
      const part = (place) => list.filter((entry) => entry.place === place).map(({ id, label, item }) => ({ id, label, serial: item.key.split(':mcp:')[1] || '' })); // serial: the synced list's own id
      const result = await call(profile, { mail: { to: target, send: real, bag: part('bag'), storage: part('storage') } });
      for (const entry of list) {
        if (result?.withdrawn?.includes(entry.id)) entry.place = 'bag';
        if (result?.sent?.includes(entry.id)) entry.sent = true;
      }
      const notes = result?.notes?.length ? ` · ${[...new Set(result.notes)].join(' · ')}` : '';
      group.uncertain = Boolean(result?.uncertain);
      if (!result?.success && !group.uncertain) { group.read = false; for (const entry of list) if (entry.place === 'bag' && !entry.sent) entry.id = ''; }
      return { ok: Boolean(result?.success), halt: Boolean(result?.uncertain || result?.halt), message: `${result?.success ? '' : result?.message || 'ทำไม่สำเร็จ'}`, notes };
    },
  };
}
