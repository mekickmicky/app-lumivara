// After a reload of the code (dev runs): running controllers still hold the old code, so replace each one when it is idle.
const { core, appState, define } = require('./main-core.cjs');

// Files whose change means a new controller is needed.
const SOURCES = {
  auto: ['auto-control-controller.cjs', 'main-auto.cjs'],
  farm: ['auto-farm-controller.cjs', 'main-farm.cjs'],
  worldBoss: ['world-boss-controller.cjs', 'main-world-boss.cjs'],
  buff: ['buff-controller.cjs', 'buff-character-rotation.cjs', 'main-buff.cjs'],
  daily: ['daily-tasks.cjs', 'main-daily.cjs'],
  party: ['party-sync.cjs', 'main-party.cjs'],
};
const WORLD_BOSS_IDLE = new Set(['OFF', 'ERROR', 'WAITING_FOR_EVENT', 'WAITING_FOR_QUOTA', 'WAITING_FOR_NEXT_EVENT']);
const inWorldBoss = (id) => appState.worldBossTransactions.has(id) || appState.worldBossPreparations.has(id) || appState.worldBossToggleQueues.has(id);

// Each returns true when the new code is in place (or there is nothing to replace), false to try again later.
const swapAccount = {
  auto(profile) {
    const old = appState.autoControlControllers.get(profile.id);
    if (!old) return true;
    const { held, phase } = old.snapshot();
    if (held || phase === 'APPLYING' || inWorldBoss(profile.id)) return false;
    old.dispose();
    appState.autoControlControllers.delete(profile.id);
    core.ensureAutoControlController(profile).setReady(phase !== 'WAITING_FOR_GAME');
    return true;
  },
  farm(profile) {
    const old = appState.autoFarmControllers.get(profile.id);
    if (!old) return true;
    const { enabled, stopping } = old.snapshot();
    if (stopping || inWorldBoss(profile.id) || appState.dashboardFarmCommandInFlight.has(profile.id)) return false;
    if (!enabled) { appState.autoFarmControllers.delete(profile.id); core.ensureAutoFarmController(profile); return true; }
    if (appState.farmTravelAccessLeases.has(profile.id) || appState.dashboardFarmOneShot.has(profile.id)) return false;
    // Same way as after a page reload: stop, then resumeFarmAfterReload starts it again within about a second.
    void old.stop().catch(() => {}).then(() => {
      if (appState.autoFarmControllers.get(profile.id) !== old || old.snapshot().enabled) return;
      appState.autoFarmControllers.delete(profile.id);
      core.ensureAutoFarmController(profile);
      appState.farmResumeAfterReload.add(profile.id);
    });
    return true;
  },
  worldBoss(profile) {
    const old = appState.worldBossControllers.get(profile.id);
    if (!old) return true;
    const { transaction, phase } = old.snapshot();
    if (transaction || inWorldBoss(profile.id) || !WORLD_BOSS_IDLE.has(phase)) return false;
    old.dispose();
    appState.worldBossControllers.delete(profile.id);
    core.ensureWorldBossController(profile); // starts by itself when World Boss is on
    return true;
  },
  buff(profile) {
    const old = appState.buffControllers.get(profile.id);
    if (!old) return true;
    if (old.snapshot().enabled) return false;
    appState.buffControllers.delete(profile.id);
    return true;
  },
};
const swapShared = {
  daily() {
    const old = appState.dailyTasks;
    if (!old) return true;
    if (appState.profiles.some((profile) => Object.values(old.snapshot(profile)).some((task) => task.status === 'running'))) return false;
    old.stop();
    appState.dailyTasks = null;
    core.ensureDailyTasks().start();
    return true;
  },
  party() {
    if (appState.partySync?.snapshot().active) return false;
    appState.partySync = null; // made again when Party Sync is switched on
    return true;
  },
};

function queueControllerSwaps(changedFiles) {
  for (const [kind, sources] of Object.entries(SOURCES)) {
    if (!sources.some((file) => changedFiles.includes(file))) continue;
    if (swapShared[kind]) appState.pendingControllerSwaps.set(kind, { kind });
    else for (const { id } of appState.profiles) appState.pendingControllerSwaps.set(`${kind}:${id}`, { kind, accountId: id });
  }
  applyControllerSwaps();
  const waiting = [...new Set([...appState.pendingControllerSwaps.values()].map(({ kind }) => kind))];
  if (waiting.length) console.info(`[dev] Busy now, takes the new code when idle: ${waiting.join(', ')}`);
}

function applyControllerSwaps() {
  for (const [key, { kind, accountId }] of [...appState.pendingControllerSwaps]) {
    const profile = accountId ? appState.profiles.find((item) => item.id === accountId) : null;
    const done = !accountId ? swapShared[kind]() : !profile || swapAccount[kind](profile);
    if (done) appState.pendingControllerSwaps.delete(key);
  }
}

define({ queueControllerSwaps, applyControllerSwaps });
