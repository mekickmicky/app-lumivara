// PK list, job switching and safe return.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { farmAreaOf, holdSafeSwitch } = require('./pk-return-hold.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

// After 3 unconfirmed class packets, wait this long and then try again while the
// same PK target is still wanted (the game can ignore a class change shortly after
// the previous one, so giving up permanently left round 2 stuck).
const PK_RETRY_BACKOFF_MS = 10_000;
// The death window can append/prepend an attack word to the killer's name
// (e.g. "Name Attack", "Name โจมตี", "Attacked by Name"). Strip it so the PK
// list stores the real player name only.
const PK_ATTACK_SUFFIX = /(?:[\s:·\-–—]+a+t+a+c+k+(?:s|ed|ing|er)?|[\s:·\-–—]*โจมตี)[\s!.:]*$/iu;
const PK_ATTACK_PREFIX = /^(?:a+t+a+c+k+(?:s|ed|ing|er)?(?:\s+by)?|ถูก\s*โจมตี(?:\s*โดย)?|โจมตีโดย)[\s:·\-–—]+/iu;
function cleanPkName(raw) {
  let name = String(raw || '').trim();
  for (let i = 0; i < 3; i += 1) {
    const next = name.replace(PK_ATTACK_SUFFIX, '').replace(PK_ATTACK_PREFIX, '').trim();
    if (next === name || !next) break;
    name = next;
  }
  return name.slice(0, 48);
}
function normalizePkLedger(rows) {
  const merged = new Map();
  for (const row of rows) {
    const name = core.cleanPkName(row.name);
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    const existing = merged.get(key);
    const byAccount = row.byAccount && typeof row.byAccount === 'object' ? row.byAccount : {};
    const firstBy = row.firstBy && typeof row.firstBy === 'object' && row.firstBy.accountId ? row.firstBy : null;
    if (!existing) { merged.set(key, { ...row, key, name, kills: Number(row.kills) || 0, watched: row.watched === true, manual: row.manual === true, firstBy, byAccount: { ...byAccount } }); continue; }
    existing.kills += Number(row.kills) || 0;
    if (firstBy && (!existing.firstBy || Date.parse(firstBy.at) < Date.parse(existing.firstBy.at))) existing.firstBy = firstBy;
    for (const [accountId, value] of Object.entries(byAccount)) {
      const target = existing.byAccount[accountId] ||= { name: value?.name || '', kills: 0, seen: 0, lastSeenAt: null, lastKillAt: null };
      target.kills += Number(value?.kills) || 0; target.seen += Number(value?.seen) || 0;
      for (const field of ['lastSeenAt', 'lastKillAt']) if (value?.[field] && (!target[field] || value[field] > target[field])) target[field] = value[field];
    }
    existing.watched = existing.watched || row.watched === true || existing.kills >= 2;
    existing.manual = existing.manual || row.manual === true;
  }
  return [...merged.values()];
}
// Which account found / met each PK name. Kills and the watch rule stay shared by
// all accounts; byAccount only records who was killed or met that player and when.
function pkCreditAccount(row, profile, how) {
  if (!row || !profile) return;
  const at = new Date().toISOString();
  const name = profile.characterName || profile.name || profile.id;
  if (!row.firstBy) row.firstBy = { accountId: profile.id, name, at, how };
  row.byAccount = row.byAccount && typeof row.byAccount === 'object' ? row.byAccount : {};
  const entry = row.byAccount[profile.id] ||= { name, kills: 0, seen: 0, lastSeenAt: null, lastKillAt: null };
  entry.name = name;
  if (how === 'kill') { entry.kills += 1; entry.lastKillAt = at; entry.lastSeenAt = at; }
  if (how === 'seen') { entry.seen += 1; entry.lastSeenAt = at; }
}
function pkPublicEntry(row) {
  const labelFor = (accountId, fallback) => { const profile = appState.profiles.find((item) => item.id === accountId); return profile?.characterName || profile?.name || fallback || accountId; };
  const byAccount = Object.entries(row.byAccount || {}).map(([accountId, value]) => ({ accountId, name: labelFor(accountId, value.name), kills: value.kills || 0, seen: value.seen || 0, lastSeenAt: value.lastSeenAt || null, lastKillAt: value.lastKillAt || null }))
    .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));
  return { key: row.key, name: row.name, kills: row.kills, watched: row.watched, manual: row.manual,
    firstBy: row.firstBy ? { ...row.firstBy, name: labelFor(row.firstBy.accountId, row.firstBy.name) } : null, byAccount };
}
const rememberPkJobs = (accountId, state) => {
  if (state?.jobMenuPresent === true && Array.isArray(state?.jobs)) appState.pkJobsByAccount.set(accountId, {
    jobs: state.jobs, generation: appState.pageGenerations.get(accountId) || 0, characterName: String(state.characterName || '')
  });
};
const cachedPkJobs = (accountId, characterName = '') => {
  const cached = appState.pkJobsByAccount.get(accountId);
  if (!cached || cached.generation !== (appState.pageGenerations.get(accountId) || 0)
    || !characterName || cached.characterName !== characterName) return [];
  return cached.jobs;
};
// PK vs farm walk-back (user plan 2026-12-16): deaths by a player while farming, per account, for the death-loop guard.
const PK_FARM_LOOP_WINDOW_MS = 10 * 60_000;
// At most one guard refresh per account per 30 min (risk #10: a wrong Outlaw read must not refresh every 5 min).
const PK_GUARD_REFRESH_COOLDOWN_MS = 30 * 60_000;
// A refresh that brings no spawn/entry guard within this time turns the method off for this account for 2 hours.
const PK_GUARD_REFRESH_VERIFY_MS = 3 * 60_000;
const PK_GUARD_REFRESH_OFF_MS = 2 * 60 * 60_000;
function recordPkFarmDeath(profile, killerName) {
  const farm = appState.autoFarmControllers.get(profile.id)?.snapshot();
  if (!farm?.enabled || appState.dashboardFarmOneShot.has(profile.id)) return;
  const now = Date.now();
  const killerKey = killerName.toLocaleLowerCase();
  const rows = (appState.pkFarmDeaths.get(profile.id) || []).filter((row) => now - row.at < PK_FARM_LOOP_WINDOW_MS);
  // Channel numbers exist in both lists (normal 3 and PK 3 are different channels), so keep the type too.
  rows.push({ killerKey, killer: killerName, at: now, channel: Number.isSafeInteger(farm.channel) ? farm.channel : null, channelType: farm.channelType || 'normal' });
  appState.pkFarmDeaths.set(profile.id, rows);
  const repeats = rows.filter((row) => row.killerKey === killerKey).length;
  core.autoDebugLog(profile, 'pk', `farm death by ${killerName} · ${repeats} time(s) in 10 min · channel ${farm.channelType || 'normal'} ${farm.channel ?? '-'}`);
  if (repeats === 2) {
    const { channel, channelType } = rows[rows.length - 1];
    if (Number.isSafeInteger(channel)) appState.pkAvoidChannels.set(profile.id, { channel, channelType, until: now + PK_FARM_LOOP_WINDOW_MS });
    core.recordEvent(profile, 'warning', channelType === 'normal'
      ? `PK: ${killerName} ฆ่าซ้ำ 2 ครั้งใน 10 นาที · กลับจุดฟาร์มแล้วจะย้ายไป channel ธรรมดาที่ว่างแทน channel ${channel ?? '?'}`
      : `PK: ${killerName} ฆ่าซ้ำ 2 ครั้งใน 10 นาที ที่ช่อง PK ${channel ?? '?'} · ไม่หลบ channel ธรรมดาเลขเดียวกัน`);
  } else if (repeats >= 3) {
    appState.pkAvoidChannels.delete(profile.id);
    appState.pkFarmDeaths.delete(profile.id);
    appState.farmResumeAfterReload.delete(profile.id);
    void appState.autoFarmControllers.get(profile.id)?.stop();
    core.recordEvent(profile, 'error', `PK: ${killerName} ฆ่าซ้ำ ${repeats} ครั้งใน 10 นาที · หยุดโหมดกลับจุดฟาร์มเพื่อกันวนตาย`);
  }
}
async function savePkLedger() {
  const save = appState.pkSaveQueue.catch(() => {}).then(async () => {
    const temp = `${appState.pkStorePath}.tmp`;
    await fs.writeFile(temp, JSON.stringify({ entries: appState.pkLedger, latches: Object.fromEntries(appState.pkLatches) }), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temp, appState.pkStorePath);
  });
  appState.pkSaveQueue = save; return save;
}
async function releasePkAccess(accountId) {
  const runtime = appState.pkRuntime.get(accountId);
  const release = appState.pkAccessReleases.get(accountId);
  appState.pkAccessReleases.delete(accountId);
  let result = { success: true, reason: 'no-pk-access-lease' };
  if (release) {
    try { result = await release(); }
    catch (error) { result = { success: false, reason: error.message || 'save-mode-restore-failed' }; }
  }
  if (runtime) runtime.saverRestoreStatus = result.success ? result.reason : `restore-failed:${result.reason || 'unknown'}`;
  if (!result.success && core.dashboardBaseWantedSave(accountId)) appState.dashboardMaintenance?.request(accountId, 'mode-sync');
  return result;
}
const pkClassIds = new Map([
  ['swordsman', 'swordman'], ['swordman', 'swordman'], ['mage', 'mage'], ['archer', 'archer'],
  ['merchant', 'merchant'], ['thief', 'thief'], ['mamushi', 'mamushi'], ['nekobaku', 'nekobaku'],
  ['kensei', 'kensei'], ['ironfist', 'ironfist'], ['iron fist', 'ironfist'], ['king', 'king'], ['the king', 'king'], ['sinister', 'sinister'],
  ['harvestknight', 'harvestknight'], ['harvest knight', 'harvestknight'], ['priest', 'acolyte'], ['cleric', 'acolyte'], ['acolyte', 'acolyte'],
]);
const pkClassKey = (value) => String(value || '').replace(/\bF[6-9]\b/gi, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
const pkClassId = (value) => pkClassIds.get(core.pkClassKey(value)) || null;
const pkClassReadback = (state, classId) => {
  // In Save Mode the HUD class text is stale; only the Save Mode card (saverClassId) can be trusted there.
  if (state?.classReliable === false) return { classId, actualId: null, confirmed: false, unreliable: true };
  const actualId = state?.saverClassId || core.pkClassId(state?.className) || state?.classId || null;
  return { classId, actualId, confirmed: Boolean(classId) && actualId === classId, unreliable: false };
};
const PK_UNVERIFIED_RESEND_MS = 15_000;
const pkClassLabel = (state) => state?.classReliable === false ? `ไม่ทราบ (Save Mode · HUD แสดง ${state?.className || '?'} · การ์ด Save Mode: ${state?.saverText || '-'})`
  : state?.saverClassId ? `${state.saverClassId} (จากหน้า Save Mode)` : state?.className || '?';
async function requestPkClassPacket(accountId, classId, options = {}) {
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
  return core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkSelectClass', classId, ...options }, 5000);
}
// Switching class in the middle of the game's own walk back to the farm spot: keep that walk going. With farm mode on
// the app starts a lost walk again by itself, so the page only restarts it when farm mode is off.
const pkStateRequest = (profile) => ({ requestId: randomUUID(), action: 'pkState', farmArea: farmAreaOf(profile, appState.sharedFarmPresets || []) });
// true = still on the way back to where it farmed: keep the class for now. The memory outlives pkRuntime, which is
// thrown away when the PK settings are saved or synced.
function pkHoldSafeSwitch(profile, runtime, pkStateValue) {
  const generation = appState.pageGenerations.get(profile.id) || 0;
  let memory = appState.pkReturnMemory.get(profile.id);
  if (!memory || memory.generation !== generation) { memory = { generation, trip: null, doneDeath: null, hold: false, reason: '' }; appState.pkReturnMemory.set(profile.id, memory); }
  const result = holdSafeSwitch(memory, pkStateValue, Date.now());
  runtime.returnHold = result.hold;
  if (result.reason !== memory.reason) {
    core.autoDebugLog(profile, 'pk-hold', `${new Date().toISOString()} hold=${result.hold} ${result.reason} @${result.place ? `${result.place.map} ${result.place.x},${result.place.y}` : '-'}`);
    if (result.hold && !memory.hold) core.recordEvent(profile, 'info', 'PK: รอเดินกลับถึงจุดฟาร์มก่อน แล้วค่อยคืนอาชีพเดิม');
    else if (result.reason === 'took-too-long' || result.reason === 'standing-still') core.recordEvent(profile, 'warning', `PK: เดินไม่ถึงจุดฟาร์ม (${result.reason === 'standing-still' ? 'ยืนนิ่งเกิน 90 วินาที' : 'เกิน 10 นาที'}) · คืนอาชีพเดิมตรงนี้`);
  }
  memory.hold = result.hold; memory.reason = result.reason;
  return result.hold;
}
function pkReturnOptions(profile) {
  return { keepReturn: true, restartReturn: appState.autoFarmControllers.get(profile.id)?.snapshot()?.enabled !== true };
}
function logPkReturnKept(profile, sent) {
  core.autoDebugLog(profile, 'pk-switch', `${new Date().toISOString()} class=${sent?.classId || '-'} sent=${sent?.success === true} gameReturn=${sent?.returnKept === true} appWalk=${sent?.walkKept === true}`);
  if (sent?.returnKept === true) core.recordEvent(profile, 'info', 'PK: สลับอาชีพระหว่างเดินกลับจุดฟาร์ม · พาเดินต่อจนถึงจุดฟาร์ม');
}
async function beginPkSafeReturn(profile, runtime, screenSaverBefore) {
  if (runtime.safeReturnTxn) return { success: true, transaction: runtime.safeReturnTxn };
  const accountId = profile.id;
  const token = `pk-safe-return:${accountId}:${randomUUID()}`;
  const txn = { token, safeKey: profile.automation?.pkWatch?.safeClassId || '', safeEpoch: runtime.safeEpoch,
    phase: 'switching-safe-class', startedAt: Date.now(), screenSaverBefore,
    cancelled: false, cleaned: false };
  runtime.safeReturnTxn = txn;
  runtime.safeReturnPhase = txn.phase;
  const cleanup = async () => {
    if (txn.cleaned) return { success: true, reason: 'safe-return-already-cleaned' };
    txn.cancelled = true;
    if (txn.watchdog) clearTimeout(txn.watchdog);
    if (txn.waitTimer) clearTimeout(txn.waitTimer);
    txn.waitResolve?.(); txn.waitResolve = null;
    txn.cleaned = true;
    runtime.safeReturnPhase = txn.completed ? 'complete' : runtime.safeReturnPhase || 'cancelled';
    runtime.saverRestoreStatus = txn.completed ? 'save-mode-left-unchanged' : 'save-mode-not-modified';
    if (runtime.safeReturnTxn === txn) runtime.safeReturnTxn = null;
    if (appState.pkAccessReleases.get(accountId) === cleanup) appState.pkAccessReleases.delete(accountId);
    return { success: true, reason: txn.completed ? 'save-mode-left-unchanged' : 'save-mode-not-modified' };
  };
  appState.pkAccessReleases.set(accountId, cleanup);
  txn.readyAt = Date.now(); txn.lastCommandAt = 0;
  return { success: true, transaction: txn };
}
async function runPkSafeReturnLoop(profile, runtime, txn, generation) {
  const accountId = profile.id;
  const delay = (ms = 2000) => new Promise((resolve) => {
    if (txn.cancelled) return resolve();
    txn.waitResolve = resolve;
    txn.waitTimer = setTimeout(() => { txn.waitTimer = null; txn.waitResolve = null; resolve(); }, ms);
  });
  const watchedPresent = (state) => core.pkLeaderTargeted(profile, state) || (state?.foes || []).some((foe) =>
    appState.pkLedger.some((row) => row.watched && row.key === String(foe.name || '').toLocaleLowerCase()));
  const safeState = (state) => {
    return core.pkClassReadback(state, txn.safeKey);
  };
  const readState = async () => {
    const view = appState.gameViews.get(accountId);
    if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
    return core.evaluateBridgeRequest(view.webContents.debugger, pkStateRequest(profile), 5000);
  };
  const cancelForThreat = async (state) => {
    if (!watchedPresent(state)) return false;
    runtime.responseActive = true; runtime.safeTargetLatched = false; runtime.absentSince = null;
    runtime.target = profile.automation?.pkWatch?.threatClassId || null;
    runtime.safeReturnPhase = 'threat-returned'; txn.cancelled = true;
    await core.releasePkAccess(accountId);
    return true;
  };
  while (!txn.cancelled && runtime.safeReturnTxn === txn) {
    const liveView = appState.gameViews.get(accountId);
    if (!liveView || liveView.webContents.isDestroyed()) {
      runtime.blockedReason = 'game-view-destroyed'; runtime.error = runtime.blockedReason;
      runtime.safeReturnPhase = 'cancelled-by-view-destroyed';
      await core.releasePkAccess(accountId); return;
    }
    if (appState.pkRuntime.get(accountId) !== runtime || profile.automation?.pkWatch?.enabled !== true
      || (appState.pageGenerations.get(accountId) || 0) !== generation || appState.worldBossTransactions.has(accountId) || appState.worldBossPreparations.has(accountId)) {
      runtime.blockedReason = 'safe-return-cancelled-by-lifecycle'; runtime.error = runtime.blockedReason;
      await core.releasePkAccess(accountId); return;
    }
    let read;
    try { read = await readState(); }
    catch (error) {
      runtime.safeReturnPhase = 'reading-game-state'; runtime.blockedReason = error.message || 'safe-state-read-failed'; runtime.error = runtime.blockedReason;
      await delay(); continue;
    }
    if (txn.cancelled || runtime.safeReturnTxn !== txn) return;
    if (!read.success) {
      runtime.safeReturnPhase = 'reading-game-state'; runtime.blockedReason = read.reason || 'safe-state-read-failed'; runtime.error = runtime.blockedReason;
      await delay(); continue;
    }
    if (await cancelForThreat(read.state)) return;
    const selected = safeState(read.state);
    if (selected.unreliable && txn.unverifiedSent) {
      core.recordEvent(profile, 'info', `PK: ส่งคำสั่งคืนอาชีพ ${txn.safeKey} แล้ว · อยู่ใน Save Mode จึงอ่านอาชีพยืนยันไม่ได้ ถือว่าเสร็จ`);
      runtime.currentClassConfirmation = { target: txn.safeKey, actualClass: '', screenSaver: read.state.screenSaver, verifiedAt: new Date().toISOString(), source: 'sent-unverified-save-mode' };
    }
    if (selected.confirmed || (selected.unreliable && txn.unverifiedSent)) {
      runtime.currentClassConfirmation = { target: txn.safeKey, actualClass: read.state.className || '',
        screenSaver: read.state.screenSaver, verifiedAt: new Date().toISOString(), source: 'live-class-id-or-label' };
      if (runtime.lastAttempt?.target === txn.safeKey) {
        runtime.lastAttempt.actualClass = read.state.className || '';
        runtime.lastAttempt.readbackSampleAt = new Date().toISOString();
        runtime.lastAttempt.screenSaverAfter = read.state.screenSaver;
        runtime.lastAttempt.readbackCurrent = true;
        runtime.lastAttempt.verifiedAt = runtime.currentClassConfirmation.verifiedAt;
        runtime.lastAttempt.status = 'verified';
      }
      runtime.safeReturnPhase = 'complete'; runtime.blockedReason = ''; runtime.error = ''; runtime.retryStatus = '';
      core.recordEvent(profile, 'info', `PK: คืนอาชีพปลอดภัย ${txn.safeKey} สำเร็จ`);
      runtime.active = false; runtime.responseActive = false;
      txn.completed = true;
      runtime.safeReturnCompletedEpoch = runtime.safeEpoch;
      runtime.safeReturnCompletedAt = runtime.currentClassConfirmation.verifiedAt;
      runtime.safeReturnCompletedTarget = txn.safeKey;
      await core.releasePkAccess(accountId);
      return;
    }
    if (read.state.lifeState === 'dead') {
      runtime.safeReturnPhase = 'waiting-for-living-character'; runtime.blockedReason = 'character-dead'; runtime.error = runtime.blockedReason;
      await delay(); continue;
    }
    if (pkHoldSafeSwitch(profile, runtime, read.state)) {
      runtime.safeReturnPhase = 'waiting-for-farm-area'; runtime.blockedReason = 'pk-switch-deferred-until-farm-area'; runtime.error = '';
      await delay(); continue;
    }
    runtime.safeReturnPhase = 'switching-safe-class'; runtime.blockedReason = ''; runtime.error = '';
    txn.attemptCount = (txn.attemptCount || 0) + 1;
    if (txn.attemptCount > 3) {
      // Do not give up on the safe class for the whole epoch: the game can ignore
      // a class change shortly after the previous one. Back off, then try again
      // until the safe class is confirmed or a watched player returns.
      runtime.safeReturnPhase = 'safe-class-retry-backoff';
      core.recordEvent(profile, 'warning', `PK: คืนอาชีพ ${txn.safeKey} ยังไม่สำเร็จหลังลอง 3 ครั้ง (${runtime.lastAttempt?.sentReason || 'เกมยังไม่เปลี่ยนอาชีพ'}) · รอ 10 วินาทีแล้วลองใหม่`);
      runtime.retryStatus = 'pk-retries-exhausted';
      runtime.blockedReason = runtime.lastAttempt?.sent ? 'class-readback-retries-exhausted' : (runtime.lastAttempt?.sentReason || 'class-packet-unavailable'); runtime.error = runtime.blockedReason;
      txn.attemptCount = 0;
      await delay(PK_RETRY_BACKOFF_MS);
      continue;
    }
    runtime.lastAttempt = { target: txn.safeKey, observedNames: (read.state.foes || []).map((foe) => foe.name),
      sampleAt: new Date().toISOString(), screenSaverBefore: read.state.screenSaver,
      actualClassBefore: read.state.className || '', sent: false, sentReason: '', actualClass: '', verifiedAt: null,
      screenSaverAfter: null, status: 'safe-epoch-command' };
    let sent;
    try {
      sent = await core.requestPkClassPacket(accountId, txn.safeKey, pkReturnOptions(profile));
      logPkReturnKept(profile, sent);
    } catch (error) {
      runtime.blockedReason = error.message || 'safe-class-command-failed'; runtime.error = runtime.blockedReason;
      await delay(); continue;
    }
    runtime.lastAttempt.method = 'packet'; runtime.lastAttempt.classId = sent.classId || null;
    core.recordEvent(profile, 'info', `PK: ส่งคำสั่งคืนอาชีพ ${txn.safeKey} (ครั้งที่ ${txn.attemptCount}) · ${sent.success ? 'ส่งแล้ว' : sent.reason || 'ส่งไม่ได้'} · อาชีพตอนนี้ ${core.pkClassLabel(read.state)}`+` · Save Mode ${read.state.screenSaver === true ? 'เปิด' : read.state.screenSaver === false ? 'ปิด' : '?'} · socket ${read.state.socketState || '?'}${read.state.packetSender ? ' (sender)' : ''}`);
    if (sent.success && selected.unreliable) txn.unverifiedSent = true;
    if (sent.success) {
      txn.lastCommandAt = Date.now(); runtime.lastAttempt.sent = true;
      runtime.lastAttempt.status = 'packet-sent-awaiting-readback';
      runtime.awaitingKey = txn.safeKey; runtime.awaitingAt = txn.lastCommandAt;
      runtime.safeReturnPhase = 'verifying-safe-class';
    } else {
      runtime.lastAttempt.sentReason = sent.reason || 'class-switch-failed';
      runtime.blockedReason = runtime.lastAttempt.sentReason; runtime.error = runtime.blockedReason;
    }
    await delay();
  }
}
// When a PK-listed player is nearby, use the buff items ticked on the PK page
// (Divine Scroll / Berserk potion). The bridge only sends the use packet when
// the buff chip is missing from #status-bar; wait 30s before re-using an item.
const PK_BUFF_ITEMS = { useDivineScroll: 'divine_scroll', useBerserk: 'berserk_potion' };
async function usePkBuffItems(profile, data, state) {
  const wanted = Object.entries(PK_BUFF_ITEMS).filter(([key]) => state[key] === true).map(([, item]) => item);
  if (!wanted.length || data.lifeState === 'dead' || appState.pkBuffItemsInFlight.has(profile.id)) return;
  const foes = data.nearbyFoes || [];
  const watched = foes.filter((foe) => appState.pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase()));
  if (!watched.length) return;
  const view = appState.gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !core.isAllowedGameUrl(view.webContents.getURL())
    || !appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return;
  const lastUsed = appState.pkBuffItemsLastUsed.get(profile.id) || {};
  const now = Date.now();
  // Checking the status bar is cheap but the fast PK scan runs every 500ms.
  if (now - (appState.pkBuffItemsLastCheck.get(profile.id) || 0) < 2000) return;
  appState.pkBuffItemsLastCheck.set(profile.id, now);
  const items = wanted.filter((item) => now - (lastUsed[item] || 0) >= 30_000);
  if (!items.length) return;
  appState.pkBuffItemsInFlight.add(profile.id);
  try {
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmAutoBuffItems', items }, 5000);
    const used = Array.isArray(result?.used) ? result.used : [];
    if (used.length) {
      const next = { ...(appState.pkBuffItemsLastUsed.get(profile.id) || {}) };
      for (const item of used) next[item] = Date.now();
      appState.pkBuffItemsLastUsed.set(profile.id, next);
      const labels = used.map((item) => item === 'divine_scroll' ? 'Divine Scroll' : 'Berserk');
      core.recordEvent(profile, 'info', `PK: พบ ${watched.map((foe) => foe.name).slice(0, 3).join(', ')} ใกล้ตัว · ใช้ ${labels.join(', ')}`);
    }
  } catch { /* Next dashboard poll retries. */ }
  finally { appState.pkBuffItemsInFlight.delete(profile.id); }
}
// The dashboard poll runs every 3s, which made the PK job switch feel slow.
// This light scan reads only the nearby-player names every 500ms and, as soon
// as a PK-listed name appears, runs the PK logic with the fresh list instead of
// waiting for the next full poll. Absence (safe return) still uses the 3s poll.
const PK_FAST_SCAN_MS = 500;
const PK_FAST_SCAN_SCRIPT = `(() => {
  const panel = document.getElementById('foe-panel');
  const list = panel?.querySelector('.foe-list') || null;
  const foes = [...document.querySelectorAll('#foe-panel .foe-list .foe-row')].slice(0, 100).map((row) => ({
    id: row.getAttribute('data-id') || '', name: row.querySelector('.foe-who b')?.textContent?.trim() || '',
    // Empty HP bar (<span class="foe-hp"><i style="width:0%">) = not in range.
    hp: (() => { const m = String(row.querySelector('.foe-hp > i')?.style?.width || '').match(/(-?\\d+(?:\\.\\d+)?)\\s*%/); return m ? Number(m[1]) : null; })() }))
    .filter((row) => row.id && row.name && !(row.hp !== null && row.hp <= 0));
  return { available: Boolean(panel && list), foes };
})()`;
function pkFastScan() {
  for (const profile of appState.profiles) {
    const state = profile.automation?.pkWatch || {};
    const wantsItems = state.useDivineScroll === true || state.useBerserk === true;
    if ((!state.enabled && !wantsItems) || appState.pkFastScanInFlight.has(profile.id) || !appState.pkLedger.some((row) => row.watched)) continue;
    if (appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id) || appState.dashboardPolls.has(profile.id) || core.labLoopBusy(profile.id)) continue;
    const last = appState.dashboardData.get(profile.id);
    if (!last || last.lifeState === 'dead') continue;
    const view = appState.gameViews.get(profile.id);
    if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !core.isAllowedGameUrl(view.webContents.getURL())) continue;
    appState.pkFastScanInFlight.add(profile.id);
    const generation = appState.pageGenerations.get(profile.id) || 0;
    void (async () => {
      try {
        const scan = await view.webContents.executeJavaScript(PK_FAST_SCAN_SCRIPT, true);
        if (!scan?.available || !Array.isArray(scan.foes) || (appState.pageGenerations.get(profile.id) || 0) !== generation) return;
        const foes = scan.foes.slice(0, 100).map((foe) => ({ id: String(foe.id || '').slice(0, 100), name: String(foe.name || '').trim().slice(0, 80) })).filter((foe) => foe.id && foe.name);
        if (!foes.some((foe) => appState.pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase()))) return;
        const runtime = appState.pkRuntime.get(profile.id);
        const switchNeeded = state.enabled === true && (!runtime || runtime.target !== state.threatClassId || !runtime.confirmedKey || runtime.confirmedKey !== state.threatClassId);
        if (!switchNeeded && !wantsItems) return;
        const current = appState.dashboardData.get(profile.id) || last;
        const previousFoes = new Map((current.nearbyFoes || []).map((foe) => [foe.id, foe]));
        const fresh = { ...current, nearbyFoes: foes.map((foe) => ({ ...(previousFoes.get(foe.id) || {}), ...foe })),
          foesAvailable: true, sampledAt: new Date().toISOString() };
        if (switchNeeded) await core.processPkWatch(profile, fresh);
        else await core.usePkBuffItems(profile, fresh, state);
      } catch { /* Next scan or dashboard poll retries. */ }
      finally { appState.pkFastScanInFlight.delete(profile.id); }
    })();
  }
}
// "ตรวจดู leader" (user 2026-12-19): a selected MONSTER whose name contains "leader" counts like a watched player,
// so the PK switch moves to the threat class and back to the safe class 30 s after it is gone.
function pkLeaderTargeted(profile, pkStateValue) {
  const target = pkStateValue?.targetFrame;
  return profile?.automation?.pkWatch?.watchLeader === true && target?.monster === true && /leader/i.test(String(target.name || ''));
}
async function processPkWatch(profile, data) {
  // Lab Loop changes classes itself, and the lab's Leader clones must not count as a watched leader.
  if (appState.worldBossTransactions.has(profile.id) || appState.worldBossPreparations.has(profile.id) || core.labLoopBusy(profile.id)) return;
  const character = data.characterName || '';
  const latchKey = character ? `${profile.id}:${character}` : '';
  if (character && data.lifeState === 'alive' && appState.pkLatches.has(latchKey)) { appState.pkLatches.delete(latchKey); await core.savePkLedger(); }
  const state = profile.automation?.pkWatch || {};
  // Accept the killer when the death text says "<name> โจมตี", when the game marks the
  // death as PK, or when the name was seen in the nearby-player list shortly before.
  const rawKiller = String(data.deathKiller || '').trim();
  const strippedKiller = core.cleanPkName(rawKiller);
  const killerIsPlayer = Boolean(strippedKiller) && (strippedKiller !== rawKiller.slice(0, 48) || data.deathPk === true
    || appState.recentFoesByAccount.get(profile.id)?.has(strippedKiller) === true);
  const killer = killerIsPlayer ? strippedKiller : '';
  if (character && data.lifeState === 'dead') {
    const oldLatch = appState.pkLatches.get(latchKey);
    const latch = oldLatch || { dead: true, counted: false };
    const wasCounted = latch.counted === true;
    if (killer && !latch.counted) {
      const key = killer.toLocaleLowerCase();
      let row = appState.pkLedger.find((item) => item.key === key);
      if (!row) { row = { key, name: killer, kills: 0, watched: false, manual: false }; appState.pkLedger.push(row); }
      core.recordPkFarmDeath(profile, killer);
      row.kills += 1; core.pkCreditAccount(row, profile, 'kill'); const newlyWatched = row.kills >= 2 && !row.watched; if (row.kills >= 2) row.watched = true;
      latch.counted = true;
      void appState.statsRecorder?.pkKilled(profile.id, core.statsName(profile), row.name);
      core.recordEvent(profile, 'warning', `PK: ${row.name} ฆ่าตัวละคร ${character} · รวม ${row.kills} ครั้ง${newlyWatched ? ' · เพิ่มเข้ารายชื่อเฝ้าดูแล้ว' : row.watched ? ' · อยู่ในรายชื่อเฝ้าดู' : ' · อีก 1 ครั้งจะเริ่มเฝ้าดู'}`);
    } else if (!killer && !latch.unreadLogged && (rawKiller || data.deathCause)) {
      latch.unreadLogged = true;
      core.recordEvent(profile, 'info', `PK: ตายแต่ไม่นับเป็น PK · ข้อความในหน้าต่างตาย: "${(data.deathCause || rawKiller).slice(0, 80)}"`);
    }
    appState.pkLatches.set(latchKey, latch); if (!oldLatch || killer && !wasCounted && latch.counted) await core.savePkLedger();
  }
  await core.usePkBuffItems(profile, data, state);
  const view = appState.gameViews.get(profile.id);
  if (!state.enabled) { await core.releasePkAccess(profile.id); appState.pkRuntime.delete(profile.id); return; }
  if (!state.threatClassId || !state.safeClassId || state.threatClassId === state.safeClassId) {
    const runtime = appState.pkRuntime.get(profile.id) || { active: false };
    runtime.error = 'ต้องเลือกอาชีพสำหรับสถานะเตือนและปลอดภัย'; appState.pkRuntime.set(profile.id, runtime); return;
  }
  const runtime = appState.pkRuntime.get(profile.id) || { active: false, absentSince: null, target: null, lastSeenAt: null, pending: false, awaitingKey: null, awaitingAt: 0, confirmedKey: '' };
  const buffBusy = ['enabled', 'stopping'].some((key) => appState.buffControllers.get(profile.id)?.snapshot()?.[key]);
  const viewReady = view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && core.isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached();
  if (!viewReady || buffBusy) {
    runtime.blockedReason = buffBusy ? 'buff-automation-active' : 'game-view-unavailable';
    runtime.error = runtime.blockedReason; appState.pkRuntime.set(profile.id, runtime); return;
  }
  const foes = data.nearbyFoes || [];
  const foeWatched = foes.some((foe) => appState.pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase()));
  // The target frame is not in the dashboard sample, so read it from the page when leader watching is on.
  let leaderPresent = false;
  if (state.watchLeader === true && !foeWatched) {
    const leaderRead = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000).catch((error) => ({ success: false, reason: error.message }));
    if (!leaderRead?.success) core.autoDebugLog(profile, 'pk-leader', `target read failed: ${leaderRead?.reason || 'unknown'}`);
    leaderPresent = core.pkLeaderTargeted(profile, leaderRead?.state);
    if (leaderPresent !== (runtime.leaderLogged === true)) {
      runtime.leaderLogged = leaderPresent;
      core.recordEvent(profile, 'info', leaderPresent ? `PK: เลือกเป้าเป็น leader (${leaderRead.state.targetFrame.name}) · สลับเป็นอาชีพเตือน` : 'PK: เป้าไม่ใช่ leader แล้ว');
    }
  }
  const watchedPresent = foeWatched || leaderPresent;
  const now = Date.now();
  const sampleTime = Date.parse(data.sampledAt) || now;
  const previousTarget = runtime.target;
  if (watchedPresent) {
    runtime.responseActive = true;
    runtime.safeTargetLatched = false;
    runtime.absentSince = null;
    runtime.safeReturnFailedEpoch = null;
    runtime.target = state.threatClassId || null;
  } else if (data.foesAvailable === true) {
    if (runtime.absentSince === null) runtime.absentSince = now;
    if (now - runtime.absentSince >= 30_000) {
      if (!runtime.safeTargetLatched) runtime.safeEpoch = (runtime.safeEpoch || 0) + 1;
      runtime.safeTargetLatched = true;
      runtime.target = state.safeClassId || null;
    }
    else runtime.target = null;
  } else if (runtime.safeTargetLatched && runtime.target === state.safeClassId) {
    // Once reliable absence has lasted 30 seconds, keep verifying/retrying the
    // safe class through brief unreadable samples. Only a watched name or page
    // lifecycle reset should cancel this confirmed safe target.
    runtime.target = state.safeClassId || null;
  } else {
    // Foe list unreadable for this sample (panel hidden, death screen, page
    // hiccup). Keep the 30s absence timer running instead of restarting it,
    // otherwise brief unreadable samples could postpone the safe return forever.
    // The safe class is only latched by a reliable absent sample (branch above).
    runtime.target = null;
  }
  if (previousTarget !== runtime.target) {
    const names = foes.map((foe) => foe.name).slice(0, 8).join(', ') || '-';
    core.recordEvent(profile, 'info', `PK: เป้าหมาย ${previousTarget || '-'} → ${runtime.target || '-'} · พบ PK ${watchedPresent ? 'ใช่' : 'ไม่'} · อ่านแผงได้ ${data.foesAvailable === true ? 'ใช่' : 'ไม่'} · ใกล้เคียง: ${names}`);
  }
  if (watchedPresent !== Boolean(runtime.lastLoggedWatched) && (watchedPresent || data.foesAvailable === true)) {
    const wasPresent = runtime.lastLoggedWatched === true; runtime.lastLoggedWatched = watchedPresent;
    if (!watchedPresent && wasPresent) core.recordEvent(profile, 'info', 'PK: ไม่พบคนในรายชื่อแล้ว · เริ่มนับ 30 วินาที');
    if (!watchedPresent && wasPresent) void appState.statsRecorder?.pkEnded(profile.id);
    if (watchedPresent) {
      const seen = foes.filter((foe) => appState.pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase())).map((foe) => foe.name).join(', ');
      void appState.statsRecorder?.pkSeen(profile.id, core.statsName(profile), seen.split(', ').filter(Boolean));
      for (const foe of foes) { const ledgerRow = appState.pkLedger.find((row) => row.watched && row.key === foe.name.toLocaleLowerCase()); if (ledgerRow) core.pkCreditAccount(ledgerRow, profile, 'seen'); }
      void core.savePkLedger().catch(() => {});
      const domAge = Number.isFinite(Date.parse(data.foeDomChangedAt)) ? `${Math.round((Date.now() - Date.parse(data.foeDomChangedAt)) / 1000)}s` : '?';
      core.recordEvent(profile, 'warning', `PK: พบคนในรายชื่อ ${seen} · Save Mode ${data.screenSaver === true ? 'เปิด' : data.screenSaver === false ? 'ปิด' : '?'} · อาชีพ (HUD) ${data.className || '?'} · แผงศัตรูเปลี่ยนล่าสุด ${domAge} ก่อน`);
    }
  }
  if (previousTarget !== runtime.target) {
    // Every new PK episode (threat <-> null/safe) gets a fresh retry budget.
    // Without this, retryTarget stayed equal to the threat class from round 1,
    // so leftover/exhausted retries blocked the class switch on round 2.
    runtime.retryTarget = runtime.target; runtime.retryCount = 0; runtime.retryExhaustedAt = 0;
    runtime.unverifiedSentTarget = null; runtime.unverifiedSentAt = 0;
  }
  if (previousTarget && previousTarget !== runtime.target) {
    runtime.retryStatus = '';
    if (runtime.lastAttempt?.target === previousTarget && !runtime.lastAttempt.verifiedAt) {
      runtime.lastAttempt.status = 'superseded'; runtime.lastAttempt.supersededBy = runtime.target || '';
    }
    runtime.awaitingKey = null; runtime.awaitingAt = 0;
  }
  if (data.foesAvailable === true) {
    const exhaustedForCurrentTarget = runtime.retryStatus === 'pk-retries-exhausted'
      && ((runtime.retryTarget === runtime.target && runtime.retryCount >= 3)
        || (runtime.safeReturnFailedEpoch === runtime.safeEpoch && runtime.target === state.safeClassId));
    if (!exhaustedForCurrentTarget) { runtime.blockedReason = ''; runtime.error = ''; }
  }
  runtime.lastSeenAt = sampleTime;
  appState.pkRuntime.set(profile.id, runtime);
  if (!runtime.target && runtime.safeReturnTxn) {
    runtime.safeReturnPhase = 'cancelled-target-unavailable';
    await core.releasePkAccess(profile.id);
    return;
  }
  if (runtime.safeReturnTxn) {
    if (watchedPresent) {
      runtime.safeTargetLatched = false; runtime.absentSince = null; runtime.target = state.threatClassId || null;
      runtime.safeReturnPhase = 'threat-returned'; await core.releasePkAccess(profile.id);
    }
    return;
  }
  if (runtime.pending || !runtime.target) return;
  runtime.pending = true;
  try {
    const generation = appState.pageGenerations.get(profile.id) || 0;
    let read = await core.evaluateBridgeRequest(view.webContents.debugger, pkStateRequest(profile), 5000);
    if (!read.success) { runtime.blockedReason = read.reason || 'pk-state-read-failed'; runtime.error = runtime.blockedReason; return; }
    if (appState.pkRuntime.get(profile.id) !== runtime || generation !== (appState.pageGenerations.get(profile.id) || 0)) return;
    const getClassTarget = (state) => core.pkClassReadback(state, runtime.target);
    const bridgeHasWatchedFoe = (state) => core.pkLeaderTargeted(profile, state) || (state.foes || []).some((foe) =>
      appState.pkLedger.some((row) => row.watched && row.key === String(foe.name || '').toLocaleLowerCase()));
    let classTarget = getClassTarget(read.state);
    {
      // Did the last guard refresh actually give a guard? If not, stop using it for a while.
      const refreshedAt = appState.pkGuardRefreshCheck.get(profile.id);
      if (refreshedAt && read.state.selfStatusesFresh === true && read.state.pkGuardActive === true) appState.pkGuardRefreshCheck.delete(profile.id);
      else if (refreshedAt && Date.now() - refreshedAt >= PK_GUARD_REFRESH_VERIFY_MS) {
        appState.pkGuardRefreshCheck.delete(profile.id);
        appState.pkGuardRefreshOffUntil.set(profile.id, Date.now() + PK_GUARD_REFRESH_OFF_MS);
        core.recordEvent(profile, 'warning', 'PK: รีเฟรชเกมแล้วไม่ได้สถานะอมตะ · หยุดใช้วิธีรีเฟรช 2 ชั่วโมง');
        core.autoDebugLog(profile, 'pk', `refresh gave no guard (statuses: ${(read.state.selfStatusIds || []).join(',') || '-'}) · refresh off for 2h`);
      }
    }
    if (read.state.jobMenuPresent && !(read.state.jobs || []).some((job) => job.classId === runtime.target)) {
      runtime.blockedReason = 'class-id-unavailable'; runtime.error = runtime.blockedReason; return;
    }
    // Farm walk-back vs class switch (user plan 2026-12-16). A class switch drops the PK guard (spawnguard/
    // entryguard) and cancels the walk, so: no switch while walking back under the guard; once at the spot,
    // a needed switch goes ahead while guarded, and without a guard (and not Outlaw) the game is refreshed
    // once to get the guard back first.
    if (!classTarget.confirmed) {
      const farm = appState.autoFarmControllers.get(profile.id)?.snapshot();
      const farmOn = farm?.enabled === true;
      // The app's walk holds Auto off between maps (suppressed) and only holds it from coming back on the farm map (held);
      // the game's own walk back does neither and also runs with farm mode off.
      const appWalking = farmOn && farm.phase !== 'AT_FARM' && (appState.farmTravelAutoSuppressed.has(profile.id)
        || appState.autoControlControllers.get(profile.id)?.snapshot()?.held === true);
      const walkingBack = appWalking || read.state.gameReturning === true;
      const guarded = read.state.pkGuardActive === true;
      if (walkingBack && guarded) {
        if (runtime.blockedReason !== 'pk-switch-deferred-walking-with-guard') {
          core.recordEvent(profile, 'info', `PK: กำลังเดินกลับจุดฟาร์มและยังอมตะ (${read.state.pkGuardId || 'guard'}) · ยังไม่สลับอาชีพ`);
          core.autoDebugLog(profile, 'pk', `switch deferred: walking back with ${read.state.pkGuardId}`);
        }
        runtime.blockedReason = 'pk-switch-deferred-walking-with-guard'; runtime.error = '';
        return;
      }
      const threatSwitch = runtime.target === state.threatClassId && bridgeHasWatchedFoe(read.state);
      if (farmOn && !walkingBack && threatSwitch && !guarded && read.state.selfStatusesFresh === true && read.state.outlawActive !== true
        && Date.now() - (appState.pkGuardRefreshAt.get(profile.id) || 0) >= PK_GUARD_REFRESH_COOLDOWN_MS
        && Date.now() >= (appState.pkGuardRefreshOffUntil.get(profile.id) || 0)) {
        appState.pkGuardRefreshAt.set(profile.id, Date.now());
        appState.pkGuardRefreshCheck.set(profile.id, Date.now());
        core.recordEvent(profile, 'warning', 'PK: เจอคนในรายชื่อที่จุดฟาร์มแต่ไม่อมตะแล้ว · รีเฟรชเกม 1 ครั้งเพื่อรับสถานะอมตะก่อนสลับอาชีพ');
        core.autoDebugLog(profile, 'pk', `refresh for guard (statuses: ${(read.state.selfStatusIds || []).join(',') || '-'} · status-bar outlaw: ${read.state.outlawChipText || '-'})`);
        if (!view.webContents.isDestroyed()) view.webContents.reload();
        return;
      }
    }
    const isSafeTarget = runtime.target === state.safeClassId && runtime.safeTargetLatched === true;
    if (isSafeTarget && bridgeHasWatchedFoe(read.state)) {
      runtime.responseActive = true; runtime.safeTargetLatched = false; runtime.absentSince = null;
      runtime.target = state.threatClassId || null; runtime.safeReturnPhase = 'threat-returned';
      if (runtime.safeReturnTxn) await core.releasePkAccess(profile.id);
      return;
    }
    if (runtime.safeReturnTxn && !isSafeTarget) {
      runtime.safeReturnPhase = 'cancelled-threat-return';
      await core.releasePkAccess(profile.id);
      runtime.blockedReason = 'safe-return-cancelled-threat-present'; runtime.error = runtime.blockedReason;
      return;
    }
    if (isSafeTarget && !classTarget.confirmed && pkHoldSafeSwitch(profile, runtime, read.state)) {
      runtime.blockedReason = 'pk-switch-deferred-until-farm-area'; runtime.error = '';
      return;
    }
    if (isSafeTarget && runtime.safeReturnCompletedEpoch !== runtime.safeEpoch
      && runtime.safeReturnFailedEpoch !== runtime.safeEpoch) {
      const started = await core.beginPkSafeReturn(profile, runtime, read.state.screenSaver);
      if (!started.success) {
        runtime.blockedReason = started.reason || runtime.blockedReason || 'safe-return-unavailable'; runtime.error = runtime.blockedReason; return;
      }
      runtime.safeReturnPhase = 'switching-safe-class';
      void core.runPkSafeReturnLoop(profile, runtime, started.transaction, generation).catch(async (error) => {
        runtime.blockedReason = error.message || 'safe-return-loop-failed'; runtime.error = runtime.blockedReason;
        runtime.safeReturnPhase = 'recovering-safe-return';
        await core.releasePkAccess(profile.id);
      });
      return;
    }
    if (isSafeTarget) return;
    if (classTarget.unreliable && runtime.unverifiedSentTarget === runtime.target
      && Date.now() - runtime.unverifiedSentAt < PK_UNVERIFIED_RESEND_MS) return;
    const { confirmed: classConfirmed } = classTarget;
    if (classConfirmed) {
      runtime.retryTarget = runtime.target; runtime.retryCount = 0; runtime.retryExhaustedAt = 0;
      if (runtime.awaitingKey === runtime.target && Date.now() - runtime.awaitingAt < core.CHARACTER_REFRESH_MS) return;
      runtime.confirmedKey = runtime.target;
      if (runtime.target === state.threatClassId) void appState.statsRecorder?.pkSwitched(profile.id);
      runtime.awaitingKey = null; runtime.awaitingAt = 0; runtime.error = ''; runtime.blockedReason = '';
      if (runtime.lastAttempt?.status === 'superseded' && !runtime.lastAttempt.supersededBy) runtime.lastAttempt.supersededBy = runtime.target;
      runtime.currentClassConfirmation = { target: runtime.target, actualClass: read.state.className || '',
        screenSaver: read.state.screenSaver, verifiedAt: new Date().toISOString(), source: 'live-class-id-or-label' };
      if (runtime.lastAttempt?.target === runtime.target) {
        runtime.lastAttempt.actualClass = read.state.className || '';
        runtime.lastAttempt.readbackSampleAt = data.sampledAt;
        runtime.lastAttempt.screenSaverAfter = read.state.screenSaver;
        runtime.lastAttempt.readbackCurrent = true;
        runtime.lastAttempt.verifiedAt = new Date().toISOString();
        runtime.lastAttempt.status = 'verified';
      }
      if (!watchedPresent && runtime.target === state.safeClassId && runtime.absentSince !== null && Date.now() - runtime.absentSince >= 30_000) {
        runtime.active = false; runtime.responseActive = false;
        runtime.safeReturnCompletedAt = runtime.currentClassConfirmation.verifiedAt;
        runtime.safeReturnCompletedTarget = runtime.target;
        if (runtime.safeReturnTxn) {
          runtime.safeReturnPhase = 'confirming-safe-class';
          await core.releasePkAccess(profile.id);
        } else runtime.safeReturnPhase = 'already-current';
      }
      return;
    }
    if (runtime.awaitingKey === runtime.target && Date.now() - runtime.awaitingAt < core.CHARACTER_REFRESH_MS) return;
    if (runtime.retryTarget !== runtime.target) { runtime.retryTarget = runtime.target; runtime.retryCount = 0; runtime.retryExhaustedAt = 0; }
    if (runtime.retryCount >= 3) {
      if (!runtime.retryExhaustedAt) runtime.retryExhaustedAt = Date.now();
      if (Date.now() - runtime.retryExhaustedAt < PK_RETRY_BACKOFF_MS) {
        runtime.retryStatus = 'pk-retries-exhausted';
        runtime.blockedReason = runtime.lastAttempt?.sent ? 'class-readback-retries-exhausted' : (runtime.lastAttempt?.sentReason || 'class-packet-unavailable'); runtime.error = runtime.blockedReason;
        return;
      }
      runtime.retryCount = 0; runtime.retryExhaustedAt = 0; runtime.retryStatus = '';
    }
    if (data.lifeState === 'dead' || read.state.lifeState === 'dead') {
      runtime.blockedReason = 'character-dead'; runtime.error = runtime.blockedReason; return;
    }
    if (read.state.ready !== true) {
      runtime.blockedReason = read.state.readyReason || 'class-switch-not-ready'; runtime.error = runtime.blockedReason; return;
    }
    if (isSafeTarget && !runtime.safeReturnTxn && read.state.screenSaver === null) {
      runtime.blockedReason = 'save-mode-state-unavailable'; runtime.error = runtime.blockedReason;
    }
    if (runtime.awaitingKey === runtime.target) runtime.error = 'class-readback-timeout';
    if (appState.worldBossTransactions.has(profile.id) || appState.pkRuntime.get(profile.id) !== runtime || profile.automation?.pkWatch?.enabled !== true || ['enabled', 'stopping'].some((key) => appState.buffControllers.get(profile.id)?.snapshot()?.[key]) || view.webContents.isLoadingMainFrame()) {
      runtime.blockedReason = 'class-action-preempted'; runtime.error = runtime.blockedReason; return;
    }
    runtime.lastAttempt = { target: runtime.target, observedNames: foes.map((foe) => foe.name), sampleAt: data.sampledAt,
      screenSaverBefore: read.state.screenSaver, actualClassBefore: read.state.className || '', sent: false, sentReason: '', actualClass: '', verifiedAt: null, screenSaverAfter: null };
    runtime.lastAttempt.status = runtime.safeReturnTxn ? 'safe-return-requested' : 'class-switch-requested';
    runtime.retryCount += 1;
    const sent = await core.requestPkClassPacket(profile.id, runtime.target, pkReturnOptions(profile));
    logPkReturnKept(profile, sent);
    core.recordEvent(profile, 'info', `PK: ส่งคำสั่งเปลี่ยนอาชีพ ${runtime.target} (ครั้งที่ ${runtime.retryCount}) · ${sent.success ? 'ส่งแล้ว' : sent.reason || 'ส่งไม่ได้'} · อาชีพตอนนี้ ${core.pkClassLabel(read.state)}`+` · Save Mode ${read.state.screenSaver === true ? 'เปิด' : read.state.screenSaver === false ? 'ปิด' : '?'} · socket ${read.state.socketState || '?'}${read.state.packetSender ? ' (sender)' : ''}`);
    if (sent.success && classTarget.unreliable) {
      // Cannot read the class back in Save Mode: count this as done and only resend periodically.
      runtime.unverifiedSentTarget = runtime.target; runtime.unverifiedSentAt = Date.now(); runtime.retryCount = 0;
      if (runtime.target === state.threatClassId) void appState.statsRecorder?.pkSwitched(profile.id);
    }
    if (sent.success) {
      runtime.lastAttempt.method = 'packet'; runtime.lastAttempt.classId = sent.classId || runtime.target;
      runtime.lastAttempt.status = 'packet-sent-awaiting-readback';
      runtime.awaitingKey = runtime.target; runtime.awaitingAt = Date.now();
      if (runtime.safeReturnTxn) { runtime.safeReturnTxn.packetSent = true; runtime.safeReturnTxn.packetAt = runtime.awaitingAt; runtime.safeReturnPhase = 'waiting-for-safe-class-readback'; }
    }
    else { runtime.error = sent.reason || 'class-switch-failed'; runtime.blockedReason = runtime.error; runtime.lastAttempt.sentReason = runtime.error; runtime.lastAttempt.method = 'packet'; runtime.lastAttempt.classId = sent.classId || runtime.target; }
    runtime.lastAttempt.sent = sent.success === true;
  } catch (error) {
    runtime.blockedReason = error.message || 'pk-class-request-failed'; runtime.error = runtime.blockedReason;
  } finally {
    runtime.pending = false;
    if ((runtime.error || '') !== (runtime.lastLoggedError || '')) {
      runtime.lastLoggedError = runtime.error || '';
      if (runtime.error) core.recordEvent(profile, 'warning', `PK: สลับอาชีพ ${runtime.target || '-'} ไม่ได้ · ${runtime.error}`);
    }
  }
}
handle('accounts:set-pk-enabled', async (event, accountId, enabled) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof enabled !== 'boolean') return { success: false, reason: 'invalid-pk-preference' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  if (enabled && ['enabled', 'stopping'].some((key) => appState.buffControllers.get(accountId)?.snapshot()?.[key])) return { success: false, reason: 'buff-controller-active' };
  const existing = profile.automation?.pkWatch || {};
  profile.automation = { ...(profile.automation || {}), pkWatch: { ...existing, enabled } };
  await core.releasePkAccess(accountId); appState.pkRuntime.delete(accountId);
  await core.saveProfiles();
  core.recordEvent(profile, 'info', `PK: ${enabled ? 'เปิด' : 'ปิด'}การสลับอาชีพจาก Dashboard`);
  const pkWatch = core.pkWatchDashboardState(profile);
  core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
  return { success: true, pkWatch };
});
handle('pk:get-state', async (event, accountId) => {
  if (event.sender !== appState.drawerView?.webContents) return null;
  // A drawer refresh started just before switching accounts is stale, not an attack: answer nothing quietly.
  if (!appState.pkListOverlayOpen && accountId !== appState.visibleAccountId) return null;
  if (!appState.pkListOverlayOpen) core.assertDrawerAccountRequest(event, accountId);
  else if (accountId !== null && accountId !== undefined && !appState.profiles.some((item) => item.id === accountId)) return null;
  const profile = appState.profiles.find((item) => item.id === accountId); const view = appState.gameViews.get(accountId);
  let slots = []; let rawSlots = []; let liveClassName = ''; let liveScreenSaver = null; let livePkState = null; let classReadAt = null;
  if (view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && core.isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached()) {
    try { const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000); if (result.success) { livePkState = result.state; rawSlots = result.state.rawSlots || []; slots = rawSlots.length ? rawSlots : result.state.slots; liveClassName = result.state.className || ''; liveScreenSaver = result.state.screenSaver; classReadAt = new Date().toISOString(); core.rememberPkJobs(accountId, result.state); } } catch {}
  }
  const sample = appState.dashboardData.get(accountId) || null;
  const storedRuntime = appState.pkRuntime.get(accountId) || null;
  const runtime = storedRuntime ? { ...storedRuntime,
    safeReturnTxn: storedRuntime.safeReturnTxn ? { phase: storedRuntime.safeReturnTxn.phase,
      startedAt: storedRuntime.safeReturnTxn.startedAt, readyAt: storedRuntime.safeReturnTxn.readyAt,
      deadline: storedRuntime.safeReturnTxn.deadline, packetAt: storedRuntime.safeReturnTxn.packetAt,
      screenSaverBefore: storedRuntime.safeReturnTxn.screenSaverBefore } : null } : null;
  const storedSettings = profile?.automation?.pkWatch || {};
  const settings = { enabled: storedSettings.enabled === true, threatClassId: storedSettings.threatClassId || '', safeClassId: storedSettings.safeClassId || '', useDivineScroll: storedSettings.useDivineScroll === true, useBerserk: storedSettings.useBerserk === true, watchLeader: storedSettings.watchLeader === true, legacyClassKeys: Boolean((storedSettings.threatKey || storedSettings.safeKey) && !(storedSettings.threatClassId || storedSettings.safeClassId)) };
  const jobs = livePkState?.jobMenuPresent ? livePkState.jobs : core.cachedPkJobs(accountId, livePkState?.characterName);
  return { settings, jobs, jobCatalogAvailable: jobs.length > 0, slots,
    diagnostics: sample ? { screenSaver: liveScreenSaver ?? sample.screenSaver, screenSaverObservedAt: liveScreenSaver === null ? sample.sampledAt : classReadAt,
      foePanelPresent: sample.foePanelPresent, foeListPresent: sample.foeListPresent,
      foePanelVisible: sample.foePanelVisible, foeListVisible: sample.foeListVisible, foesAvailable: sample.foesAvailable,
      lifeState: livePkState?.lifeState || sample.lifeState, selectorVisible: livePkState?.selectorVisible ?? sample.characterSelectorVisible,
      pkClassControlsPresent: sample.pkClassControlsPresent, pkReady: livePkState?.ready ?? null, pkReadyReason: livePkState?.readyReason || '',
      nearbyFoes: sample.nearbyFoes, sampledAt: sample.sampledAt, foeDomChangedAt: sample.foeDomChangedAt,
      className: liveClassName || sample.className || '', classId: livePkState?.classId || '', classReadAt: classReadAt || sample.sampledAt,
      classSource: liveClassName ? 'bridge-read' : 'dashboard-DOM-sample', selectedSlots: rawSlots.filter((slot) => slot.current).map((slot) => slot.key), rawSlots }
      : { screenSaver: null, foePanelPresent: false, foeListPresent: false, foePanelVisible: false, foeListVisible: false,
        foesAvailable: false, lifeState: livePkState?.lifeState || 'unknown', selectorVisible: livePkState?.selectorVisible ?? false,
        pkClassControlsPresent: rawSlots.length > 0, pkReady: livePkState?.ready ?? null, pkReadyReason: livePkState?.readyReason || '',
        nearbyFoes: [], sampledAt: null, foeDomChangedAt: null, className: liveClassName, classId: livePkState?.classId || '', selectedSlots: rawSlots.filter((slot) => slot.current).map((slot) => slot.key), rawSlots },
    entries: appState.pkLedger.map(core.pkPublicEntry), runtime };
});
handle('pk:save-settings', async (event, accountId, raw = {}) => {
  core.assertDrawerAccountRequest(event, accountId); const profile = appState.profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  if (raw.enabled === true && ['enabled', 'stopping'].some((key) => appState.buffControllers.get(accountId)?.snapshot()?.[key])) return { success: false, reason: 'buff-controller-active' };
  const allowed = new Set(['swordman', 'mage', 'archer', 'acolyte', 'merchant', 'thief', 'mamushi', 'nekobaku', 'kensei', 'ironfist', 'king', 'sinister', 'harvestknight']);
  const existing = profile.automation?.pkWatch || {};
  const threatClassId = String(raw.threatClassId || (raw.enabled === true ? '' : existing.threatClassId) || '');
  const safeClassId = String(raw.safeClassId || (raw.enabled === true ? '' : existing.safeClassId) || '');
  const hasClasses = Boolean(threatClassId && safeClassId);
  if (raw.enabled === true && (!hasClasses || !allowed.has(threatClassId) || !allowed.has(safeClassId) || threatClassId === safeClassId)) return { success: false, reason: 'pk-classes-required' };
  if (hasClasses && (!allowed.has(threatClassId) || !allowed.has(safeClassId) || threatClassId === safeClassId)) return { success: false, reason: 'pk-classes-required' };
  const view = appState.gameViews.get(accountId); let liveState = null;
  if (hasClasses && view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && core.isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached()) {
    try { const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000); if (result.success) { liveState = result.state; core.rememberPkJobs(accountId, result.state); } } catch {}
  }
  const jobs = liveState?.jobMenuPresent ? liveState.jobs : core.cachedPkJobs(accountId, liveState?.characterName);
  if (hasClasses && !jobs.length) return { success: false, reason: 'pk-job-list-unavailable' };
  if (hasClasses && (!jobs.some((job) => job.classId === threatClassId) || !jobs.some((job) => job.classId === safeClassId))) return { success: false, reason: 'pk-class-unavailable' };
  profile.automation = { ...(profile.automation || {}), pkWatch: { enabled: raw.enabled === true, threatClassId, safeClassId, useDivineScroll: existing.useDivineScroll === true, useBerserk: existing.useBerserk === true, watchLeader: existing.watchLeader === true } };
  await core.releasePkAccess(accountId); appState.pkRuntime.delete(accountId); await core.saveProfiles(); return { success: true };
});
handle('pk:save-buff-items', async (event, accountId, raw = {}) => {
  core.assertDrawerAccountRequest(event, accountId); const profile = appState.profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  const existing = profile.automation?.pkWatch || {};
  profile.automation = { ...(profile.automation || {}), pkWatch: { ...existing, useDivineScroll: raw.useDivineScroll === true, useBerserk: raw.useBerserk === true, ...(typeof raw.watchLeader === 'boolean' ? { watchLeader: raw.watchLeader } : {}) } };
  await core.saveProfiles(); return { success: true };
});
handle('pk:add', async (event, raw = '') => {
  if (event.sender !== appState.drawerView?.webContents) throw new Error('คำสั่งไม่ถูกต้อง');
  const name = core.cleanPkName(raw); if (!name) return { success: false };
  const key = name.toLocaleLowerCase(); let row = appState.pkLedger.find((item) => item.key === key);
  if (row) { row.manual = true; row.watched = true; }
  else { row = { key, name, kills: 0, watched: true, manual: true }; appState.pkLedger.push(row); }
  const adder = appState.profiles.find((item) => item.id === appState.visibleAccountId);
  if (adder && !row.firstBy) row.firstBy = { accountId: adder.id, name: adder.characterName || adder.name || adder.id, at: new Date().toISOString(), how: 'manual' };
  await core.savePkLedger(); return { success: true };
});
handle('pk:delete', async (event, key) => {
  if (event.sender !== appState.drawerView?.webContents) throw new Error('คำสั่งไม่ถูกต้อง');
  appState.pkLedger = appState.pkLedger.filter((item) => item.key !== key); await core.savePkLedger(); return { success: true };
});

define({
  cleanPkName, normalizePkLedger, pkCreditAccount, pkPublicEntry, rememberPkJobs, cachedPkJobs, recordPkFarmDeath,
  savePkLedger, releasePkAccess, pkClassKey, pkClassId, pkClassReadback, pkClassLabel, requestPkClassPacket,
  beginPkSafeReturn, runPkSafeReturnLoop, usePkBuffItems, PK_FAST_SCAN_MS, pkFastScan, pkLeaderTargeted,
  processPkWatch,
});
