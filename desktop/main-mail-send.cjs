// Sends the pieces of a set by the game's own mail, one mail per call (see renderer/set-mail.mjs for the page side).
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { normalizeMail, mailSendScript, mailTimeoutMs, MAIL_REASONS } = require('./mail-send.cjs');
const { core, appState, define } = require('./main-core.cjs');

const STORAGE_REASONS = {
  'storage-not-opened': 'เปิดคลังในเกมไม่ได้', 'storage-far': 'ตอนนี้ใช้คลังไม่ได้ (ไม่มี Premium อยู่ไกล หรือตัวละครตาย)', 'storage-closed': 'คลังถูกปิดระหว่างถอน', 'storage-empty': 'คลังไม่แสดงของ',
  'storage-filter-stuck': 'ล้างตัวกรองในคลังไม่ได้ จึงไม่ถอน', 'bag-space-unknown': 'อ่านน้ำหนักกระเป๋าไม่ได้ จึงไม่ถอน', 'withdraw-no-answer': 'เกมไม่ตอบตอนถอนของ', 'filter-restore-failed': 'ใส่ตัวกรองในเกมกลับให้ไม่ครบ',
};
const text = (reason) => MAIL_REASONS[reason] || STORAGE_REASONS[reason] || core.EQUIPMENT_READ_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 160);

// What the last run saw in the mail window, for finding out why a run stopped. Dev runs keep it in the project (builds/, gitignored).
const reportFile = () => (app.isPackaged ? path.join(app.getPath('userData'), 'mail-send-report.json') : path.join(__dirname, '..', 'builds', 'mail-send-report.json'));
const saveReport = (data) => fs.writeFile(reportFile(), JSON.stringify(data, null, 2)).catch((error) => console.warn(`[mail-send] saving the report failed: ${error.message || error}`));

// A piece that came out of storage and went into a mail is in neither place now, but the last sync still lists it in storage: take it off the saved list.
async function forget(characterName, serials) {
  const gone = new Set(serials.filter(Boolean)); if (!gone.size) return;
  try {
    const saved = await core.savedSnapshot(characterName); const gear = (saved?.gear || []).filter((item) => !gone.has(item.serial));
    if (saved && gear.length < saved.gear.length) await core.saveGameGear(characterName, { gear, bagReadAt: Date.now() });
  } catch (error) { console.warn(`[mail-send] taking sent pieces off the saved list failed: ${error.message || error}`); }
}

// Takes the storage pieces out first, checks the bag, then fills one mail. send: false = fill it and close it again, nothing is sent.
// A piece counts as sent only when it has left the bag.
const mailPieces = (profile, job) => core.withGamePage(profile, 'mail-send', async (epoch) => {
  const out = { success: false, sent: [], withdrawn: [], notes: [], uncertain: false };
  const fail = (message) => ({ ...out, message });
  const reset = () => epoch !== appState.resetEpoch;
  if (job.storage.length) {
    const visit = await core.visitStorage(profile, epoch, { withdraw: job.storage });
    if (reset()) return fail('แอปถูกรีเซ็ต');
    // On a time-out the script's own list is missing; the bag read below tells what came out.
    out.withdrawn = Array.isArray(visit?.withdrawn) ? visit.withdrawn : [];
    out.notes.push(...(visit?.skipped || []).map((entry) => entry.reason), ...(visit?.notes || []).map(text));
    if (visit?.full) out.notes.push('กระเป๋าใกล้เต็มหรือหนักเกิน 85% จึงหยุดถอน');
    if (!visit?.success) out.notes.push(text(visit?.reason));
  }
  const before = await core.readBagNow(profile, epoch);
  if (reset()) return fail('แอปถูกรีเซ็ต');
  if (!before) return fail('อ่านกระเป๋าไม่ครบ จึงยังไม่เปิดจดหมาย');
  const byId = new Map(before.items.map((item) => [item.id, item]));
  out.withdrawn = job.storage.map((entry) => entry.id).filter((id) => byId.has(id));
  const wanted = [...job.bag, ...job.storage].map((entry) => ({ id: entry.id, item: byId.get(entry.id) }));
  const missing = wanted.filter(({ item }) => !item).length;
  if (missing) return fail(`มี ${missing} ชิ้นไม่อยู่ในกระเป๋า จึงยังไม่ส่ง`);
  if (wanted.some(({ item }) => item.kind !== 'equipment' || item.locked)) return fail('มีชิ้นที่ล็อกหรืออยู่ใน Preset จึงยังไม่ส่ง');
  const pieces = wanted.map(({ id, item }) => ({ id, name: item.name }));
  const result = await core.runGameScript(profile, epoch, mailSendScript(randomUUID(), { to: job.to, pieces, send: job.send }), '__lumivaraMailSendToken', mailTimeoutMs(pieces.length));
  if (reset()) return fail('แอปถูกรีเซ็ต');
  out.fee = Number(result?.fee) || 0;
  out.halt = !result?.success && result?.attached === pieces.length; // the mail was filled and still not sent: another one would end the same way
  await saveReport({ at: new Date().toISOString(), from: profile.characterName, to: job.to, send: job.send, pieces, result });
  if (!job.send) return result?.success ? { ...out, success: true, tried: true } : fail(text(result?.reason));
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const after = await core.readBagNow(profile, epoch, pieces.length); // the mail may have emptied the bag
  if (reset()) return fail('แอปถูกรีเซ็ต');
  // `pressed` is missing when the script timed out: then it may have been sent.
  const pressed = result?.pressed !== false;
  if (!after) return { ...fail(pressed ? 'อ่านกระเป๋าซ้ำไม่ครบ จึงยังไม่รู้ว่าส่งแล้วหรือไม่ ให้ดูในเกมก่อนกดส่งอีกครั้ง' : text(result?.reason)), uncertain: pressed };
  out.sent = pieces.map((piece) => piece.id).filter((id) => !after.ids.has(id));
  if (pressed && out.sent.length) await forget(after.characterName, [...job.bag, ...job.storage].filter((entry) => out.sent.includes(entry.id)).map((entry) => entry.serial));
  if (out.sent.length === pieces.length && result?.success) return { ...out, success: true };
  // Gone without the game's answer: most likely sent, but only the player can see it.
  if (!pressed && out.sent.length) { out.sent = []; return fail(text(result?.reason)); }
  if (out.sent.length) return { ...fail('เกมยังไม่ยืนยันการส่งครบทุกชิ้น ให้ดูในเกมก่อนกดส่งอีกครั้ง'), uncertain: true };
  return fail(result?.success ? 'กดส่งแล้ว แต่ของยังอยู่ในกระเป๋า' : text(result?.reason));
});

function runMail(profile, raw) {
  const job = raw?.op === 'bag' ? { op: 'bag' } : normalizeMail(raw);
  if (!job) return { success: false, message: 'รายการไม่ถูกต้อง' };
  if (!job.op) {
    // Only to a character of the accounts in this app, spelled as it is saved there.
    const target = appState.profiles.find((item) => item.characterName && item.characterName.toLowerCase() === job.to.toLowerCase());
    if (!target || target.id === profile.id) return { success: false, message: 'ผู้รับไม่อยู่ในรายชื่อตัวละครของแอป' };
    job.to = target.characterName;
  }
  // Same queue as the gear reads: one account's game windows are used at a time.
  const running = appState.equipmentReadChain.then(async () => {
    appState.gearReads.add(profile.id);
    try {
      if (job.op) return await core.withGamePage(profile, 'mail-bag', async (epoch) => (await core.readBagNow(profile, epoch) ? { success: true } : { success: false, message: 'อ่านกระเป๋าไม่ครบ' }));
      return await core.mailPieces(profile, job);
    } finally { appState.gearReads.delete(profile.id); }
  }).catch((error) => ({ success: false, uncertain: job.send === true, message: String(error.message || error).slice(0, 160) })).then((result) => {
    if (!job.op) core.recordEvent(profile, result.success ? 'info' : 'warning', `ส่งของให้ ${job.to}: ${result.success ? (job.send ? `ส่งแล้ว ${result.sent.length} ชิ้น` : 'ลองใส่ครบแล้ว ยังไม่ส่ง') : result.message}`);
    return result;
  });
  appState.equipmentReadChain = running;
  return running;
}

define({ mailPieces, runMail });
