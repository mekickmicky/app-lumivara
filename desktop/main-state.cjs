// First values of everything the main process remembers while it runs. Read and changed as appState.<name>.
// It outlives a reload of the code (main-core.cjs): a new name added here is picked up, existing values are kept.
const FARM_SHORTCUT_DEFAULTS = Object.freeze({
  previousChannel: 'Ctrl+Z', nextChannel: 'Ctrl+X', toggleDash: 'Ctrl+D', openCharacter: 'Ctrl+E',
  toggleCanvas: 'Ctrl+C', commandPreset: 'Ctrl+F', savePoint: 'Ctrl+S', toggleScreenSaver: 'Ctrl+V', toggleGameAuto: 'F',
  togglePartySync: 'Ctrl+B', passiveSet1: 'Ctrl+1', passiveSet2: 'Ctrl+2', passiveSet3: 'Ctrl+3',
});

const createState = () => ({
  partySyncViewOpen: false,
  lanternLastSweepAt: 0,
  windowRef: null,
  drawerView: null,
  drawerExpanded: false,
  automationMouseDispatches: new WeakSet(),
  gameViewport: null,
  profiles: [],
  profileStorePath: '',
  farmPresetStorePath: '',
  farmShortcutStorePath: '',
  FARM_SHORTCUT_DEFAULTS,
  farmShortcutBindings: { ...FARM_SHORTCUT_DEFAULTS },
  sharedFarmPresets: [],
  dashboardStorePath: '',
  pkStorePath: '',
  pkLedger: [],
  pkLatches: new Map(),
  pkRuntime: new Map(),
  // Way back to the farm spot after a death, per account (main-pk.cjs pkHoldSafeSwitch).
  pkReturnMemory: new Map(),
  pkJobsByAccount: new Map(),
  pkAccessReleases: new Map(),
  selectedUnlockInFlight: new Set(),
  telegramSettingsPath: '',
  telegramSettings: { botToken: '', chatId: '', inventoryFull: false, characterDeath: false },
  telegramTransitions: new Map(),
  eventSequence: 0,
  visibleAccountId: null,
  selectionVersion: 0,
  farmMinimapPreviewAccountId: null,
  farmMinimapFrames: new Map(),
  gameViews: new Map(),
  accountStates: new Map(),
  accountEvents: new Map(),
  accountInfos: new Map(),
  accountReadiness: new Map(),
  pageBridgeLifecycles: new Map(),
  pageBridgeInstalls: new Map(),
  pageGenerations: new Map(),
  buffControllers: new Map(),
  autoFarmControllers: new Map(),
  worldBossControllers: new Map(),
  worldBossTransactions: new Set(),
  worldBossPreparations: new Set(),
  worldBossPersistSignatures: new Map(),
  worldBossAccessLeases: new Map(),
  worldBossToggleQueues: new Map(),
  autoControlControllers: new Map(),
  autoControlToggleGenerations: new Map(),
  autoControlToggleInFlight: new Set(),
  dashboardFarmPreflightInFlight: new Set(),
  dashboardFarmAccessLeases: new Map(),
  // Dashboard 'walk to farm spot' is a one-time trip: when it started the farm controller itself, stop it on arrival.
  dashboardFarmOneShot: new Set(),
  // Farm mode that was on when the game page reloaded; it is switched back on once the page is ready again.
  farmResumeAfterReload: new Set(),
  farmDeadSince: new Map(),
  farmStuckReloadAt: new Map(),
  pkFarmDeaths: new Map(), // accountId -> [{ killerKey, killer, at, channel, channelType }]
  pkAvoidChannels: new Map(), // accountId -> { channel, channelType, until }
  pkGuardRefreshAt: new Map(), // accountId -> last page refresh done to regain the spawn guard
  pkGuardRefreshCheck: new Map(), // accountId -> refresh time still waiting to see a guard
  pkGuardRefreshOffUntil: new Map(), // accountId -> time the refresh method is allowed again
  farmTravelAccessLeases: new Map(),
  // Accounts walking back to their farm spot: game Auto is held off until the character reaches the farm
  // coordinates, otherwise Auto starts fighting mid-walk and the character farms at the wrong place.
  farmTravelAutoSuppressed: new Set(),
  // Auto choice a Party Sync member made with F (overrides following the leader until the leader toggles or Sync changes).
  partyMemberAutoOverride: new Map(),
  dashboardAccessStates: new Map(),
  dashboardGameAccess: null,
  resetEpoch: 0, // +1 on every in-app reset
  farmEffectsControllers: new Map(),
  buffLogs: new Map(),
  buffPointSessionBaselines: new Map(),
  buffSurfaceByAccount: new Map(),
  buffOverlayByAccount: new Map(),
  settingsInFlight: new Set(),
  dashboardFarmCommandInFlight: new Set(),
  dashboardFarmMeterResetInFlight: new Set(),
  dashboardFarmPresetSaveGenerations: new Map(),
  farmShortcutActionsInFlight: new Set(),
  farmShortcutLastAtByAccount: new Map(),
  saveModeShortcutUnlockInFlight: new Set(),
  identityRefreshInFlight: new Set(),
  manualSlotPersistInFlight: new Set(),
  // Auto choice the player made with F / the Auto toggle while a World Boss run was open (cleared per run).
  worldBossPlayerAuto: new Map(),
  worldBossCanvasRoomKeys: new Map(),
  characterRefreshTimer: null,
  profileSaveQueue: Promise.resolve(),
  farmPresetSaveQueue: Promise.resolve(),
  dashboardData: new Map(),
  dashboardErrors: new Map(),
  dashboardDeaths: new Map(),
  dashboardPolls: new Set(),
  dashboardSaveQueue: Promise.resolve(),
  pkSaveQueue: Promise.resolve(),
  dashboardMaintenance: null,
  partySync: null,
  dashboardIsOpen: true,
  rendererOverlayOpen: false,
  pkListOverlayOpen: false,
  dashboardSelectedAccountId: null,
  dashboardMaintenanceStates: new Map(),
  dashboardStorageRefreshGeneration: new Map(),
  dashboardStorageLoginAt: new Map(),
  dashboardStorageKeyUsed: new Set(), // accounts whose one V press of this login is spent
  dashboardMaintenanceDesiredSave: new Map(),
  backgroundSaveSyncRequestedAt: new Map(),
  dashboardManagedSavers: new Set(),
  dashboardOperationToken: 0,
  accountEntryGeneration: 0,
  activeEntryAccountId: null,
  accountEntryStatuses: new Map(),
  pkBuffItemsLastUsed: new Map(),
  pkBuffItemsInFlight: new Set(),
  pkBuffItemsLastCheck: new Map(),
  pkFastScanInFlight: new Set(),
  // The enemy panel keeps updating inside Save Mode even though the death window
  // does not, so remember who was nearby recently to name suspects on a death.
  recentFoesByAccount: new Map(),
  lastKnownRegion: new Map(),
  // Reads the current class the same way PK does. Returns '' when it cannot be trusted (Save Mode HUD).
  // User (2026-12-17): keep re-checking the job after a World Boss run until it is the return job (every 20s, up to 15 min).
  worldBossJobWatches: new Map(),
  // Auto / walk-back diagnostics. Dev runs write into the project's builds/ folder so it can be read
  // without access to the app data folder; packaged apps write to userData/auto-debug.log.
  autoDebugLast: new Map(),
  worldBossSteps: new Map(),
  worldBossStepsLoaded: false,
  worldBossStepsSaveTimer: null,
  // Accounts farming the same preset spot must not share a normal channel. Claims hold the channel an
  // account settled on (or is moving to) so two accounts arriving together do not both move.
  farmChannelClaims: new Map(),
  // User rule (2026-12-22): an account that is not on screen never draws its game, also while Save Mode is unlocked
  // (reading storage/equipment, Quest/Daily/Arena, World Boss, walking to the farm). Hiding the canvas alone keeps the
  // GPU busy. Kept apart from setBackgrounded, which the boss room turns off for a moment to be able to click.
  drawingPauseApplied: new Map(), // accountId -> { paused, generation }
  drawingPauseTimer: null,
  worldBossLowRenderApplied: new Map(), // accountId -> { enabled, generation }
  worldBossLowRenderTimer: null,
  worldBossLowRenderBusy: false,
  // In the boss room the game must not drop into its own idle Save Mode (user 2026-12-22); the canvas stays
  // hidden instead (background canvas rules). Idle Save Mode is set back to 1 minute after the round.
  worldBossIdleApplied: new Map(), // accountId -> { mode, generation }
  // While the app drags the Save Mode slider, the user's real mouse resting over the game sends
  // its own mouse moves (no button held) into the page, which makes the slider drop the knob
  // partway. A transparent view laid over the game view swallows real mouse input for the
  // duration of the drag; debugger-dispatched events go straight to the game page.
  inputShieldView: null,
  // One Save Mode swipe at a time across all accounts (user 2026-12-22: entering the boss room or opening
  // several game screens at once left the tab unlock stuck). The ESC shortcut (fast) does not wait.
  saveModeSwipeChain: Promise.resolve(),
  dungeonPresence: new Map(),
  labLoopBusy: new Set(), // accounts Lab Loop is playing now (main-lab-loop.cjs)
  labLoopChecks: new Set(),
  dailyTasks: null,
  dailyTaskToken: 0,
  // First time an account is in game, apply the ⚙ low-resource game settings once by itself
  // (opens/closes the game's settings window). Marked done on the profile only after it worked,
  // so a failed try is retried on the next entry (at most 3 tries in one app run).
  autoGameSettingsTries: new Map(),
  // Farm effects (Auto Dash, Canvas, range) wait for pageAvailable(), which only runs on did-finish-load.
  // did-start-loading also fires for sub-frame loads, which marked the page unavailable with no
  // matching finish event, leaving Auto Dash stuck on "รอหน้าเกม". Re-arm when the page is clearly up.
  farmEffectsRearmAt: new Map(),
  accountInfoLastAt: 0,
  probeLastAt: new Map(),
  probeLastGeneration: new Map(),
  updateInProgress: false,
  // ---- Reset button: clear every stuck in-memory state without closing the program ----
  // The window and the process stay. All game pages are closed, their controllers, locks and queues are dropped, the
  // app's own page reloads, and the accounts that were open are opened again.
  resetInProgress: false,
  resetRestore: null,
  // Accounts reopened by a reset. Their saved World Boss round must not block picking the character on the way in.
  resetEntryAccounts: new Set(),
  resetFarmAccounts: new Set(),
  // Worn equipment, read from the game's own equipment window: unlock Save Mode if it is on, press E, read, close, lock again.
  // One account at a time; opening the panel again while a read is running shares that read.
  equipmentReads: new Map(), // accountId -> promise
  equipmentReadChain: Promise.resolve(),
  // Worn gear (equipment window) and Preset marks (bag window) of one account, both in one Save Mode unlock.
  // A window that fails or comes back empty keeps what was saved before and is reported in `warnings`.
  marketTrialStop: '', // account whose listing run stops before its next piece
  gearReads: new Set(), // account ids being read; holds back other in-game work like equipmentReads does
  gameFilterRuns: new Set(), // account ids whose salvage filters are being set ("ตั้งค่ากรอง")
  // Mailbox: one click claims everything once (mail-claim.cjs). Shares the equipment queue, so only one of these
  // opens a game window at a time.
  mailClaims: new Map(), // accountId -> promise
  marketHistoryRunning: false,
  // Categories the user changed by hand on the "จัดของ" page. The sorting itself runs in the renderer (triage-core.mjs).
  triageStore: null,
  // ---- Passive sets: three for each game Preset of a character + job, one shortcut key per set (rules in passive-sets.cjs) ----
  passiveStorePath: '',
  passiveStore: {}, // { accountId: { 'name|classId': record } }
  passiveSaveChain: Promise.resolve(),
  passiveInFlight: new Set(),
  passivePushed: new Map(), // accountId -> last snapshot sent to the drawer
  passiveEpochs: new Map(), // bumped by every switch, so a read started before it is not used
  passiveTickBusy: false,
  passiveTickAccount: null,
  partySyncConfig: { members: [], leaderId: '' },
  partySyncConfigPath: '',
  // The Last Lantern auto boon pick: runs in each list account's page while the party tab is shown
  // and the option is on; the page loop itself only acts while the map is The Last Lantern.
  lanternStatus: new Map(),
  // Packet capture: records the selected (or 👑 leader) account's outgoing packets + clicks/keys,
  // then saves a JSON report with repeating packets summarised and likely action packets in full.
  packetCaptureAccountId: null,
  // Dungeon setup for every account in the ปาร์ตี้ sync list, one account at a time.
  dungeonSetupInFlight: false,
  // Switching the sidebar to "ปาร์ตี้ sync" sets the game's idle Save Mode to off for every list
  // account; switching back to "บัญชี" sets it back to 1 minute and turns Party Sync off.
  // accountId -> { mode, generation } of the last successful apply; lets the party refresh loop
  // also catch accounts whose game page opens or reloads while the party tab is shown.
  partyIdleSaverApplied: new Map(),
  partyIdleSaverLastSweepAt: 0,
  // Game on/off switch per account (user 2026-12-22). Off closes the game page, so it uses no memory or CPU, and stays off
  // after a restart or an app reset. Nothing reopens it: ensureGameView refuses while profile.gameOff is set.
  gameSwitchInFlight: new Set(),
  // Ticked accounts that open one after another (main-open-set.cjs)
  openSet: null, // { ticked: Set } once open-set.json is read
  openSetLoading: null,
  openSetSaveQueue: Promise.resolve(),
  openSetWalks: new Map(), // accountId -> until when its one walk to the farm point waits for the game
  openSetWalkedPages: new Map(), // accountId -> page generation that walk was started on
  openSetOpeningAt: 0, // last time the page said it is opening an account; the RAM return waits meanwhile
  statsRecorder: null,
  statsLastTickAt: 0,
  statsLastFlushAt: 0,
  junkLoot: null,
  junkPolling: false,
  junkBagReadAt: new Map(), // accountId -> last time the game's bag grid was read
  junkBagObservedAt: new Map(),
  memoryTrimInFlight: null,
  // Automatic RAM return (main-ram-return.cjs)
  ramReturnBusy: false,
  ramReturnPaused: false, // set when a character did not get back into the game
  ramReturnPressure: 0, // RAM samples in a row with the Mac short of memory
  ramReturnLastAt: 0,
  ramReturnLastByAccount: new Map(),
  ramReturnClosing: new Set(), // pages being closed right now; ensureGameView waits for them
  // Market search presets (drawer tab "ตลาด"): runs only when the user presses a preset or reset button.
  marketObservations: null,
  marketSearchInFlight: new Set(),
  // Google login in the computer's own browser (main-login.cjs)
  loginLinksArrive: false, // set by main.cjs when lumivara:// links reach this app
  pendingLogin: null, // { accountId, verifier, at } while the browser is open
  waitingForPkLeasesBeforeQuit: false, // set once quitting has started and is waiting for Save Mode to be put back
  // Sync with the user's other computers (main-sync.cjs)
  syncEngine: null,
  syncState: null, // sync-state.json: what both sides last agreed on, and what still waits to be put in
  syncUrl: '',
  syncSaveQueue: Promise.resolve(),
  syncFiles: new Map(), // file -> { mtimeMs, size, value }
  syncTimer: null,
  syncRunning: false,
  syncPulledAt: 0,
  syncOwnAt: 0, // last time the statistics were sent
  syncLastAt: 0,
  syncRetryAt: 0,
  syncFailures: 0,
  syncError: '',
  syncDevices: [],
  syncNeedsReload: false, // lists of the page arrived; it takes them when it loads
  syncQuitDone: false,
  syncStoreVersion: 0, // of the Worker that answers
  // The web page (main-live.cjs)
  liveTimer: null,
  liveSending: false,
  liveFailures: 0,
  liveRetryAt: 0,
  webViewers: 0, // phones that may look
  webPin: false, // the page has a PIN
  picturesSending: false, // item pictures for the page (main-pictures.cjs)
  picturesMissing: new Set(), // the game's site does not have these
  // Setting up the user's Cloudflare account (main-cloud.cjs)
  cloud: null, // what the panel shows
  cloudToken: '', // only while the setup runs; never saved
  cloudClientId: '',
  cloudStopWaiting: null,
  // Controllers that still run old code after a reload, waiting until they are idle (main-controller-swap.cjs).
  pendingControllerSwaps: new Map(),
});

module.exports = { createState };
