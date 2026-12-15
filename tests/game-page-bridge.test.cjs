const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  pageBridgeSource,
  loadWithEarlyPageBridge,
  evaluateBridgeRequest,
  dispatchLoginAndConfirm,
  dispatchSelectorAndConfirm,
} = require('../desktop/game-page-bridge.cjs');
const { classifyGameNavigation, handleGameDidNavigate } = require('../desktop/game-navigation.cjs');

const isAllowedGameUrl = (url) => url === 'https://lumivaraonline.com/';
const isAllowedAuthUrl = (url) => url === 'https://accounts.google.com/';

function pageContext(hostname = 'lumivaraonline.com', documentOverride = null, timerApi = {}) {
  class NativeWebSocket {
    static OPEN = 1;
    constructor() { this.readyState = 1; }
    send(data) { this.lastSent = data; }
  }
  const window = { WebSocket: NativeWebSocket };
  const document = documentOverride || {
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  const context = {
    window,
    document,
    location: { protocol: 'https:', hostname },
    Symbol,
    Object,
    String,
    Number,
    Boolean,
    Date,
    setTimeout: timerApi.setTimeout || setTimeout,
    clearTimeout: timerApi.clearTimeout || clearTimeout,
  };
  vm.runInNewContext(pageBridgeSource(), context);
  return { context, window };
}

test('registers the main-world document-start source before navigation', async () => {
  const calls = [];
  let attached = false;
  const debuggerApi = {
    isAttached: () => attached,
    attach: (version) => { calls.push(['attach', version]); attached = true; },
    detach: () => { calls.push(['detach']); attached = false; },
    sendCommand: async (method, params) => {
      calls.push([method, params]);
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script-1' };
      return {};
    },
  };
  const webContents = {
    debugger: debuggerApi,
    loadURL: async (url) => {
      calls.push(['loadURL', url]);
      handleGameDidNavigate(url, {
        isAllowedGameUrl,
        isAllowedAuthUrl,
        onBlocked: () => calls.push(['redirect', 'https://lumivaraonline.com/']),
      });
    },
  };
  const { lifecycle } = await loadWithEarlyPageBridge(webContents, 'https://lumivaraonline.com/');
  assert.deepEqual(calls.map(([method]) => method), [
    'loadURL', 'attach', 'Page.enable', 'Runtime.enable', 'Page.addScriptToEvaluateOnNewDocument', 'loadURL',
  ]);
  assert.equal(calls[0][1], 'about:blank');
  assert.equal(calls[5][1], 'https://lumivaraonline.com/');
  assert.equal(calls.some(([method]) => method === 'redirect'), false);
  assert.equal(classifyGameNavigation('about:blank', isAllowedGameUrl, isAllowedAuthUrl), 'bootstrap');
  const params = calls[4][1];
  assert.equal(typeof params.source, 'string');
  assert.equal(Object.hasOwn(params, 'worldName'), false);
  assert.match(params.source, /lumivaraonline\.com/);
  await lifecycle.dispose();
  assert.equal(attached, false);
  assert.equal(calls.at(-2)[0], 'Page.removeScriptToEvaluateOnNewDocument');
  assert.equal(calls.at(-1)[0], 'detach');
});

test('did-navigate permits bootstrap blank and redirects only disallowed destinations', () => {
  const redirects = [];
  const callbacks = {
    isAllowedGameUrl, isAllowedAuthUrl,
    onBlocked: () => redirects.push('redirect'),
    onAuth: () => redirects.push('auth'),
  };
  assert.equal(handleGameDidNavigate('about:blank', callbacks), 'bootstrap');
  assert.equal(handleGameDidNavigate('https://lumivaraonline.com/', callbacks), 'game');
  assert.deepEqual(redirects, []);
  assert.equal(handleGameDidNavigate('https://untrusted.invalid/', callbacks), 'blocked');
  assert.deepEqual(redirects, ['redirect']);
});

test('early page source wraps WebSocket and matches bridge request IDs', async () => {
  const { window } = pageContext();
  const socket = new window.WebSocket('wss://game.invalid');
  assert.equal(socket.readyState, 1);
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const result = bridge.handle({ requestId: 'req-a', action: 'probe' });
  assert.equal(result.requestId, 'req-a');
  assert.equal(result.bridgeInstalled, true);
  assert.equal(result.socketCreated, true);
  assert.equal(result.socketOpen, true);
  assert.equal(bridge.handle({ requestId: 'req-b', action: 'not-allowed' }).reason, 'unsupported-action');

  const matched = await evaluateBridgeRequest({
    sendCommand: async (method, params) => {
      assert.equal(method, 'Runtime.evaluate');
      const evaluationContext = pageContext();
      const bridgeRequest = { requestId: 'req-c', action: 'probe' };
      const expression = params.expression;
      const resultValue = vm.runInNewContext(expression, evaluationContext.context);
      return { result: { value: resultValue } };
    },
  }, { requestId: 'req-c', action: 'probe' });
  assert.equal(matched.requestId, 'req-c');
  await assert.rejects(evaluateBridgeRequest({
    sendCommand: async () => ({ result: { value: { requestId: 'wrong', success: true } } }),
  }, { requestId: 'expected', action: 'probe' }), /bridge-response-mismatch/);
  await assert.rejects(evaluateBridgeRequest({
    sendCommand: () => new Promise(() => {}),
  }, { requestId: 'slow', action: 'probe' }, 5), /bridge-request-timeout/);
});

test('character login survives a navigation-lost CDP response only after fresh game-ready readback', async () => {
  let stateReads = 0;
  let dispatches = 0;
  const result = await dispatchLoginAndConfirm({
    dispatch: async () => {
      dispatches += 1; // page handler performs both clicks synchronously in this dispatch
      throw new Error('bridge-response-mismatch');
    },
    readState: async () => {
      stateReads += 1;
      if (stateReads === 1) throw new Error('bridge-unavailable-during-navigation');
      return { gameReady: true };
    },
    sleep: async () => {},
  });
  assert.equal(dispatches, 1);
  assert.equal(stateReads, 2);
  assert.equal(result.success, true);
  assert.equal(result.reason, 'character-login-observed');
});

test('character login reconciliation preserves cancellation and never assumes success', async () => {
  let current = true;
  let stateReads = 0;
  const cancelled = await dispatchLoginAndConfirm({
    dispatch: async () => ({ success: true }),
    readState: async () => { stateReads += 1; current = false; return { gameReady: false }; },
    isCurrent: () => current,
    sleep: async () => {},
  });
  assert.deepEqual(cancelled, { success: false, reason: 'cancelled' });
  assert.equal(stateReads, 1);

  let now = 0;
  const unconfirmed = await dispatchLoginAndConfirm({
    dispatch: async () => { throw new Error('bridge-response-mismatch'); },
    readState: async () => ({ gameReady: false }),
    now: () => now,
    sleep: async (ms) => { now += ms; },
    timeoutMs: 200,
  });
  assert.equal(unconfirmed.success, false);
  assert.equal(unconfirmed.reason, 'bridge-response-mismatch-login-state-unconfirmed');
});

test('character selector navigation reconciliation requires visible selector and selected slot readback', async () => {
  let reads = 0; let dispatches = 0;
  const result = await dispatchSelectorAndConfirm({
    dispatch: async () => { dispatches += 1; throw new Error('bridge-response-mismatch'); },
    readState: async () => {
      reads += 1;
      return reads === 1
        ? { selectorVisible: false, characterSlots: 0 }
        : { selectorVisible: true, characterSlots: 2, gameReady: false };
    }, characterIndex: 1, sleep: async () => {},
  });
  assert.equal(dispatches, 1);
  assert.equal(reads, 2);
  assert.equal(result.success, true);
  assert.equal(result.reason, 'character-selector-observed');

  const wrongSlot = await dispatchSelectorAndConfirm({
    dispatch: async () => ({ success: true }),
    readState: async () => ({ selectorVisible: true, characterSlots: 1 }),
    characterIndex: 1, now: (() => { let time = 0; return () => time++; })(), sleep: async () => {}, timeoutMs: 3,
  });
  assert.equal(wrongSlot.success, false);
  assert.equal(wrongSlot.reason, 'character-selector-slot-2-unavailable');
});

test('character selector reconciliation respects stop cancellation and reports unconfirmed navigation', async () => {
  let active = true; let reads = 0;
  const cancelled = await dispatchSelectorAndConfirm({
    dispatch: async () => ({ success: true }),
    readState: async () => { reads += 1; active = false; return { selectorVisible: true, characterSlots: 1 }; },
    isCurrent: () => active, sleep: async () => {},
  });
  assert.deepEqual(cancelled, { success: false, reason: 'cancelled' });
  assert.equal(reads, 1);

  let now = 0;
  const unconfirmed = await dispatchSelectorAndConfirm({
    dispatch: async () => { throw new Error('bridge-response-mismatch'); },
    readState: async () => ({ selectorVisible: false, characterSlots: 0 }),
    now: () => now, sleep: async (ms) => { now += ms; }, timeoutMs: 200,
  });
  assert.equal(unconfirmed.success, false);
  assert.equal(unconfirmed.reason, 'bridge-response-mismatch-selector-unconfirmed');
});

test('refuses to install its bridge on unrelated origins', () => {
  const { window } = pageContext('example.invalid');
  assert.equal(window[Symbol.for('app-lumivara.pageBridge')], undefined);
});

test('manual character slot capture accepts only trusted selector clicks and synthetic account login clears candidates', async () => {
  let clickListener;
  const stored = new Map();
  const slot = {
    hidden: false, disabled: false,
    hasAttribute: () => false, getAttribute: () => null,
    closest: (selector) => selector === 'button.char-slot[role="option"]' ? slot : null,
    click() {}, dispatchEvent() {},
  };
  const list = { hidden: false, hasAttribute: () => false, getAttribute: () => null };
  const document = {
    addEventListener: (name, callback) => { if (name === 'click') clickListener = callback; },
    querySelector: (selector) => selector === '.char-slots[role="listbox"]' ? list : null,
    querySelectorAll: (selector) => selector === 'button.char-slot[role="option"]' ? [slot] : [],
    getElementById: () => null,
  };
  const { context, window } = pageContext('lumivaraonline.com', document);
  window.sessionStorage = {
    getItem: (key) => stored.get(key) || null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  };
  context.MouseEvent = class MouseEvent { constructor(type) { this.type = type; } };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  clickListener({ isTrusted: false, target: slot });
  let state = (await bridge.handle({ requestId: 'entry-state-1', action: 'accountEntryState' })).state;
  assert.equal(state.manualCharacterIndex, null);
  clickListener({ isTrusted: true, target: slot });
  state = (await bridge.handle({ requestId: 'entry-state-2', action: 'accountEntryState' })).state;
  assert.equal(state.manualCharacterIndex, 0);
  slot.click(); // App and Buff use synthetic .click() calls that do not create trusted capture events.
  const reloaded = pageContext('lumivaraonline.com', document);
  reloaded.window.sessionStorage = window.sessionStorage;
  reloaded.context.MouseEvent = class MouseEvent { constructor(type) { this.type = type; } };
  const reloadedBridge = reloaded.window[Symbol.for('app-lumivara.pageBridge')];
  state = (await reloadedBridge.handle({ requestId: 'entry-state-reloaded', action: 'accountEntryState' })).state;
  assert.equal(state.manualCharacterIndex, 0);
  await reloadedBridge.handle({ requestId: 'entry-login', action: 'accountSelectCharacter', index: 0 });
  state = (await reloadedBridge.handle({ requestId: 'entry-state-3', action: 'accountEntryState' })).state;
  assert.equal(state.manualCharacterIndex, null);
});

test('account Start detection accepts exact Start and Thai เริ่มเกม labels only', async () => {
  const button = (label) => ({ textContent: label, disabled: false, hidden: false, hasAttribute: () => false, getAttribute: () => null, click() { this.clicked = true; } });
  let candidate = button('Start');
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector) => selector.includes('button, a') ? [candidate] : [],
    getElementById: () => null,
  };
  const { window } = pageContext('lumivaraonline.com', document);
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  let result = await bridge.handle({ requestId: 'start-state', action: 'accountEntryState' });
  assert.equal(result.state.startVisible, true);
  result = await bridge.handle({ requestId: 'start-click', action: 'accountClickStart' });
  assert.equal(result.success, true);
  assert.equal(candidate.clicked, true);
  candidate = button('Begin');
  result = await bridge.handle({ requestId: 'not-start', action: 'accountEntryState' });
  assert.equal(result.state.startVisible, false);
});

test('reads Farm Point using the extension selectors and channel normalization', () => {
  const channel = {
    hidden: false,
    textContent: 'PK CH 13',
    classList: { contains: (name) => name === 'channel-pk' },
    closest: () => null,
    getAttribute: () => null,
  };
  const nodes = {
    '.minimap-name': { textContent: 'Verdant Forest', getAttribute: (name) => ({ 'data-tip': 'field', 'data-area': 'field' })[name] || null },
    '.bs-map': null,
    '.minimap-coords': { textContent: '12.5, 83' },
  };
  const document = {
    querySelector: (selector) => nodes[selector] || (selector === '#minimap-channel .channel-badge' ? channel : null),
    querySelectorAll: (selector) => selector === '#minimap-channel .channel-badge' ? [channel] : [],
    getElementById: () => null,
  };
  const { window } = pageContext('lumivaraonline.com', document);
  const result = window[Symbol.for('app-lumivara.pageBridge')].handle({ requestId: 'location-1', action: 'readFarmPoint' });
  assert.equal(result.success, true);
  assert.deepEqual({ ...result.point, observedAt: undefined }, {
    mapKey: 'field', mapName: 'Verdant Forest', mapTip: 'field',
    x: 12.5, y: 83, channel: 13, channelType: 'pk', observedAt: undefined,
  });
});

test('reads regional EA·CH Channel labels used in party and minimap location text', () => {
  const channel = { hidden: false, textContent: 'EA·CH8', classList: { contains: () => false }, closest: () => null, getAttribute: () => null };
  const document = {
    querySelector: (selector) => selector === '.minimap-name' ? { textContent: 'Shattered Moon', getAttribute: (name) => name === 'data-area' ? 'moon' : name === 'data-tip' ? 'Shattered Moon' : null }
      : selector === '.minimap-coords' ? { textContent: '12, 15' } : null,
    querySelectorAll: (selector) => selector === '#minimap-channel .channel-badge' ? [channel] : [],
    getElementById: () => null,
  };
  const { window } = pageContext('lumivaraonline.com', document);
  const point = window[Symbol.for('app-lumivara.pageBridge')].handle({ requestId: 'ea-channel', action: 'readFarmPoint' }).point;
  assert.equal(point.channel, 8);
  assert.equal(point.channelType, 'normal');
});

test('Buff bridge sends only source-verified packet payloads', () => {
  const { window } = pageContext();
  const socket = new window.WebSocket('wss://game.invalid');
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const allowed = bridge.handle({ requestId: 'buff-packet-1', action: 'buffPacket', payload: { type: 'skill', skill: 'blessing' } });
  assert.equal(allowed.success, true);
  assert.equal(socket.lastSent, JSON.stringify({ type: 'skill', skill: 'blessing' }));
  const denied = bridge.handle({ requestId: 'buff-packet-2', action: 'buffPacket', payload: { type: 'channel', channel: 12, region: 'sea' } });
  assert.equal(denied.success, false);
  assert.equal(denied.reason, 'packet-not-allowed-or-socket-unavailable');
  assert.equal(bridge.handle({ requestId: 'buff-packet-3', action: 'buffPacket', payload: { type: 'skill', skill: 'unknown' } }).success, false);
});

test('Buff Stop cancels a channel selection before a delayed choice can be clicked', async () => {
  let opened = false; let choicesReady = false; let selected = false;
  const opener = { hidden: false, disabled: false, click() { opened = true; setTimeout(() => { choicesReady = true; }, 0); } };
  const candidate = { disabled: false, hidden: false, classList: { contains: () => false }, querySelector: () => ({ textContent: '11' }), click() { selected = true; } };
  const document = {
    querySelector: (selector) => selector === '#minimap-channel .channel-badge' ? opener : null,
    querySelectorAll: (selector) => selector === '.channel-grid .channel-cell' && opened && choicesReady ? [candidate] : [],
    getElementById: () => null,
  };
  const { window } = pageContext('lumivaraonline.com', document);
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const pending = bridge.handle({ requestId: 'channel-pending', action: 'buffSelectChannel', channel: 11, channelType: 'normal' });
  await bridge.handle({ requestId: 'channel-stop', action: 'buffStop' });
  const result = await pending;
  assert.equal(opened, true);
  assert.equal(result.success, false);
  assert.equal(selected, false);
});

test('Buff state reads first party presence and same-map channel from source selectors', () => {
  const member = {
    hidden: false, classList: { contains: (name) => name === 'away' ? false : false },
    getAttribute: (name) => name === 'data-tip' ? 'Verdant Forest — PK CH 9' : null,
    querySelector: (selector) => selector === '.party-hp[data-hp]' ? { getAttribute: () => 'member-1' }
      : selector === '.party-who small' ? { textContent: 'Lv. 20' } : null,
    textContent: 'Player',
  };
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector) => selector === '#party-panel li.party-member' ? [member] : [],
    getElementById: () => null,
  };
  const { window } = pageContext('lumivaraonline.com', document);
  const state = window[Symbol.for('app-lumivara.pageBridge')].handle({ requestId: 'party-state', action: 'buffState' }).state;
  assert.equal(state.firstPartyInMap, true);
  assert.deepEqual(JSON.parse(JSON.stringify(state.firstPartyLocation)), { mapName: 'Verdant Forest', channel: 9, channelType: 'pk' });
});

test('Buff Stop cancels pending map travel before map selection or movement keys', async () => {
  let nodesReady = false; let mapClicks = 0;
  const worldButton = { getAttribute: () => 'false', click: () => {} };
  const document = {
    querySelector: (selector) => selector === 'button[data-toggle="world-window"]' ? worldButton : null,
    querySelectorAll: (selector) => selector === '#wm-map button.world-node[data-area]' && nodesReady ? [{ click: () => { mapClicks += 1; }, getAttribute: () => 'field', textContent: 'Verdant Forest' }] : [],
    getElementById: () => null,
  };
  const { window } = pageContext('lumivaraonline.com', document);
  setTimeout(() => { nodesReady = true; }, 0);
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const pending = bridge.handle({ requestId: 'travel-pending', action: 'buffTravelStep', anchor: { mapKey: 'field', mapName: 'Verdant Forest', x: 10, y: 10, tolerance: 3 } });
  await bridge.handle({ requestId: 'travel-stop', action: 'buffStop' });
  const result = await pending;
  assert.equal(result.reason, 'cancelled');
  assert.equal(mapClicks, 0);
});

test('farm-anchor travel detects five-second coordinate stagnation and restarts held walking keys', async () => {
  let clock = 0; const events = [];
  const map = { textContent: 'Verdant Forest', getAttribute: (name) => ({ 'data-tip': 'Verdant Forest' })[name] || null };
  const coords = { textContent: '50, 50' };
  const document = {
    querySelector: (selector) => selector === '.minimap-name' ? map : selector === '.minimap-coords' ? coords : null,
    querySelectorAll: () => [], getElementById: () => null,
    dispatchEvent: (event) => events.push(`${event.type}:${event.key}`),
  };
  const { context, window } = pageContext('lumivaraonline.com', document);
  context.KeyboardEvent = class KeyboardEvent { constructor(type, options) { this.type = type; this.key = options.key; } };
  context.Date = class FakeDate extends Date { static now() { return clock; } };
  window.dispatchEvent = (event) => events.push(`${event.type}:${event.key}`);
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const anchor = { mapKey: 'field', mapName: 'Verdant Forest', x: 80, y: 80, tolerance: 3 };
  const first = await bridge.handle({ requestId: 'travel-1', action: 'buffTravelStep', anchor });
  assert.equal(first.reason, 'walking-to-farm-anchor');
  assert.ok(events.includes('keydown:d'));
  clock += 5000;
  const restarted = await bridge.handle({ requestId: 'travel-2', action: 'buffTravelStep', anchor });
  assert.equal(restarted.stuckRestarted, true);
  assert.ok(events.includes('keyup:d'));
  const resumed = await bridge.handle({ requestId: 'travel-3', action: 'buffTravelStep', anchor });
  assert.equal(resumed.reason, 'walking-to-farm-anchor');
});

test('Auto Farm uses source-backed scene navigation for an on-map return without packets', async () => {
  const calls = []; let packets = 0;
  const scene = { area: 'field', player: { x: 0, y: 0 }, areaInfo: { width: 1000, height: 1000 }, setAuto() {}, paths: new Map() };
  const map = { textContent: 'Verdant Forest', getAttribute: (name) => ({ 'data-tip': 'Verdant Forest' })[name] || null };
  const coords = { textContent: '0, 0' };
  const document = { querySelector: (selector) => selector === '.minimap-name' ? map : selector === '.minimap-coords' ? coords : null, querySelectorAll: () => [], getElementById: () => null };
  const { window } = pageContext('lumivaraonline.com', document);
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  window[Symbol.for('lumivara.controller.navigation')] = { run: (...args) => calls.push(args) };
  window[Symbol.for('lumivara.controller.sendPacket')] = () => { packets += 1; return true; };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const result = await bridge.handle({ requestId: 'farm-move', action: 'farmTravelStep', autoPolicyManaged: true, autoPolicyEnabled: true, anchor: { mapKey: 'field', mapName: 'Verdant Forest', x: 25, y: 30, tolerance: 3 } });
  assert.equal(result.success, true);
  assert.equal(result.command, 'scene-navigation-move');
  assert.equal(calls[0][0], 'move');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1])), { x: 0.816, y: 0.976, resumeAuto: true });
  assert.equal(packets, 0);
});

test('Auto Farm sends a native destination once while it remains active', async () => {
  const calls = [];
  const map = { textContent: 'Field', getAttribute: (name) => ({ 'data-area': 'field', 'data-tip': 'Field' })[name] || null };
  const coords = { textContent: '0, 0' };
  const document = { querySelector: (selector) => selector === '.minimap-name' ? map : selector === '.minimap-coords' ? coords : null, querySelectorAll: () => [], getElementById: () => null };
  const scene = { area: 'field', player: { x: 0, y: 0 }, areaInfo: { width: 1000, height: 1000 }, paths: new Map() };
  const { window } = pageContext('lumivaraonline.com', document);
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  window[Symbol.for('lumivara.controller.navigation')] = { run: (...args) => calls.push(args) };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const anchor = { mapKey: 'field', mapName: 'Field', x: 25, y: 30, tolerance: 3 };
  await bridge.handle({ requestId: 'native-move-1', action: 'farmTravelStep', autoPolicyManaged: true, autoPolicyEnabled: true, anchor });
  await bridge.handle({ requestId: 'native-move-2', action: 'farmTravelStep', autoPolicyManaged: true, autoPolicyEnabled: true, anchor });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['move', { x: 0.816, y: 0.976, resumeAuto: true }]);
});

test('Auto writes and Farm Stop obey the dashboard policy rather than controller intent', async () => {
  const actions = [];
  let auto = false; let lock = 'false';
  const scene = { player: {}, autoPlay: false, setAuto(value) { auto = value; this.autoPlay = value; }, paths: new Map() };
  const lockButton = { getAttribute: (name) => name === 'aria-pressed' ? lock : null };
  const document = { querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => id === 'auto-lock' ? lockButton : null };
  const { window } = pageContext('lumivaraonline.com', document);
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const setOn = await bridge.handle({ requestId: 'policy-on', action: 'farmSetAuto', autoPolicyManaged: true, autoPolicyEnabled: true, enabled: false });
  assert.equal(setOn.success, true);
  assert.equal(auto, true);
  const autoToggle = await bridge.handle({ requestId: 'policy-no-toggle', action: 'buffToggleControl', autoPolicyManaged: true, autoPolicyEnabled: true, name: 'auto-play' });
  assert.equal(autoToggle.success, false);
  assert.equal(auto, true);
  const stopped = await bridge.handle({ requestId: 'policy-stop', action: 'farmStop', autoPolicyManaged: true, autoPolicyEnabled: true });
  actions.push(stopped.reason);
  assert.equal(stopped.success, true);
  assert.equal(auto, true);
  assert.equal(actions[0], 'navigation-cleared-policy-auto-and-lock-disabled-and-keys-released');
});

test('Buff Stop leaves policy Auto on while disabling Lock', async () => {
  let auto = true; let lock = 'true';
  const makeButton = (name) => ({ disabled: false, hidden: false, getAttribute: (key) => key === 'aria-pressed' ? (name === 'auto-play' ? String(auto) : lock) : null,
    dispatchEvent() { if (name === 'auto-play') auto = !auto; else lock = lock === 'true' ? 'false' : 'true'; } });
  const buttons = { 'auto-play': makeButton('auto-play'), 'auto-lock': makeButton('auto-lock') };
  const document = { querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => buttons[id] || null };
  const { context, window } = pageContext('lumivaraonline.com', document);
  context.MouseEvent = class MouseEvent { constructor(type, options) { this.type = type; this.options = options; } };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const result = await bridge.handle({ requestId: 'buff-stop-auto-policy', action: 'buffStop', autoPolicyManaged: true, autoPolicyEnabled: true });
  assert.equal(result.success, true);
  assert.equal(auto, true);
  assert.equal(lock, 'false');
});

test('Auto Farm clears a stale destination when HUD and scene maps cross the handoff', async () => {
  let calls = 0;
  const map = { textContent: 'Field', getAttribute: (name) => ({ 'data-area': 'field', 'data-tip': 'Field' })[name] || null };
  const coords = { textContent: '0, 0' };
  const document = { querySelector: (selector) => selector === '.minimap-name' ? map : selector === '.minimap-coords' ? coords : null, querySelectorAll: () => [], getElementById: () => null };
  const scene = { area: 'field', player: { x: 0, y: 0 }, areaInfo: { width: 1000, height: 1000 }, paths: new Map() };
  const { window } = pageContext('lumivaraonline.com', document);
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  window[Symbol.for('lumivara.controller.navigation')] = { run: () => { calls += 1; } };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const anchor = { mapKey: 'field', mapName: 'Field', x: 25, y: 30, tolerance: 3 };
  await bridge.handle({ requestId: 'before-handoff', action: 'farmTravelStep', anchor });
  assert.equal(calls, 1);
  scene.area = 'geffen'; // Scene switched; the HUD still reports the old map.
  const waiting = await bridge.handle({ requestId: 'during-handoff', action: 'farmTravelStep', anchor });
  assert.equal(waiting.reason, 'waiting-for-map-readback');
  scene.area = 'field';
  const ready = await bridge.handle({ requestId: 'after-handoff', action: 'farmTravelStep', anchor });
  assert.equal(ready.command, 'scene-navigation-move');
  assert.equal(calls, 2); // Reissued immediately after coherent map readback, not after the old cooldown.
});

test('Auto Farm retries a stationary native move after 2.5 seconds, then leaves progress alone', async () => {
  let clock = 1000; let calls = 0;
  const map = { textContent: 'Field', getAttribute: (name) => ({ 'data-area': 'field', 'data-tip': 'Field' })[name] || null };
  const coords = { textContent: '0, 0' };
  const document = { querySelector: (selector) => selector === '.minimap-name' ? map : selector === '.minimap-coords' ? coords : null, querySelectorAll: () => [], getElementById: () => null };
  const scene = { area: 'field', player: { x: 0, y: 0 }, areaInfo: { width: 1000, height: 1000 }, paths: new Map() };
  const { context, window } = pageContext('lumivaraonline.com', document);
  context.Date = class FakeDate extends Date { static now() { return clock; } };
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  window[Symbol.for('lumivara.controller.navigation')] = { run: () => { calls += 1; } };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const anchor = { mapKey: 'field', mapName: 'Field', x: 25, y: 30, tolerance: 3 };
  await bridge.handle({ requestId: 'move-1', action: 'farmTravelStep', anchor });
  clock += 2000;
  await bridge.handle({ requestId: 'move-wait', action: 'farmTravelStep', anchor });
  assert.equal(calls, 1);
  clock += 600;
  await bridge.handle({ requestId: 'move-retry', action: 'farmTravelStep', anchor });
  assert.equal(calls, 2);
  for (let index = 0; index < 5; index += 1) {
    scene.player.x += 20;
    clock += 2000;
    const result = await bridge.handle({ requestId: `progress-${index}`, action: 'farmTravelStep', anchor });
    assert.equal(result.success, true);
  }
  assert.equal(calls, 2); // Continuous movement refreshes the progress timer instead of resending.
});

test('Auto Farm locally steers one axis at a time and releases on lease expiry', async () => {
  const events = [];
  const timers = new Map(); let nextTimer = 0; let clock = 0;
  const timerApi = {
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, at: clock + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const runNextTimer = () => {
    const entry = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!entry) return false;
    timers.delete(entry[0]); clock = Math.max(clock, entry[1].at); entry[1].callback(); return true;
  };
  const map = { textContent: 'Field', getAttribute: (name) => ({ 'data-area': 'field', 'data-tip': 'Field' })[name] || null };
  const coords = { textContent: '50, 50' };
  const document = { querySelector: (selector) => selector === '.minimap-name' ? map : selector === '.minimap-coords' ? coords : null,
    querySelectorAll: () => [], getElementById: () => null, dispatchEvent: (event) => events.push(`${event.type}:${event.code}`) };
  const { context, window } = pageContext('lumivaraonline.com', document, timerApi);
  context.Date = class FakeDate extends Date { static now() { return clock; } };
  context.KeyboardEvent = class KeyboardEvent { constructor(type, options) { this.type = type; this.code = options.code; } };
  window.dispatchEvent = (event) => events.push(`${event.type}:${event.code}`);
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const anchor = { mapKey: 'field', mapName: 'Field', x: 80, y: 80, tolerance: 3 };
  const step = await bridge.handle({ requestId: 'wasd-fallback', action: 'farmTravelStep', anchor });
  assert.equal(step.reason, 'walking-to-farm-anchor');
  assert.ok(events.includes('keydown:KeyD'));
  assert.equal(events.includes('keydown:KeyS'), false);
  coords.textContent = '80, 50';
  assert.equal(runNextTimer(), true);
  assert.ok(events.includes('keyup:KeyD'));
  assert.ok(events.includes('keydown:KeyS'));
  clock += 1700;
  assert.equal(runNextTimer(), true);
  assert.ok(events.includes('keyup:KeyS'));
  assert.equal(timers.size, 0);
});

test('Auto Farm uses townTrip and source-backed revive APIs only when capabilities exist', async () => {
  const calls = [];
  const scene = {
    area: 'field', player: { x: 0, y: 0 }, areaInfo: { width: 100, height: 100 }, time: { now: 10 },
    townTrip: { comeBack: (...args) => calls.push(['trip', ...args]) }, tripHost: () => 'host',
    reviveAtTown: () => calls.push(['revive']),
  };
  const { window } = pageContext();
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  window[Symbol.for('lumivara.controller.highPet')] = { setSelfRevive: (mode) => { calls.push(['mode', mode]); return { ok: true }; } };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const travel = await bridge.handle({ requestId: 'farm-trip', action: 'farmTravelStep', anchor: { mapKey: 'prontera', mapName: 'Prontera', x: 10, y: 20, tolerance: 3 } });
  assert.equal(travel.command, 'town-trip');
  assert.equal(calls[0][0], 'trip');
  assert.deepEqual(bridge.handle({ requestId: 'farm-mode', action: 'farmSetReviveMode' }).reason, 'town-revive-configured');
  assert.equal(bridge.handle({ requestId: 'farm-revive', action: 'farmRevive' }).reason, 'revive-requested');
  assert.deepEqual(calls.slice(1), [['mode', 'town'], ['revive']]);
});

test('Auto Farm refuses unverified navigation paths instead of clicking map controls or sending packets', async () => {
  const scene = { area: 'field', player: { x: 0, y: 0 }, areaInfo: { width: 100, height: 100 } };
  const { window } = pageContext();
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  let packets = 0;
  window[Symbol.for('lumivara.controller.sendPacket')] = () => { packets += 1; return true; };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const sameMap = await bridge.handle({ requestId: 'no-nav', action: 'farmTravelStep', anchor: { mapKey: 'field', x: 70, y: 70 } });
  const otherMap = await bridge.handle({ requestId: 'no-trip', action: 'farmTravelStep', anchor: { mapKey: 'prontera', x: 70, y: 70 } });
  assert.equal(sameMap.reason, 'waiting-for-map-readback');
  assert.equal(otherMap.reason, 'town-trip-unavailable');
  assert.equal(packets, 0);
});

test('Auto Farm Dash invokes the verified scene method and reports missing capability', () => {
  let dashes = 0;
  const scene = { player: {}, dash() { dashes += 1; } };
  const { window } = pageContext();
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  assert.equal(bridge.handle({ requestId: 'dash-ok', action: 'farmDash' }).reason, 'sent-by-game-controller');
  assert.equal(dashes, 1);
  scene.dash = null;
  assert.equal(bridge.handle({ requestId: 'dash-nope', action: 'farmDash' }).reason, 'dash-scene-unavailable');
});

test('Farm Canvas mode replaces canvases with restorable placeholders and observes new canvases', () => {
  const children = [];
  const parent = {
    replaceChild(next, previous) {
      const index = children.indexOf(previous);
      if (index < 0) return;
      children[index] = next; next.parentNode = this; previous.parentNode = null;
    },
  };
  const makeCanvas = () => ({ tagName: 'CANVAS', parentNode: parent, replaceWith(next) { parent.replaceChild(next, this); } });
  const original = makeCanvas(); children.push(original);
  let observerCallback = null;
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector) => selector === 'canvas' ? children.filter((row) => row.tagName === 'CANVAS') : [],
    getElementById: () => null,
    createComment: (text) => ({ nodeType: 8, text, parentNode: null, replaceWith(next) { parent.replaceChild(next, this); } }),
    documentElement: {},
  };
  class MutationObserver { constructor(callback) { observerCallback = callback; } observe() {} disconnect() {} }
  const { context, window } = pageContext('lumivaraonline.com', document);
  context.MutationObserver = MutationObserver;
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  assert.equal(bridge.handle({ requestId: 'canvas-on', action: 'farmSetCanvas', enabled: true }).reason, 'canvases-replaced-with-placeholders');
  assert.equal(children[0].nodeType, 8);
  const inserted = makeCanvas(); children.push(inserted); observerCallback();
  assert.equal(children.filter((row) => row.tagName === 'CANVAS').length, 0);
  assert.equal(bridge.handle({ requestId: 'canvas-off', action: 'farmSetCanvas', enabled: false }).reason, 'original-canvases-restored');
  assert.ok(children.includes(original));
  assert.ok(children.includes(inserted));
});

test('Farm range uses the native input setter, clicks only on change, and reads values back', async () => {
  const events = []; let enabledClicks = 0;
  class HTMLInputElement {
    constructor(type, value = '') { this.tagName = 'INPUT'; this.type = type; this._value = value; this.checked = false; }
    get value() { return this._value; }
    set value(value) { this._value = String(value); }
    dispatchEvent(event) { events.push(event.type); return true; }
    click() { enabledClicks += 1; this.checked = !this.checked; }
  }
  class Event { constructor(type) { this.type = type; } }
  const enabled = new HTMLInputElement('checkbox');
  const radius = new HTMLInputElement('number', '300');
  const document = { querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => ({ 'bot-range-enabled': enabled, 'bot-range-radius': radius })[id] || null };
  const { context, window } = pageContext('lumivaraonline.com', document);
  context.HTMLInputElement = HTMLInputElement; context.Event = Event;
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const first = await bridge.handle({ requestId: 'range-one', action: 'farmSetRange', rangeEnabled: true, rangeRadius: 450 });
  assert.equal(first.success, true);
  assert.deepEqual(events, ['input', 'change']);
  assert.equal(enabledClicks, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(first.method)), { radius: 'native-value-setter-with-input-change-events', enabled: 'conditional-checkbox-click' });
  const unchanged = await bridge.handle({ requestId: 'range-same', action: 'farmSetRange', rangeEnabled: true, rangeRadius: 450 });
  assert.equal(unchanged.success, true);
  assert.equal(enabledClicks, 1);
  assert.deepEqual(events, ['input', 'change']);
  const second = await bridge.handle({ requestId: 'range-off', action: 'farmSetRange', rangeEnabled: false, rangeRadius: 600 });
  assert.equal(second.success, true);
  assert.equal(enabledClicks, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(second.state)), { rangeEnabled: false, rangeRadius: 600 });
});

test('Farm range defers during a source-identifiable world boss and rejects missing or invalid controls', async () => {
  const boss = { hp: 10, x: 3, y: 4, body: { getData: (key) => key === 'worldBoss' } };
  const scene = { player: {}, area: 'breach', mobs: { boss } };
  const { context, window } = pageContext();
  window[Symbol.for('lumivara.controller.visualLabGame')] = () => ({ scene: { getScenes: () => [scene] } });
  class Event { constructor(type) { this.type = type; } }
  context.HTMLInputElement = class {};
  context.Event = Event;
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const deferred = await bridge.handle({ requestId: 'range-boss', action: 'farmSetRange', rangeEnabled: true, rangeRadius: 300 });
  assert.equal(deferred.reason, 'world-boss-room-active');
  assert.equal(deferred.deferred, true);
  scene.area = 'field';
  const missing = await bridge.handle({ requestId: 'range-controls', action: 'farmSetRange', rangeEnabled: true, rangeRadius: 300 });
  assert.equal(missing.reason, 'farm-range-controls-unavailable');
  const invalid = await bridge.handle({ requestId: 'range-invalid', action: 'farmSetRange', rangeEnabled: true, rangeRadius: 305 });
  assert.equal(invalid.reason, 'farm-range-radius-invalid');
});

test('Auto buff items reads #status-bar chips and sends use packets only for missing buffs', () => {
  const chip = (src, alt, expired = false) => ({
    classList: { contains: (name) => name === 'expired' && expired },
    querySelector: () => ({ getAttribute: (name) => ({ src, alt })[name] ?? null }),
  });
  let chips = [chip('/items/divine_scroll.webp', 'Divine Scroll'), chip('/items/berserk_potion.webp', 'เร่งความเร็ว', true)];
  const statusBar = { querySelectorAll: (selector) => (selector === '.status-chip' ? chips : []) };
  const hp = { textContent: '1,000 / 2,000' };
  const name = { textContent: 'Hero' };
  const document = { querySelector: () => null, querySelectorAll: () => [],
    getElementById: (id) => ({ 'status-bar': statusBar, 'mm-val-hp': hp, 'mm-player-name': name })[id] || null };
  const { window } = pageContext('lumivaraonline.com', document);
  const packets = [];
  window[Symbol.for('lumivara.controller.sendPacket')] = (payload) => { packets.push(payload); return true; };
  const bridge = window[Symbol.for('app-lumivara.pageBridge')];
  const first = bridge.handle({ requestId: 'buff-1', action: 'farmAutoBuffItems', items: ['divine_scroll', 'berserk_potion', 'unknown_item'] });
  assert.equal(first.success, true);
  assert.deepEqual([...first.used], ['berserk_potion']);
  assert.deepEqual(JSON.parse(JSON.stringify(packets)), [{ type: 'use', item: 'berserk_potion' }]);
  chips = [chip('/items/divine_scroll.webp', 'Divine Scroll'), chip('/items/berserk_potion.webp', 'เร่งความเร็ว')];
  const second = bridge.handle({ requestId: 'buff-2', action: 'farmAutoBuffItems', items: ['divine_scroll', 'berserk_potion'] });
  assert.equal(second.reason, 'buffs-active');
  assert.equal(packets.length, 1);
  hp.textContent = '0 / 2,000';
  const dead = bridge.handle({ requestId: 'buff-3', action: 'farmAutoBuffItems', items: ['divine_scroll'] });
  assert.notEqual(dead.reason, 'buff-items-used');
  assert.equal(packets.length, 1);
});

test('nearby player cache learns job from full player rows and PK flag from outlaw status', () => {
  const { window } = pageContext();
  const listeners = [];
  const Base = Object.getPrototypeOf(window.WebSocket);
  Base.prototype.addEventListener = (type, listener) => { if (type === 'message') listeners.push(listener); };
  new window.WebSocket('wss://lumivaraonline.com/api/ws');
  const feed = (packet) => listeners.forEach((listener) => listener({ data: JSON.stringify(packet) }));
  feed({ type: 'snapshot', players: [{ id: 'google:1', name: 'Sayor', classId: 'merchant', level: 112, n: 1, statuses: [{ id: 'overthrust', until: Date.now() + 9000 }] }] });
  const info = window[Symbol.for('lumivara.controller.playerInfo')];
  const record = info.byId.get('google:1');
  assert.equal(record.classId, 'merchant');
  assert.equal(info.byName.get('sayor'), record);
  assert.equal(record.pkUntil > Date.now(), false);
  feed({ type: 'snapshot', players: [{ n: 1, statuses: [{ id: 'outlaw', until: Date.now() + 36000 }] }] });
  assert.equal(record.pkUntil > Date.now(), true);
  feed({ type: 'snapshot', players: [{ id: 'google:2', name: 'Other', classId: 'mage', n: 1 }] });
  assert.equal(info.byId.get('google:2').classId, 'mage');
  assert.equal(info.byId.get('google:2').pkUntil, 0);
});
