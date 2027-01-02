// Adapted from the extension's src/page-packet-bridge.js document-start timing
// and src/content.js Farm Point readers. This app bridge intentionally supports
// diagnostics, Farm Point reads, and the narrow actions used by the Buff
// controller. Packet requests are an allowlist of source-verified mappings.

const { labLoopPageSource } = require('./lab-loop-page.cjs');

function pageBridgeSource() {
  return `(() => {
    const hostname = location.hostname;
    if (location.protocol !== 'https:' || (hostname !== 'lumivaraonline.com' && !hostname.endsWith('.lumivaraonline.com'))) return;
    const bridgeKey = Symbol.for('app-lumivara.pageBridge');
    const socketKey = Symbol.for('app-lumivara.pageSocket');
    const walkKeys = new Set();
    const farmWalkKeys = new Set();
    let pendingMapKey = '';
    let walkProgressPosition = null;
    let walkProgressCheckedAt = 0;
    let farmDestinationKey = '';
    let farmDestinationSentAt = 0;
    let farmDestinationProgressAt = 0;
    let farmDestinationLastPosition = null;
    let farmDestinationRetryCount = 0;
    let farmTravelReadyMapKey = '';
    let farmWalkTimer = null;
    let farmWalkLeaseAt = 0;
    let farmWalkAnchorKey = '';
    let farmWalkLastCoordinate = null;
    let farmWalkProgressAt = 0;
    let farmWalkStalledUntil = 0;
    let farmCanvasDestinationKey = '';
    let farmCanvasProgressAt = 0;
    let farmCanvasStartPosition = null;
    let farmCanvasRetryCount = 0;
    let autoPolicyEnabled = false;
    let townReviveRequestSent = false; let townReviveRequestAt = 0; let townReviveAttempts = 0;
    const sceneMovementTracker = { scene: null, player: null, mapKey: '', position: null, startedAt: 0, progressAt: 0, active: false };
    let buffActionEpoch = 0;
    let farmCanvasObserver = null;
    const removedFarmCanvases = new Map();
    let farmCanvasBackgroundObserver = null;
    const backgroundedFarmCanvases = new Map();
    if (window[bridgeKey]) return;
    const NativeWebSocket = window.WebSocket;
    if (typeof NativeWebSocket !== 'function') return;
    // Channel state learned from the game socket, so channel shortcuts can send the
    // channel packet directly ({type:'channel',channel,region}) instead of opening the UI.
    const CHANNEL_REGIONS = ['sea', 'ne', 'eur', 'nam', 'oc'];
    const socketChannelState = { region: '', channel: 0, channelCount: 0, channelOnline: [], channelOnlineAt: 0, sentAt: 0 };
    const observeOutgoingPacket = (data) => {
      if (typeof data !== 'string' || data.indexOf('"type":"channel"') < 0) return;
      try {
        const packet = JSON.parse(data);
        if (packet?.type === 'channel' && CHANNEL_REGIONS.includes(packet.region) && Number.isSafeInteger(packet.channel)) {
          socketChannelState.region = packet.region; socketChannelState.channel = packet.channel;
          socketChannelState.channelCount = 0; socketChannelState.sentAt = Date.now();
        }
      } catch { /* Not a JSON packet. */ }
    };
    // Nearby player info from snapshot "players" rows. A full row carries
    // id/name/classId plus a slot number "n"; later delta rows carry only "n".
    // The PK page reads this (via the shared symbol) to show each nearby
    // player's job and whether they are flagged for PK.
    const playerInfo = { byN: new Map(), byId: new Map(), byName: new Map() };
    window[Symbol.for('lumivara.controller.playerInfo')] = playerInfo;
    const PK_STATUS_PATTERN = /out[ _-]?law|^pk|pk$|bounty|murder/i;
    const observePlayers = (data) => {
      if (data.indexOf('"players":[') < 0) return;
      let packet;
      try { packet = JSON.parse(data); } catch { return; }
      if (!Array.isArray(packet?.players)) return;
      const now = Date.now();
      for (const row of packet.players) {
        if (!row || typeof row !== 'object') continue;
        let record = Number.isSafeInteger(row.n) ? playerInfo.byN.get(row.n) : null;
        if (typeof row.id === 'string' && row.id && record?.id !== row.id) {
          record = { id: row.id, name: '', classId: '', level: null, pkUntil: 0, statusIds: [] };
          if (Number.isSafeInteger(row.n)) playerInfo.byN.set(row.n, record);
          playerInfo.byId.set(row.id, record);
        }
        if (!record) continue;
        if (typeof row.name === 'string' && row.name) { record.name = row.name; playerInfo.byName.set(row.name.toLocaleLowerCase(), record); }
        if (typeof row.classId === 'string' && row.classId) record.classId = row.classId;
        if (Number.isFinite(row.level)) record.level = row.level;
        if (Array.isArray(row.statuses)) {
          record.statusIds = row.statuses.map((status) => String(status?.id || '')).filter(Boolean).slice(0, 40);
          record.pkUntil = row.statuses.filter((status) => PK_STATUS_PATTERN.test(String(status?.id || '')))
            .reduce((max, status) => Math.max(max, Number(status?.until) || now + 60000), 0);
        }
        if (typeof row.pk === 'boolean') record.pkUntil = row.pk ? now + 60000 : 0;
        record.seenAt = now;
      }
      if (playerInfo.byId.size > 400) {
        const cutoff = now - 10 * 60 * 1000;
        for (const [key, record] of playerInfo.byId) if ((record.seenAt || 0) < cutoff) playerInfo.byId.delete(key);
        for (const [key, record] of playerInfo.byName) if (!playerInfo.byId.has(record.id)) playerInfo.byName.delete(key);
        for (const [key, record] of playerInfo.byN) if (!playerInfo.byId.has(record.id)) playerInfo.byN.delete(key);
      }
    };
    // Own statuses from snapshot "self". spawnguard (after revive) / entryguard (on entering a map) = the
    // short PK immunity; an outlaw-like id is a GUESS (not seen in captures yet).
    const selfStatusState = { guardUntil: 0, guardId: '', outlawUntil: 0, ids: [], at: 0 };
    window[Symbol.for('lumivara.controller.selfStatus')] = selfStatusState;
    const observeSelfStatuses = (data) => {
      const at = data.indexOf('"self":{');
      if (at < 0 || data.indexOf('"statuses":[', at) < 0) return;
      let packet;
      try { packet = JSON.parse(data); } catch { return; }
      const statuses = packet?.self?.statuses;
      if (!Array.isArray(statuses)) return;
      let guardUntil = 0; let guardId = ''; let outlawUntil = 0;
      for (const row of statuses) {
        const id = String(row?.id || '');
        const until = Number(row?.until) || 0;
        if (/guard$/i.test(id) && /spawn|entry/i.test(id) && until > guardUntil) { guardUntil = until; guardId = id; }
        if (PK_STATUS_PATTERN.test(id) && until > outlawUntil) outlawUntil = until || Date.now() + 60_000;
      }
      Object.assign(selfStatusState, { guardUntil, guardId, outlawUntil, ids: statuses.map((row) => String(row?.id || '')).slice(0, 20), at: Date.now() });
    };
    // Own bag from the socket: the game keeps counts in memory and only repaints the bag window when it is open, so the DOM is
    // not a reliable source. Snapshots carry the whole map in self.inventory, or row patches in invRows {reset, set, del}.
    const inventoryState = { map: {}, ready: false, at: 0, gains: [], trace: [] }; // gains: every increase seen on the wire { id, n, at }, drained by the dashboard poll
    window[Symbol.for('lumivara.controller.inventory')] = inventoryState;
    const observeInventory = (data) => {
      if (data.indexOf('"invRows"') < 0 && data.indexOf('"inventory"') < 0) return;
      let packet;
      try { packet = JSON.parse(data); } catch { return; }
      const now = Date.now();
      let via = 'full';
      const noteGain = (id, known, after) => {
        // An item never seen before in this bag only counts as a pickup when the amount is small (a big stack is just the first time we hear of it).
        const before = known === undefined ? 0 : known;
        if (inventoryState.ready && Number.isFinite(after) && after > before && (known !== undefined || after <= 50) && inventoryState.gains.length < 1000) inventoryState.gains.push({ id, n: after - before, at: now, before, after, via });
      };
      const full = packet?.self?.inventory;
      if (full && typeof full === 'object' && !Array.isArray(full)) {
        // Merge, never replace: if a packet only carries some items, replacing would make the next packet look like a huge gain.
        for (const [id, count] of Object.entries(full)) noteGain(id, id in inventoryState.map ? Number(inventoryState.map[id]) : undefined, Number(count));
        Object.assign(inventoryState.map, full); inventoryState.ready = true;
      }
      const rows = packet?.invRows;
      if (inventoryState.trace.length < 60) inventoryState.trace.push({ at: now, keys: Object.keys(packet || {}).slice(0, 14).join(','), full: full && typeof full === 'object' ? Object.keys(full).length : null, rows: rows && typeof rows === 'object' ? { reset: !!rows.reset, set: JSON.stringify(rows.set || {}).slice(0, 160), del: (rows.del || []).length } : null, ready: inventoryState.ready });
      if (rows && typeof rows === 'object') {
        via = 'rows';
        // A reset is the whole bag being sent again (connect/reconnect): it becomes the new baseline and counts as no gain at all.
        if (rows.reset) { inventoryState.map = { ...(rows.set || {}) }; inventoryState.ready = true; for (const key of Array.isArray(rows.del) ? rows.del : []) delete inventoryState.map[key]; inventoryState.at = now; return; }
        for (const [id, count] of Object.entries(rows.set || {})) noteGain(id, id in inventoryState.map ? Number(inventoryState.map[id]) : undefined, Number(count));
        Object.assign(inventoryState.map, rows.set || {});
        for (const key of Array.isArray(rows.del) ? rows.del : []) delete inventoryState.map[key];
      }
      if (Array.isArray(packet?.unset) && packet.unset.includes('inventory')) { inventoryState.map = {}; inventoryState.ready = true; }
      inventoryState.at = Date.now();
    };
    // The server (region) the game actually put this character on. Full snapshots
    // (connect / channel or server change) carry {region:'sea'|'ne'|'eur'|'nam'|'oc', channel, regions:{...}}.
    // The dashboard poll reads it through the shared symbol (Telegram death alert, etc.).
    const serverRegionKey = Symbol.for('app-lumivara.serverRegion');
    const observeServerRegion = (data) => {
      if (data.indexOf('"regions":{') < 0) return;
      let packet;
      try { packet = JSON.parse(data); } catch { return; }
      if (!CHANNEL_REGIONS.includes(packet?.region)) return;
      window[serverRegionKey] = { region: packet.region, channel: Number.isSafeInteger(packet.channel) ? packet.channel : null, at: Date.now() };
    };
    // Own monster kills from the socket. The server keeps a running kill count in self.kills (sent as a delta field
    // whenever it changes; the Save Mode screen's "ล้มมอนสเตอร์ N ตัว" counts the same thing). Each increase is one or
    // more kills by this character. The first value seen (or a drop, e.g. after a reconnect) only sets the baseline.
    const killState = { lastCount: null, kills: [] }; // kills: timestamps, drained by the dashboard poll
    window[Symbol.for('lumivara.controller.kills')] = killState;
    const observeKills = (data) => {
      if (data.indexOf('"kills":') < 0) return;
      let packet;
      try { packet = JSON.parse(data); } catch { return; }
      const count = packet?.self?.kills;
      if (!Number.isSafeInteger(count) || count < 0) return;
      const previous = killState.lastCount;
      killState.lastCount = count;
      if (previous === null || count <= previous) return;
      const now = Date.now();
      for (let index = 0; index < Math.min(count - previous, 50) && killState.kills.length < 2000; index += 1) killState.kills.push(now);
    };
    // Own silver from the socket. A full snapshot (it has self.name) carries it; whether small updates do is unconfirmed,
    // so 'live' stays null (the HUD text is used) until one small update has carried it. A new full snapshot starts over.
    const silverState = { live: null };
    window[Symbol.for('lumivara.controller.silver')] = silverState;
    const observeSilver = (data) => {
      if (data.indexOf('"self":{') < 0) return;
      const mayHaveSilver = data.indexOf('"silver":') >= 0;
      if (!mayHaveSilver && data.indexOf('"inventory":{') < 0) return;
      let packet;
      try { packet = JSON.parse(data); } catch { return; }
      const self = packet?.self;
      if (!self || typeof self !== 'object') return;
      if (self.id && self.name) { silverState.live = null; return; }
      if (Number.isSafeInteger(self.silver) && self.silver >= 0) silverState.live = self.silver;
    };
    // Own passives, job and Preset from the socket. Snapshots carry only the self fields that changed; a field that
    // became empty is named in the packet's "unset" list. A row with id and name is a full one (new connection).
    const passiveState = { self: null, changedAt: 0 };
    const PASSIVE_FIELDS = ['id', 'name', 'classId', 'passiveLoadout', 'classStats', 'skillLevels', 'jobProgress', 'jobLevel'];
    const observePassives = (data) => {
      if (data.indexOf('"self":{') < 0 && data.indexOf('"unset":[') < 0) return;
      if (!/"(?:passiveLoadout|classStats|skillLevels|jobProgress|classId|jobLevel)"/.test(data)) return;
      let packet;
      try { packet = JSON.parse(data); } catch { return; }
      if (packet?.type !== 'snapshot') return;
      const self = packet.self && typeof packet.self === 'object' ? packet.self : {};
      if (self.id && self.name && self.classId) passiveState.self = {};
      if (!passiveState.self) return;
      let changed = false;
      for (const field of PASSIVE_FIELDS) if (field in self) { passiveState.self[field] = self[field]; changed = true; }
      for (const field of Array.isArray(packet.unset) ? packet.unset : []) if (PASSIVE_FIELDS.includes(field)) { delete passiveState.self[field]; changed = true; }
      if (changed) passiveState.changedAt = Date.now();
    };
    const readPassives = () => {
      const self = passiveState.self;
      const socket = window[socketKey];
      if (!self?.classId || !self.name || !socket || socket.readyState !== NativeWebSocket.OPEN) return null;
      const preset = self.classStats?.[self.classId]?.preset;
      const jobLevels = Object.fromEntries(Object.entries(self.jobProgress || {}).map(([id, row]) => [id, Number(row?.level) || 0]));
      jobLevels[self.classId] = Number(self.jobLevel) || jobLevels[self.classId] || 0;
      return { name: String(self.name), classId: String(self.classId), preset: Number.isInteger(preset) && preset >= 0 && preset < 3 ? preset : 0,
        loadout: Array.isArray(self.passiveLoadout) ? self.passiveLoadout.filter((id) => typeof id === 'string') : [],
        skillLevels: self.skillLevels || {}, jobLevels, settled: Date.now() - passiveState.changedAt >= 700 };
    };
    // Sends the passives of one set and waits until the game shows them.
    const applyPassives = async (skills, classId) => {
      const before = readPassives();
      if (!before) return { success: false, reason: 'passive-state-unavailable' };
      if (before.classId !== classId) return { success: false, reason: 'passive-class-changed' };
      if (!Array.isArray(skills) || !skills.length || skills.length > 4 || new Set(skills).size !== skills.length
        || skills.some((id) => typeof id !== 'string' || !/^[a-z_]{1,40}$/.test(id))) return { success: false, reason: 'invalid-passives' };
      try { window[socketKey].send(JSON.stringify({ type: 'passiveLoadout', skills })); }
      catch { return { success: false, reason: 'game-socket-unavailable' }; }
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        const now = readPassives();
        if (now && now.classId === classId && now.loadout.length === skills.length && skills.every((id) => now.loadout.includes(id))) return { success: true, reason: 'passives-confirmed', state: now };
      }
      return { success: false, reason: 'passives-not-confirmed', state: readPassives() };
    };
    const observeIncomingPacket = (event) => {
      const data = event?.data;
      if (typeof data !== 'string') return;
      observePassives(data);
      observeKills(data);
      observeSilver(data);
      observePlayers(data);
      observeSelfStatuses(data);
      observeInventory(data);
      observeServerRegion(data);
      const at = data.indexOf('"channelOnline":[');
      if (at < 0) return;
      const end = data.indexOf(']', at);
      if (end < 0) return;
      const list = data.slice(at + 17, end).trim();
      socketChannelState.channelCount = list ? list.split(',').length : 0;
      // Players online per channel of the current region (index 0 = channel 1).
      socketChannelState.channelOnline = list ? list.split(',').map((value) => Number(value.trim())) : [];
      socketChannelState.channelOnlineAt = Date.now();
    };
    // Packet capture (party sync research): while enabled, every outgoing frame and every
    // trusted click / key press is recorded with its time, so main can find action packets.
    const packetCapture = { enabled: false, startedAt: 0, packets: [], inputs: [], dropped: 0 };
    const capturePush = (list, row) => {
      if (list.length >= 10000) { packetCapture.dropped += 1; return; }
      list.push(row);
    };
    const recordCapturedPacket = (data) => {
      if (!packetCapture.enabled) return;
      const text = typeof data === 'string' ? data : '[binary ' + (data?.byteLength ?? data?.size ?? '?') + ' bytes]';
      capturePush(packetCapture.packets, { t: Date.now(), data: text.length > 4000 ? text.slice(0, 4000) + '…' : text });
    };
    const recordCapturedInput = (event) => {
      if (!packetCapture.enabled || !event.isTrusted) return;
      const row = event.type === 'keydown'
        ? { t: Date.now(), kind: 'key', key: event.key, code: event.code }
        : { t: Date.now(), kind: 'click', button: event.button, x: Math.round(event.clientX), y: Math.round(event.clientY),
          target: (event.target?.id ? '#' + event.target.id : '') || (event.target?.closest?.('button')?.id ? '#' + event.target.closest('button').id : '') || String(event.target?.tagName || '').toLowerCase() };
      if (event.type === 'keydown' && event.repeat) return;
      capturePush(packetCapture.inputs, row);
    };
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('mousedown', recordCapturedInput, true);
      window.addEventListener('keydown', recordCapturedInput, true);
    }
    class TrackedWebSocket extends NativeWebSocket {
      constructor(...args) {
        super(...args);
        window[socketKey] = this;
        this.addEventListener('message', observeIncomingPacket);
      }
      send(data) {
        observeOutgoingPacket(data);
        recordCapturedPacket(data);
        return super.send(data);
      }
    }
    window.WebSocket = TrackedWebSocket;
    const isBreachArea = (value) => String(value || '').toLocaleLowerCase().includes('breach');
    const readLocation = (includeChannel = true) => {
      const mapElement = document.querySelector('.minimap-name');
      const saveModeMapElement = document.querySelector('.bs-map');
      if (!mapElement && !saveModeMapElement) return { error: 'map-unavailable' };
      const mapName = mapElement?.textContent?.trim() || saveModeMapElement?.textContent?.trim() || '-';
      const mapTip = mapElement?.getAttribute('data-tip') || saveModeMapElement?.getAttribute('data-area') || '-';
      const rawMapKey = mapElement?.getAttribute('data-area') || saveModeMapElement?.getAttribute('data-area') || mapTip;
      const identity = { mapName, mapTip, mapKey: rawMapKey && rawMapKey !== '-' ? rawMapKey : mapName };
      const coordsText = document.querySelector('.minimap-coords')?.textContent?.trim() || '';
      const coords = coordsText.match(/^\\s*(-?\\d+(?:\\.\\d+)?)\\s*,\\s*(-?\\d+(?:\\.\\d+)?)\\s*$/);
      if (!coords) return { error: 'coordinates-unavailable', ...identity };
      const x = Number(coords[1]);
      const y = Number(coords[2]);
      if (![x, y].every(Number.isFinite)) return { error: 'coordinates-invalid', ...identity };
      if (x < 0 || x > 100 || y < 0 || y > 100) return { error: 'coordinates-invalid', ...identity, x, y };
      const baseLocation = {
        mapName, mapTip, mapKey: rawMapKey && rawMapKey !== '-' ? rawMapKey : mapName,
        x, y, observedAt: new Date().toISOString(),
      };
      if (!includeChannel) return baseLocation;
      let channel = null;
      let channelType = 'normal';
      for (const selector of ['#minimap-channel .channel-badge', '#minimap-channel .ch-channel', '.ch-channel', '#minimap-channel']) {
        for (const element of document.querySelectorAll(selector)) {
          if (element.hidden || element.getAttribute('aria-hidden') === 'true') continue;
          for (const text of [element.textContent, element.getAttribute('aria-label'), element.getAttribute('title')]) {
            const value = String(text || '');
            const match = value.match(/(?:\\bPK(?:\\s*[·.-]?\\s*CH)?|[A-Z]{2}[·.-]?CH|\\b(?:CH|Channel)|ช่องที่|แชแนล)\\s*[:#-]?\\s*(\\d+)/i);
            if (!match) continue;
            const number = Number(match[1]);
            if (!Number.isSafeInteger(number) || number <= 0) continue;
            const contextText = element.closest('#minimap-channel')?.textContent || '';
            const isPk = /\\bPK\\b/i.test(value) || /\\bPK\\b/i.test(contextText)
              || element.classList.contains('channel-pk') || Boolean(element.closest('.channel-pk'));
            channel = number;
            channelType = isPk ? 'pk' : 'normal';
            break;
          }
          if (channel !== null) break;
        }
        if (channel !== null) break;
      }
      return { ...baseLocation, channel, channelType };
    };
    // Map names can arrive as the Thai UI tip ("จันทราแตกสลาย · Lv.131–140\\nแมพ PK — …"). Keep the name part only,
    // and learn name -> data-area from the world map buttons so Thai names resolve to the game's area key.
    const learnedAreaNames = new Map([['จันทราแตกสลาย', 'lunar']]);
    const mapNameHead = (value) => String(value || '').split(/[·•|\\n]/)[0].replace(/\\b(?:lv|lvl|level)\\.?\\s*\\d.*$/i, '').replace(/\\s+pk$/i, '').replace(/\\s+/g, ' ').trim().toLocaleLowerCase();
    const learnedAreaKey = (value) => {
      const head = mapNameHead(value);
      if (!head) return '';
      if (learnedAreaNames.has(head)) return learnedAreaNames.get(head);
      try {
        for (const node of document.querySelectorAll('button.world-node[data-area]')) {
          const area = String(node.getAttribute('data-area') || '').trim().toLocaleLowerCase();
          if (!area) continue;
          for (const text of [node.getAttribute('data-tip'), node.getAttribute('aria-label'), node.getAttribute('title'), node.textContent]) {
            const name = mapNameHead(text);
            if (name && !learnedAreaNames.has(name)) learnedAreaNames.set(name, area);
          }
        }
      } catch {}
      return learnedAreaNames.get(head) || '';
    };
    const farmMapDimensions = (mapKey, scene = null) => {
      const aliases = {
        'aurelia forum': 'rome', 'aurelia arena': 'arena', 'training grounds': 'training', 'verdant forest': 'field', 'honeybloom meadow': 'meadow',
        'frostveil pass': 'snow', 'sunscar desert': 'desert', 'mirewillow marsh': 'swamp', 'elderwood forest': 'wildwood', 'sakuramori shrine': 'shrine',
        'crimson dunes': 'dunes', 'frostfang glacier': 'glacier', 'emberfall caldera': 'caldera', 'gloomveil moor': 'moor', 'amethyst hollows': 'crystal',
        'stormcrest peaks': 'tempest', 'sunfallen citadel': 'citadel', 'iron graveyard': 'colony', 'frostbell toyworks': 'toyworks',
        'frostbell chocolate works': 'chocolate', 'starfall ruins': 'starfall', 'drowned sanctum': 'abyss', 'shattered moon': 'lunar', 'crownhold castle': 'castle',
      };
      const rawMapName = String(mapKey || '').trim().toLocaleLowerCase();
      const normalizedMapName = rawMapName.endsWith(' pk') ? rawMapName.slice(0, -3) : rawMapName;
      const resolvedKey = aliases[normalizedMapName] || aliases[mapNameHead(mapKey)] || learnedAreaKey(mapKey) || normalizedMapName;
      if (String(scene?.area || '') === resolvedKey && Number.isFinite(scene?.areaInfo?.width) && scene.areaInfo.width > 0
        && Number.isFinite(scene?.areaInfo?.height) && scene.areaInfo.height > 0) return { width: scene.areaInfo.width, height: scene.areaInfo.height };
      const dimensions = {
        rome: [2840, 2048], arena: [3072, 3072], training: [1920, 1280], field: [3072, 3072], meadow: [3072, 3072],
        snow: [3072, 3072], desert: [3072, 3072], swamp: [3072, 3072], wildwood: [3072, 3072], shrine: [3072, 3072],
        dunes: [3072, 3072], glacier: [3072, 3072], caldera: [3072, 3072], moor: [3072, 3072], crystal: [3072, 3072],
        tempest: [3072, 3072], citadel: [3072, 3072], colony: [3072, 3072], toyworks: [3072, 3072], chocolate: [3072, 3072],
        starfall: [3072, 3072], abyss: [3072, 3072], lunar: [3072, 3072], castle: [4608, 4608],
      }[resolvedKey];
      // Most field maps are 3072px square; an unknown (new or untranslated) map gets that size rather than no minimap click.
      if (!dimensions && resolvedKey) return { width: 3072, height: 3072, guessed: true };
      return dimensions ? { width: dimensions[0], height: dimensions[1] } : null;
    };
    const canonicalFarmMapIdentity = (value) => {
      const aliases = { 'aurelia forum': 'rome', 'aurelia arena': 'arena', 'training grounds': 'training', 'verdant forest': 'field', 'honeybloom meadow': 'meadow',
        'frostveil pass': 'snow', 'sunscar desert': 'desert', 'mirewillow marsh': 'swamp', 'elderwood forest': 'wildwood', 'sakuramori shrine': 'shrine',
        'crimson dunes': 'dunes', 'frostfang glacier': 'glacier', 'emberfall caldera': 'caldera', 'gloomveil moor': 'moor', 'amethyst hollows': 'crystal',
        'stormcrest peaks': 'tempest', 'sunfallen citadel': 'citadel', 'iron graveyard': 'colony', 'frostbell toyworks': 'toyworks',
        'frostbell chocolate works': 'chocolate', 'starfall ruins': 'starfall', 'drowned sanctum': 'abyss', 'shattered moon': 'lunar', 'crownhold castle': 'castle' };
      const normalized = String(value || '').trim().toLocaleLowerCase().replace(/\\s+pk$/, '');
      return aliases[normalized] || aliases[mapNameHead(value)] || learnedAreaKey(value) || normalized;
    };
    // Same map although one side is the area key ("lunar"), another the English name or the Thai tip
    // ("จันทราแตกสลาย · Lv.131–140 …"): compare loosely, then by canonical area key.
    const sameFarmMap = (values, targets) => {
      const norm = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
      const a = values.map(norm).filter(Boolean); const b = targets.map(norm).filter(Boolean);
      if (a.some((value) => b.some((target) => value === target || value.includes(target) || target.includes(value)))) return true;
      const keys = new Set(a.map((value) => canonicalFarmMapIdentity(value)).filter(Boolean));
      return b.some((target) => keys.has(canonicalFarmMapIdentity(target)));
    };
    const farmLocationMatches = (location, mapKey, mapName = '') => sameFarmMap([location.mapKey, location.mapName, location.mapTip], [mapKey, mapName]);
    const minimapZoom = (canvas) => {
      try {
        const saved = String(window.localStorage?.getItem('pixelrpg.minimap-zoom') || '0,0').split(',').map(Number);
        const pair = saved.length >= 2 && saved.slice(0, 2).every((value) => Number.isInteger(value) && value >= 0 && value <= 4) ? saved.slice(0, 2) : [0, 0];
        const expanded = Boolean(canvas.closest('section.minimap')?.classList.contains('expanded'));
        return { pair, index: pair[expanded ? 1 : 0], expanded };
      } catch { return { pair: [0, 0], index: 0, expanded: false }; }
    };
    const readMinimapGeometry = () => {
      const location = readLocation(false);
      const canvas = document.querySelector('#hud #minimap');
      if (!canvas || typeof canvas.toDataURL !== 'function') return { success: false, reason: 'minimap-canvas-unavailable' };
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0) || !(rect.height > 0) || !(canvas.width > 0) || !(canvas.height > 0)) return { success: false, reason: 'minimap-not-visible' };
      if (!location.mapKey) return { success: false, reason: location.error || 'map-unavailable' };
      const scene = window[Symbol.for('lumivara.controller.visualLabGame')]?.()?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      const mapKey = String(location.mapKey || '');
      const dimensions = farmMapDimensions(mapKey, scene);
      const zoom = minimapZoom(canvas);
      const geometry = {
        mapKey, mapName: location.mapName, mapWidth: dimensions?.width || null, mapHeight: dimensions?.height || null,
        canvasWidth: canvas.width, canvasHeight: canvas.height,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, zoom: zoom.pair, zoomIndex: zoom.index, expanded: zoom.expanded,
        playerX: location.x, playerY: location.y,
      };
      const signatureData = { ...geometry };
      if (zoom.index === 0) { delete signatureData.playerX; delete signatureData.playerY; }
      geometry.signature = JSON.stringify(signatureData);
      return { success: true, ...geometry, location, canvas, rect, scene };
    };
    const readMinimapFrame = () => {
      const geometry = readMinimapGeometry();
      if (!geometry.success) return geometry;
      let dataUrl;
      try { dataUrl = geometry.canvas.toDataURL('image/png'); } catch { return { success: false, reason: 'minimap-capture-failed' }; }
      const { canvas: _canvas, rect: _rect, scene: _scene, location: _location, ...publicGeometry } = geometry;
      return { ...publicGeometry, dataUrl, capturedAt: Date.now() };
    };
    const minimapClickGate = (closeWorldMap = false) => {
      const scene = window[Symbol.for('lumivara.controller.visualLabGame')]?.()?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      const hpText = document.getElementById('mm-val-hp')?.textContent?.trim() || '';
      const hp = Number(hpText.match(/^(\\d+(?:\\.\\d+)?)\\s*\\//)?.[1]);
      const world = document.querySelector('#world-window');
      let worldOpen = Boolean(world && !world.hidden && world.getAttribute('aria-hidden') !== 'true' && window.getComputedStyle(world).display !== 'none');
      if (worldOpen && closeWorldMap) {
        const close = document.querySelector('button[data-close="world-window"]');
        if (close && !close.disabled) close.click();
        worldOpen = Boolean(world && !world.hidden && world.getAttribute('aria-hidden') !== 'true' && window.getComputedStyle(world).display !== 'none');
      }
      const modalOpen = [...document.querySelectorAll('[role="dialog"], .modal')].some(isVisible);
      const sitting = Boolean(document.getElementById('mm-btn-mount')?.classList.contains('active'));
      const locked = document.getElementById('auto-lock')?.getAttribute('aria-pressed') === 'true';
      if (scene?.deadUntil || (Number.isFinite(hp) && hp <= 0)) return 'character-dead';
      if (worldOpen) return 'world-map-open';
      if (modalOpen) return 'modal-open';
      if (sitting) return 'character-sitting';
      if (locked) return 'auto-lock-active';
      return '';
    };
    const dispatchMinimapClick = (canvas, rect, xFraction, yFraction) => {
      if (typeof canvas?.onclick !== 'function') return false;
      const clientX = rect.left + xFraction * rect.width;
      const clientY = rect.top + yFraction * rect.height;
      canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX, clientY, button: 0, buttons: 1 }));
      return true;
    };
    const farmMinimapClick = (frame, xFraction, yFraction) => {
      if (!frame || typeof frame.signature !== 'string' || ![xFraction, yFraction].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return { success: false, reason: 'minimap-click-invalid' };
      const fresh = readMinimapGeometry();
      if (!fresh.success || fresh.mapKey !== frame.mapKey || fresh.signature !== frame.signature) return { success: false, reason: 'minimap-frame-stale' };
      if (fresh.zoomIndex > 0 && (!Number.isFinite(fresh.playerX) || !Number.isFinite(fresh.playerY)
        || fresh.playerX !== frame.playerX || fresh.playerY !== frame.playerY)) return { success: false, reason: 'minimap-viewport-moved' };
      const gate = minimapClickGate();
      if (gate) return { success: false, reason: gate };
      const canvas = document.querySelector('#hud #minimap');
      if (!dispatchMinimapClick(canvas, canvas.getBoundingClientRect(), xFraction, yFraction)) return { success: false, reason: 'minimap-click-handler-unavailable' };
      return { success: true, reason: 'minimap-click-dispatched' };
    };
    const farmMinimapTravel = (anchor, current, scene) => {
      const frame = readMinimapGeometry();
      if (!frame.success || frame.zoomIndex !== 0) return { handled: false, reason: 'minimap-full-map-zoom-required' };
      if (!farmLocationMatches(frame.location, anchor.mapKey, anchor.mapName)) return { handled: false, reason: 'minimap-map-mismatch' };
      const dimensions = farmMapDimensions(anchor.mapKey, scene?.area === anchor.mapKey ? scene : null);
      if (!dimensions) return { handled: false, reason: 'minimap-map-dimensions-unavailable' };
      const cellX = Math.floor(Number(anchor.x)); const cellY = Math.floor(Number(anchor.y));
      const worldX = (cellX + 0.5) * 32; const worldY = (cellY + 0.5) * 32;
      if (worldX < 0 || worldY < 0 || worldX >= dimensions.width || worldY >= dimensions.height) return { handled: false, reason: 'farm-anchor-outside-map' };
      if (Math.floor(current.x) === cellX && Math.floor(current.y) === cellY) {
        scene && (scene.destination = null, scene.paths?.delete?.(scene.player));
        farmCanvasDestinationKey = ''; farmCanvasProgressAt = 0; farmCanvasStartPosition = null;
        return { handled: true, success: true, arrived: true, reason: 'farm-arrival-observed' };
      }
      const gate = minimapClickGate(true);
      if (gate) return { handled: true, success: false, reason: gate };
      const destinationKey = String(anchor.mapKey) + '|' + cellX + '|' + cellY;
      const now = Date.now();
      const retryingSameDestination = farmCanvasDestinationKey === destinationKey;
      if (retryingSameDestination && farmCanvasStartPosition
        && (Math.abs(Number(current.x) - farmCanvasStartPosition.x) >= 0.05 || Math.abs(Number(current.y) - farmCanvasStartPosition.y) >= 0.05)) {
        farmCanvasProgressAt = now; farmCanvasRetryCount = 0;
        farmCanvasStartPosition = { x: Number(current.x), y: Number(current.y) };
      }
      if (farmCanvasDestinationKey === destinationKey && now - farmCanvasProgressAt < 2500) {
        return { handled: true, success: true, arrived: false, command: 'minimap-click', reason: 'waiting-for-minimap-movement' };
      }
      if (farmCanvasDestinationKey === destinationKey && farmCanvasRetryCount >= 3) return { handled: true, success: false, reason: 'farm-movement-stalled' };
      const j = Math.round(256 * dimensions.height / dimensions.width);
      const xFraction = worldX / dimensions.width;
      const yFraction = (worldY * 256 / dimensions.width) / j;
      if (![xFraction, yFraction].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return { handled: false, reason: 'minimap-transform-invalid' };
      if (!dispatchMinimapClick(frame.canvas, frame.rect, xFraction, yFraction)) return { handled: true, success: false, reason: 'minimap-click-handler-unavailable' };
      farmCanvasDestinationKey = destinationKey; farmCanvasProgressAt = now; farmCanvasRetryCount = retryingSameDestination ? farmCanvasRetryCount + 1 : 1;
      farmCanvasStartPosition = { x: Number(current.x), y: Number(current.y) };
      return { handled: true, success: true, arrived: false, command: 'minimap-click', reason: 'minimap-move-requested' };
    };
    const isVisible = (element) => {
      if (!element || element.hidden || element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return false;
      try { const style = window.getComputedStyle(element); return style.display !== 'none' && style.visibility !== 'hidden'; } catch { return true; }
    };
    const isScreenSaverActive = () => isVisible(document.getElementById('battery-saver'));
    const readCharacterLifeState = () => {
      const scene = window[Symbol.for('lumivara.controller.visualLabGame')]?.()?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      const hpText = document.getElementById('mm-val-hp')?.textContent?.trim() || '';
      const hpMatch = hpText.match(/^([\\d,]+(?:\\.\\d+)?)\\s*\\//);
      const hp = hpMatch ? Number(hpMatch[1].replace(/,/g, '')) : null;
      const reviveButton = document.getElementById('revive-button');
      const reviveRect = reviveButton?.getBoundingClientRect?.();
      const reviveButtonVisible = Boolean(reviveButton && isVisible(reviveButton) && reviveRect?.width > 0 && reviveRect?.height > 0);
      const reviveHere = document.getElementById('revive-here-button');
      const reviveHereRect = reviveHere?.getBoundingClientRect?.();
      const reviveHereVisible = Boolean(reviveHere && isVisible(reviveHere) && reviveHereRect?.width > 0 && reviveHereRect?.height > 0);
      const sceneDead = Boolean(scene?.deadUntil);
      const deathControlVisible = reviveButtonVisible || reviveHereVisible;
      const lifeState = sceneDead || deathControlVisible || (hp === 0 && reviveButtonVisible) ? 'dead'
        : Number.isFinite(hp) && hp > 0 && !deathControlVisible && !sceneDead ? 'alive' : 'unknown';
      const lifeStateReason = sceneDead ? 'scene-dead-flag' : deathControlVisible ? 'death-control-visible'
        : Number.isFinite(hp) && hp > 0 ? 'positive-hp' : Number.isFinite(hp) ? 'zero-hp-without-town-revive-control' : 'hp-unavailable';
      if (lifeState === 'alive') { townReviveRequestSent = false; townReviveAttempts = 0; }
      return { lifeState, lifeStateReason, hp, hpAvailable: Number.isFinite(hp), sceneDead, reviveButtonVisible, reviveHereVisible,
        reviveButtonEnabled: reviveButtonVisible && !reviveButton.disabled };
    };
    const screenSaverUnlockGeometry = () => {
      if (!isScreenSaverActive()) return { success: true, active: false };
      const slider = document.querySelector('.bs-unlock');
      const knob = slider?.querySelector('.bs-unlock-knob') || slider;
      if (!isVisible(slider) || !isVisible(knob)) return { success: false, reason: 'save-mode-slider-unavailable' };
      const track = slider.getBoundingClientRect(), thumb = knob.getBoundingClientRect();
      if (![track.left, track.right, track.top, track.width, track.height, thumb.left, thumb.width, thumb.height].every(Number.isFinite)
        || track.width <= 0 || track.height <= 0 || thumb.width <= 0 || thumb.height <= 0) return { success: false, reason: 'save-mode-slider-geometry-unavailable' };
      return { success: true, active: true,
        startX: Math.max(track.left, thumb.left + thumb.width / 2),
        endX: track.right - Math.max(thumb.width / 2, 1),
        y: track.top + track.height / 2,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        track: { left: track.left, right: track.right, top: track.top, width: track.width, height: track.height },
        knob: { left: thumb.left, width: thumb.width, height: thumb.height } };
    };
    const manualCharacterStorageKey = 'app-lumivara-manual-character-slot';
    const readManualCharacterCandidate = () => {
      try {
        const saved = JSON.parse(window.sessionStorage?.getItem(manualCharacterStorageKey) || 'null');
        if (!saved || !Number.isSafeInteger(saved.index) || saved.index < 0 || !Number.isFinite(saved.at)
          || Date.now() - saved.at > 120000) {
          window.sessionStorage?.removeItem(manualCharacterStorageKey);
          return null;
        }
        return saved;
      } catch { return null; }
    };
    const clearManualCharacterCandidate = () => {
      try { window.sessionStorage?.removeItem(manualCharacterStorageKey); } catch { /* Storage may be unavailable. */ }
    };
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('click', (event) => {
        if (event.isTrusted !== true) return;
        const target = event.target?.closest?.('button.char-slot[role="option"]');
        if (!target || !isVisible(target) || !isVisible(document.querySelector('.char-slots[role="listbox"]'))) return;
        const index = [...document.querySelectorAll('button.char-slot[role="option"]')].filter(isVisible).indexOf(target);
        if (index < 0 || index >= 50) return;
        try { window.sessionStorage?.setItem(manualCharacterStorageKey, JSON.stringify({ index, at: Date.now() })); } catch { /* Storage may be unavailable. */ }
      }, true);
    }
    const accountEntryState = () => {
      const slots = [...document.querySelectorAll('button.char-slot[role="option"]')].filter(isVisible);
      const selector = document.querySelector('.char-slots[role="listbox"]');
      const selectorVisible = isVisible(selector) && slots.length > 0;
      const characterName = document.getElementById('mm-player-name');
      const characterAvailable = Boolean(characterName?.textContent?.trim());
      const gameReady = Boolean(characterAvailable && isVisible(characterName) && !selectorVisible);
      const startButtons = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')]
        .filter((element) => isVisible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true')
        .filter((element) => {
          const label = String(element.value || element.textContent || element.getAttribute('aria-label') || '').trim().toLocaleLowerCase();
          return label === 'start' || label === 'เริ่มเกม';
        });
      const candidate = readManualCharacterCandidate();
      return { selectorVisible, characterSlots: slots.length, gameReady,
        startVisible: startButtons.length > 0 && !selectorVisible && !gameReady, startButtonCount: startButtons.length,
        manualCharacterIndex: candidate?.index ?? null, manualCharacterCandidateAt: candidate?.at ?? null };
    };
    const packetSenderKey = Symbol.for('lumivara.controller.sendPacket');
    const allowedPackets = new Set([
      'skill:holyguard', 'skill:blessing', 'skill:overthrust',
      'changeClass:acolyte', 'changeClass:merchant', 'changeClass:swordman', 'changeClass:mage',
      'changeClass:archer', 'changeClass:thief', 'changeClass:mamushi', 'changeClass:nekobaku',
      'changeClass:kensei', 'changeClass:ironfist', 'changeClass:king', 'changeClass:sinister',
      'changeClass:harvestknight', 'sit:true', 'sit:false',
      'channel:13:sea',
      'use:divine_scroll', 'use:berserk_potion',
    ]);
    const sendAllowedPacket = (payload) => {
      // World Boss room packets captured from the game client: {"type":"breachEnter"} / {"type":"breachLeave"}.
      const breachPacket = (payload?.type === 'breachEnter' || payload?.type === 'breachLeave') && Object.keys(payload).length === 1;
      const key = breachPacket ? payload.type : payload?.type === 'skill' ? 'skill:' + payload.skill
        : payload?.type === 'changeClass' ? 'changeClass:' + payload.classId
          : payload?.type === 'sit' ? 'sit:' + payload.sit
            : payload?.type === 'channel' ? 'channel:' + payload.channel + ':' + payload.region
              : payload?.type === 'use' && Object.keys(payload).length === 2 ? 'use:' + payload.item : '';
      const channelPacketAllowed = payload?.type === 'channel' && CHANNEL_REGIONS.includes(payload.region)
        && Number.isSafeInteger(payload.channel) && payload.channel >= 1 && payload.channel <= 99
        && Object.keys(payload).length === 3;
      if (!allowedPackets.has(key) && !channelPacketAllowed && !breachPacket) return false;
      const sender = window[packetSenderKey];
      if (typeof sender === 'function') return sender(payload) === true;
      const socket = window[socketKey];
      if (!socket || socket.readyState !== NativeWebSocket.OPEN) return false;
      try { socket.send(JSON.stringify(payload)); return true; } catch { return false; }
    };
    const buffState = () => {
      const slots = [...document.querySelectorAll('button.char-slot[role="option"]')].filter(isVisible);
      const classQuickSlots = [...document.querySelectorAll('button.qc-slot')].filter(isVisible);
      const className = document.getElementById('mm-player-class')?.textContent?.trim() || '';
      const skill = document.querySelector('button.hotbar-slot.slot-4[data-hotbar-index="3"][data-kind="skill"]');
      const cooldown = skill?.querySelector('.mobile-cooldown')?.textContent?.trim()
        || skill?.getAttribute('data-cooldown') || '';
      const button = skill;
      const mount = document.querySelector('#mm-btn-mount');
      const selector = document.querySelector('.char-slots[role="listbox"]');
      const spElement = document.getElementById('mm-val-sp');
      const spText = [spElement?.textContent, spElement?.getAttribute('data-tip'), spElement?.getAttribute('aria-label'), spElement?.getAttribute('title')].join(' ');
      const spMatch = spText.match(/([\\d,]+(?:\\.\\d+)?)\\s*\\/\\s*([\\d,]+(?:\\.\\d+)?)/);
      const party = [...document.querySelectorAll('#party-panel li.party-member')].filter((row) => !row.classList.contains('self'));
      const firstPartyId = party[0]?.querySelector('.party-hp[data-hp]')?.getAttribute('data-hp')
        || party[0]?.querySelector('button[data-follow]')?.getAttribute('data-follow')
        || party[0]?.querySelector('.party-who b')?.textContent?.trim() || null;
      const firstPartyInMap = Boolean(firstPartyId && !party[0].classList.contains('away')
        && /\\bLv\\.?\\s*\\d+/i.test(party[0].querySelector('.party-who small')?.textContent || ''));
      const firstPartyText = party[0] ? [party[0].getAttribute('data-tip'), party[0].querySelector('.party-away')?.textContent, party[0].textContent].filter(Boolean).join('\\n') : '';
      const partyChannelMatch = firstPartyText.match(/(?:\\bPK(?:\\s*[·.-]?\\s*CH)?|[A-Z]{2}[·.-]?CH|\\bCH|ช่องที่)\\s*(\\d+)/i);
      const partyChannel = partyChannelMatch ? Number(partyChannelMatch[1]) : null;
      const partyMapName = partyChannelMatch ? firstPartyText.slice(0, partyChannelMatch.index).replace(/\\s*[—-]\\s*$/, '').split(/\\s*[—-]\\s*/).pop()?.replace(/\\s+/g, ' ').trim() || null : null;
      return {
        location: readLocation(), className, cooldown,
        buffButton: Boolean(button), buffDisabled: button ? button.disabled || button.getAttribute('aria-disabled') === 'true' : null,
        equipmentClose: Boolean(document.querySelector('button[data-close="equipment-window"][aria-label="ปิดอุปกรณ์"]')),
        auto: document.getElementById('auto-play')?.getAttribute('aria-pressed') || null,
        lock: document.getElementById('auto-lock')?.getAttribute('aria-pressed') || null,
        sitting: Boolean(mount?.classList.contains('active')),
        sp: spElement?.textContent?.trim() || '',
        spCurrent: spMatch ? Number(spMatch[1].replace(/,/g, '')) : null,
        characterSlots: slots.length,
        selectorVisible: isVisible(selector) && slots.length > 0,
        gameReady: !isVisible(selector) && Boolean(button),
        classQuickSlots: ['F6', 'F7', 'F8', 'F9'].map((key) => {
          const button = classQuickSlots.find((row) => row.querySelector('kbd')?.textContent?.trim() === key);
          return { key, available: Boolean(button), current: Boolean(button?.classList.contains('is-current')) };
        }),
        selectedCharacterAvailable: Boolean(slots[Number(window.__lumivaraRequestedCharacterIndex || 0)]),
        screenSaver: isScreenSaverActive(),
        partyMembers: party.map((row) => ({ self: false, text: row.textContent?.trim() || '', map: row.querySelector('.party-away')?.textContent?.trim() || '' })),
        firstPartyInMap,
        firstPartyLocation: partyChannelMatch && Number.isSafeInteger(partyChannel) ? {
          mapName: partyMapName, channel: partyChannel, channelType: /\\bPK\\b/i.test(partyChannelMatch[0]) ? 'pk' : 'normal',
        } : null,
      };
    };
    const classLabelFor = (row) => {
      const clone = row.cloneNode(true);
      clone.querySelectorAll('kbd, svg, [aria-hidden="true"]').forEach((node) => node.remove());
      const label = (clone.textContent || '').replace(/(?:เปลี่ยนอาชีพ|เปลี่ยนคลาส|เลือกอาชีพ|change\\s+class|select\\s+class)/giu, '')
        .replace(/\\bF[6-9]\\b/giu, '').replace(/\\s+/g, ' ').trim();
      return label && !/^(?:class|profession|อาชีพ|คลาส)$/iu.test(label) ? label : null;
    };
    const classIdFor = (row) => {
      const classes = new Map([
        ['swordsman', 'swordman'], ['swordman', 'swordman'], ['mage', 'mage'], ['archer', 'archer'],
        ['merchant', 'merchant'], ['thief', 'thief'], ['mamushi', 'mamushi'], ['nekobaku', 'nekobaku'],
        ['kensei', 'kensei'], ['ironfist', 'ironfist'], ['king', 'king'], ['sinister', 'sinister'],
        ['harvestknight', 'harvestknight'], ['priest', 'acolyte'], ['cleric', 'acolyte'], ['acolyte', 'acolyte'],
      ]);
      const candidates = [classLabelFor(row), row.getAttribute('aria-label'), row.getAttribute('title'), row.getAttribute('data-class'), row.getAttribute('data-class-id')];
      const ids = [...new Set(candidates.map((value) => String(value || '').replace(/\\bF[6-9]\\b/gi, '')
        .replace(/\\s+/g, ' ').trim().toLocaleLowerCase()).filter((value) => classes.has(value)).map((value) => classes.get(value)))];
      return { classId: ids.length === 1 ? ids[0] : null, classIdAmbiguous: ids.length > 1 };
    };
    // The game's own walk back to the farm spot (after a revive or a town trip): townTrip in its 'back' phase, or a
    // walkBack note the game has not acted on yet. setAuto(false) in the game throws both away.
    const activeGameScene = () => window[Symbol.for('lumivara.controller.visualLabGame')]?.()?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
    const gameReturnFarm = (scene) => {
      const trip = scene?.townTrip;
      if (trip?.running === true && trip.phase === 'back' && trip.inPlace !== true && trip.farm?.area) return trip.farm;
      const note = scene?.walkBack;
      return note?.farm?.area && (note.left === true || scene.area !== note.farm.area) ? note.farm : null;
    };
    // A class switch makes the server drop the walk, but the game sends each move only once, so the character stands
    // still until the trip times out and Auto then starts on that spot. Send the move again when it stands still, and
    // start the trip again when it was lost right after the switch.
    let returnKeeper = null;
    const stopReturnKeeper = () => { if (returnKeeper) clearTimeout(returnKeeper.timer); returnKeeper = null; };
    const keepGameReturn = (farm, restart) => {
      if (!farm) return false;
      stopReturnKeeper();
      const keeper = { farm: { ...farm }, startedAt: Date.now(), last: null, movedAt: Date.now(), restarts: 0, timer: null };
      returnKeeper = keeper;
      const check = () => {
        const scene = activeGameScene();
        const now = Date.now();
        if (now - keeper.startedAt > 10 * 60 * 1000) return false;
        if (!scene) return true; // changing maps
        if (scene.deadUntil) return false; // the game starts a new return after the next revive
        const here = { area: scene.area, x: scene.player.x, y: scene.player.y };
        if (!keeper.last || keeper.last.area !== here.area || Math.hypot(here.x - keeper.last.x, here.y - keeper.last.y) >= 4) { keeper.last = here; keeper.movedAt = now; }
        if (gameReturnFarm(scene)) {
          if ((scene.destination || scene.portalPending) && now - keeper.movedAt >= 1500) { scene.networkCommand = ''; keeper.movedAt = now; }
          return true;
        }
        if (here.area === keeper.farm.area && Math.hypot(here.x - keeper.farm.x, here.y - keeper.farm.y) <= 48) return false; // arrived
        // Lost for another reason (long after the switch, Auto switched off by the player, farm mode walking): leave it alone.
        // Lost right after the switch, or the game gave up on time (60 s on the farm map, 6 min between maps).
        const clock = scene.time?.now;
        const limits = [scene.townTrip?.deadline, scene.townTrip?.walkUntil].filter((value) => Number.isFinite(value) && value > 0);
        const gaveUp = Number.isFinite(clock) && limits.some((value) => clock >= value);
        if (!restart || (now - keeper.startedAt > 15000 && !gaveUp) || keeper.restarts >= 3 || !autoPolicyEnabled) return false;
        if (scene.autoPlay !== true) return true; // Auto comes back first, as in the game's own order
        const trip = scene.townTrip;
        if (trip?.running === true) return false;
        if (typeof trip?.comeBack !== 'function' || typeof scene.tripHost !== 'function' || !Number.isFinite(scene.time?.now)) return false;
        keeper.restarts += 1;
        return trip.comeBack(scene.tripHost(), { ...keeper.farm }, scene.time.now, 'revive') === true;
      };
      const loop = () => {
        if (returnKeeper !== keeper) return;
        let again = false;
        try { again = check(); } catch {}
        if (again) keeper.timer = setTimeout(loop, 500); else returnKeeper = null;
      };
      keeper.timer = setTimeout(loop, 500);
      return true;
    };
    // A walk the app started itself (world map or minimap click) stops the same way at a class switch, but it is not a
    // game return: only send its move again while it stands still. Auto fighting is left alone.
    let walkKeeper = null;
    const plainWalkActive = (scene) => Boolean(scene?.player && !scene.deadUntil && !gameReturnFarm(scene)
      && (scene.portalPending || scene.worldTravel?.target || (scene.destination && scene.autoPlay !== true)));
    const keepPlainWalk = (active) => {
      if (walkKeeper) clearTimeout(walkKeeper.timer);
      walkKeeper = null;
      if (!active) return false;
      const keeper = { startedAt: Date.now(), last: null, movedAt: Date.now(), activeAt: Date.now(), timer: null };
      walkKeeper = keeper;
      const loop = () => {
        if (walkKeeper !== keeper) return;
        const now = Date.now();
        const scene = activeGameScene();
        if (scene) {
          const here = { area: scene.area, x: scene.player.x, y: scene.player.y };
          if (!keeper.last || keeper.last.area !== here.area || Math.hypot(here.x - keeper.last.x, here.y - keeper.last.y) >= 4) { keeper.last = here; keeper.movedAt = now; }
          if (plainWalkActive(scene)) {
            keeper.activeAt = now;
            if ((scene.destination || scene.portalPending) && !scene.target && now - keeper.movedAt >= 1500) { scene.networkCommand = ''; keeper.movedAt = now; }
          }
        }
        if (now - keeper.startedAt > 10 * 60 * 1000 || (scene && now - keeper.activeAt > 3000)) { walkKeeper = null; return; }
        keeper.timer = setTimeout(loop, 500);
      };
      keeper.timer = setTimeout(loop, 500);
      return true;
    };
    // Is the character inside the farm area the app asks about (map + point + radius in cells)?
    const readFarmArea = (area) => {
      if (!area || !Number.isFinite(area.x) || !Number.isFinite(area.y) || !Number.isFinite(area.cells)) return null;
      const scene = activeGameScene();
      const location = readLocation();
      // The scene knows the place in Save Mode too, when the minimap text can be old. One cell is 32 px.
      const inScene = Boolean(scene?.area) && Number.isFinite(scene.player.x) && Number.isFinite(scene.player.y);
      const x = inScene ? scene.player.x / 32 : Number(location.x ?? NaN); const y = inScene ? scene.player.y / 32 : Number(location.y ?? NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      const onMap = (inScene && sameFarmMap([scene.area], [area.mapKey, area.mapName])) || (!isScreenSaverActive() && farmLocationMatches(location, area.mapKey, area.mapName));
      return { onMap, inside: onMap && Math.hypot(x - area.x, y - area.y) <= area.cells, map: String((inScene && scene.area) || location.mapKey || ''), x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
    };
    // The last death and where the character farmed then, until it is back there. Watched here because the app only looks
    // every few seconds and Auto can revive sooner. The game's own note (fellAt) wins: it keeps the farm spot through a
    // second death on the way.
    let lastDeath = null;
    let deathSerial = 0;
    let deathWatchDead = false;
    let deathSpotSince = 0;
    const DEATH_SPOT_CELLS = 10;
    const watchDeath = () => {
      const scene = activeGameScene();
      if (!scene?.area || !Number.isFinite(scene.player.x) || !Number.isFinite(scene.player.y)) return;
      const dead = Boolean(scene.deadUntil);
      const now = Date.now();
      if (lastDeath && !dead && now - lastDeath.at > 12 * 60 * 1000) lastDeath = null; // gone somewhere else on purpose
      if (dead) {
        if (!deathWatchDead) {
          const farm = lastDeath?.farm || { area: scene.area, x: scene.player.x, y: scene.player.y };
          lastDeath = { id: now + ':' + (deathSerial += 1), at: now, farm };
        }
        const noted = scene.autoReviveFellAt ? scene.fellAt : null;
        if (noted?.area && Number.isFinite(noted.x) && Number.isFinite(noted.y)) lastDeath.farm = { area: noted.area, x: noted.x, y: noted.y };
        deathSpotSince = 0;
      } else if (lastDeath) {
        const back = scene.area === lastDeath.farm.area && Math.hypot(scene.player.x - lastDeath.farm.x, scene.player.y - lastDeath.farm.y) <= DEATH_SPOT_CELLS * 32;
        if (!back) deathSpotSince = 0;
        else if (!deathSpotSince) deathSpotSince = now;
        else if (now - deathSpotSince >= 3000) { lastDeath = null; deathSpotSince = 0; }
      }
      deathWatchDead = dead;
    };
    if (typeof setInterval === 'function') setInterval(() => { try { watchDeath(); } catch {} }, 500);
    const readLastDeath = (area) => {
      if (!lastDeath) return null;
      const farm = lastDeath.farm;
      const scene = activeGameScene();
      const readable = Boolean(scene?.area) && Number.isFinite(scene.player.x) && Number.isFinite(scene.player.y);
      const onMap = readable && scene.area === farm.area;
      return { id: lastDeath.id, onFarmMap: Boolean(area) && sameFarmMap([farm.area], [area.mapKey, area.mapName]),
        spot: readable ? { onMap, inside: onMap && Math.hypot(scene.player.x - farm.x, scene.player.y - farm.y) <= DEATH_SPOT_CELLS * 32,
          map: String(scene.area), x: Math.round(scene.player.x / 3.2) / 10, y: Math.round(scene.player.y / 3.2) / 10 } : null };
    };
    const pkState = () => {
      const pkPacketClasses = new Set(['swordman', 'mage', 'archer', 'acolyte', 'merchant', 'thief', 'mamushi', 'nekobaku', 'kensei', 'ironfist', 'king', 'sinister', 'harvestknight']);
      const jobs = [...document.querySelectorAll('#job-menu .job-opt[role="option"][data-id]')].map((row) => ({
        classId: row.getAttribute('data-id') || '', label: row.getAttribute('aria-label') || row.getAttribute('data-tip') || row.textContent?.trim() || '',
        current: row.classList.contains('is-current'), locked: row.classList.contains('is-locked') || row.classList.contains('is-unpaid') || row.classList.contains('is-soon'),
        disabled: row.disabled === true, soon: row.classList.contains('is-soon'),
      })).filter((row) => row.classId && pkPacketClasses.has(row.classId) && !row.locked && !row.soon && (!row.disabled || row.current));
      const foeHpPercent = (row) => {
    // HP of a nearby-player card. The card's background is its HP bar (user 2026-12-16); exact markup unconfirmed,
    // so try: data-hp, a --hp style variable, a child bar with an inline % width.
    const pct = (text) => { const m = String(text || '').match(/(-?\\d+(?:\\.\\d+)?)\\s*%/); return m ? Number(m[1]) : null; };
    const attr = row.getAttribute('data-hp') ?? row.getAttribute('data-hp-pct');
    if (attr !== null && attr !== '' && Number.isFinite(Number(attr))) { const v = Number(attr); return v <= 1 && String(attr).includes('.') ? v * 100 : v; }
    for (const name of ['--hp', '--hp-pct', '--pct', '--fill']) { const v = row.style.getPropertyValue(name); if (v) { const p = pct(v); if (p !== null) return p; const n = Number(v); if (Number.isFinite(n)) return n <= 1 ? n * 100 : n; } }
    // Confirmed markup (2026-12-16): <span class="foe-hp"><i style="width:0%"></i></span>
    const bar = row.querySelector('.foe-hp > i, [class*="hp"] [style*="width"], [class*="hp"][style*="width"], [class*="bar"][style*="width"], [class*="fill"][style*="width"]');
    if (bar) { const p = pct(bar.style.width); if (p !== null) return p; }
    // (Gradient backgrounds are not parsed yet: stop positions are ambiguous without the real markup.)
    return null;
  };
      // A card whose HP bar is empty counts as not in range.
      const foes = [...document.querySelectorAll('#foe-panel .foe-list .foe-row')].slice(0, 100).map((row) => ({
        id: row.getAttribute('data-id') || '', name: row.querySelector('.foe-who b')?.textContent?.trim() || '', hp: foeHpPercent(row)
      })).filter((row) => row.id && row.name && !(row.hp !== null && row.hp <= 0));
      const rawSlots = [...document.querySelectorAll('button.qc-slot')].map((row) => ({
        key: row.querySelector('kbd')?.textContent?.trim() || '',
        label: row.getAttribute('aria-label') || row.getAttribute('title') || row.textContent?.replace(/F[6-9]/g, '').trim() || '',
        classLabel: classLabelFor(row), ...classIdFor(row),
        current: row.classList.contains('is-current'), visible: isVisible(row)
      })).filter((row) => /^F[6-9]$/.test(row.key));
      const slots = [...document.querySelectorAll('button.qc-slot')].filter(isVisible).map((row) => ({
        key: row.querySelector('kbd')?.textContent?.trim() || '', label: row.getAttribute('aria-label') || row.getAttribute('title') || row.textContent?.replace(/F[6-9]/g, '').trim() || '',
        current: row.classList.contains('is-current')
      })).filter((row) => /^F[6-9]$/.test(row.key));
      const life = readCharacterLifeState();
      const shownThroughAncestors = (element) => {
        if (!element) return false;
        for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (node.hidden || node.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden') return false;
        }
        return true;
      };
      const selector = document.querySelector('.char-slots[role="listbox"]');
      const selectorVisible = shownThroughAncestors(selector)
        && [...selector.querySelectorAll('button.char-slot[role="option"]')].some(shownThroughAncestors);
      const characterName = document.getElementById('mm-player-name')?.textContent?.trim() || '';
      const currentClassName = document.getElementById('mm-player-class')?.textContent?.trim() || '';
      // While Save Mode covers the game, the HUD (#mm-player-class) is not refreshed and can show
      // the class from before Save Mode. Try the Save Mode card instead; otherwise mark the class
      // reading as unreliable so the controller does not skip a switch based on stale text.
      const saverActive = isScreenSaverActive();
      const saverText = saverActive ? (document.querySelector('#battery-saver .bs-name')?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80) : '';
      const saverClassId = (() => {
        if (!saverText) return '';
        const labels = [['harvest knight', 'harvestknight'], ['harvestknight', 'harvestknight'], ['iron fist', 'ironfist'], ['ironfist', 'ironfist'],
          ['the king', 'king'], ['swordsman', 'swordman'], ['swordman', 'swordman'], ['mage', 'mage'], ['archer', 'archer'], ['merchant', 'merchant'],
          ['thief', 'thief'], ['mamushi', 'mamushi'], ['nekobaku', 'nekobaku'], ['kensei', 'kensei'], ['sinister', 'sinister'],
          ['priest', 'acolyte'], ['cleric', 'acolyte'], ['acolyte', 'acolyte'], ['king', 'king']];
        const tail = saverText.split(/[·|]/).slice(1).join(' ').toLocaleLowerCase();
        const found = labels.find(([label]) => new RegExp('(^|[^a-z])' + label + '([^a-z]|$)').test(tail));
        return found ? found[1] : '';
      })();
      const readyReason = life.lifeState === 'dead' ? 'character-dead'
        : selectorVisible ? 'character-selector-visible'
          : !characterName && !currentClassName && !jobs.length ? 'game-context-unavailable' : '';
      return { foes, targetFrame: readTargetFrame(), slots, rawSlots, jobs, jobMenuPresent: Boolean(document.querySelector('#job-menu')), characterName, classId: document.querySelector('#job-menu .job-opt.is-current[data-id]')?.getAttribute('data-id') || '', className: currentClassName,
        ready: !readyReason, readyReason, lifeState: life.lifeState, lifeStateReason: life.lifeStateReason, gameReturning: Boolean(gameReturnFarm(activeGameScene())),
        selectorVisible, screenSaver: saverActive, saverText, saverClassId,
        classReliable: !saverActive || Boolean(saverClassId),
        socketState: (() => { const socket = window[socketKey]; return !socket ? 'none' : ['connecting', 'open', 'closing', 'closed'][socket.readyState] || String(socket.readyState); })(),
        packetSender: typeof window[packetSenderKey] === 'function', ...(() => {
          // Shared with the early socket bridge through a symbol (different script scope).
          const self = window[Symbol.for('lumivara.controller.selfStatus')] || { guardUntil: 0, guardId: '', outlawUntil: 0, ids: [], at: 0 };
          const fresh = self.at > 0; // statuses only come when they change; 'until' decides expiry
          // Outlaw also shows as a chip in #status-bar (user 2026-12-16): match "outlaw" / "out law" in its text, tooltip, image alt/src or class.
          const outlawChips = [...(document.getElementById('status-bar')?.querySelectorAll('.status-chip') || [])].filter((chip) => !chip.classList.contains('expired'))
            .map((chip) => [chip.textContent, chip.getAttribute('title'), chip.getAttribute('aria-label'), chip.className, chip.querySelector('img')?.getAttribute('alt'), chip.querySelector('img')?.getAttribute('src'), chip.querySelector('img')?.getAttribute('title')].map((value) => String(value || '')).join(' '))
            .filter((text) => /out[ _-]?law/i.test(text));
          return { pkGuardActive: fresh && self.guardUntil > Date.now(), pkGuardUntil: fresh ? self.guardUntil : 0, pkGuardId: fresh ? self.guardId : '',
            outlawActive: (fresh && self.outlawUntil > Date.now()) || outlawChips.length > 0, outlawFromStatusBar: outlawChips.length > 0,
            outlawChipText: outlawChips.join(' | ').replace(/\\s+/g, ' ').trim().slice(0, 160),
            selfStatusesFresh: fresh, selfStatusIds: fresh ? [...self.ids] : [] };
        })() };
    };
    const clickBuffControl = (name, index = 0, policyAuthorized = false) => {
      if (name === 'auto-play' && !policyAuthorized) return false;
      let target = null;
      if (name === 'class-slot') target = [...document.querySelectorAll('button.qc-slot')].filter((button) => !button.hidden && button.getAttribute('aria-hidden') !== 'true').find((button) => button.querySelector('kbd')?.textContent?.trim() === ['F6','F7','F8','F9'][index]);
      if (name === 'buff') target = document.querySelector('button.hotbar-slot.slot-4[data-hotbar-index="3"][data-kind="skill"]');
      if (name === 'equipment-close') target = document.querySelector('button[data-close="equipment-window"][aria-label="ปิดอุปกรณ์"]');
      if (name === 'character-selector') target = document.querySelector('button.cs-manage') || [...document.querySelectorAll('button')].find((button) => /เลือกตัวละคร/i.test(button.textContent || '')) || document.querySelector('#switch-character');
      if (name === 'character-slot') target = [...document.querySelectorAll('button.char-slot[role="option"]')].filter((row) => !row.hidden)[index];
      if (name === 'screen-saver') target = document.getElementById('hud-battery-saver');
      if (name === 'auto-play' || name === 'auto-lock') target = document.getElementById(name);
      if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return false;
      if (name === 'auto-play' || name === 'auto-lock' || name === 'screen-saver') {
        const options = { bubbles: true, cancelable: true, view: window };
        if (typeof PointerEvent === 'function') target.dispatchEvent(new PointerEvent('pointerdown', options));
        target.dispatchEvent(new MouseEvent('mousedown', options));
        if (typeof PointerEvent === 'function') target.dispatchEvent(new PointerEvent('pointerup', options));
        target.dispatchEvent(new MouseEvent('mouseup', options));
        target.dispatchEvent(new MouseEvent('click', options));
      } else target.click();
      return true;
    };
    const selectBuffChannel = async (channel, channelType) => {
      const epoch = buffActionEpoch;
      const current = readLocation();
      if (current.channel === channel && current.channelType === channelType) return true;
      if (channel === 13 && channelType === 'normal' && sendAllowedPacket({ type: 'channel', channel: 13, region: 'sea' })) {
        // Continue to readback below; send success alone is not convergence.
      } else {
        const opener = document.querySelector('#minimap-channel .channel-badge');
        if (!opener) return false;
        if (epoch !== buffActionEpoch) return false;
        opener.click();
        const deadline = Date.now() + 15000;
        let candidate = null;
        while (Date.now() < deadline && !candidate && epoch === buffActionEpoch) {
          candidate = [...document.querySelectorAll('.channel-grid .channel-cell')].find((button) => {
            const number = Number(button.querySelector('.channel-num')?.textContent?.trim());
            return number === channel && button.classList.contains('channel-pk') === (channelType === 'pk')
              && !button.hidden && !button.disabled;
          });
          if (!candidate) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!candidate || epoch !== buffActionEpoch) return false;
        candidate.click();
      }
      const deadline = Date.now() + 15000;
      let stable = 0;
      while (Date.now() < deadline) {
        if (epoch !== buffActionEpoch) return false;
        const point = readLocation();
        stable = point.channel === channel && point.channelType === channelType ? stable + 1 : 0;
        if (stable >= 3) return true;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return false;
    };
    const followFirstPartyChannel = async () => {
      const epoch = buffActionEpoch;
      const current = readLocation();
      const member = [...document.querySelectorAll('#party-panel li.party-member')].find((row) => !row.classList.contains('self'));
      if (!member) return false;
      const data = [member.getAttribute('data-tip'), member.querySelector('.party-away')?.textContent, member.textContent].filter(Boolean).join(' ');
      const match = data.match(/(?:\bPK(?:\s*[·.-]?\s*CH)?|[A-Z]{2}[·.-]?CH|\bCH|ช่องที่)\s*(\d+)/i);
      const channel = match ? Number(match[1]) : null;
      const before = match ? data.slice(0, match.index) : '';
      const mapName = before.replace(/\s*[—-]\s*$/, '').split(/\s*[—-]\s*/).pop()?.replace(/\s+/g, ' ').trim() || '';
      const channelType = match && /\bPK\b/i.test(match[0]) ? 'pk' : 'normal';
      if (!mapName || !Number.isSafeInteger(channel) || channel < 1
        || mapName.toLocaleLowerCase() !== String(current.mapName || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase()) return false;
      if (current.channel === channel && current.channelType === channelType) return true;
      const button = member.querySelector('button.party-goto[data-goto]') || member.querySelector('button[data-goto], button.party-goto, [data-goto]');
      if (!button || !button.getAttribute('data-goto') || button.hidden || button.disabled) return false;
      if (epoch !== buffActionEpoch) return false;
      button.click();
      const deadline = Date.now() + 15000; let stable = 0;
      while (Date.now() < deadline) {
        const point = readLocation();
        stable = point.channel === channel && point.channelType === channelType ? stable + 1 : 0;
        if (stable >= 3) return true;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return false;
    };
    const unlockScreenSaver = async () => {
      const epoch = buffActionEpoch;
      const slider = document.querySelector('.bs-unlock');
      if (!slider) return false;
      const knob = slider.querySelector('.bs-unlock-knob') || slider;
      const a = slider.getBoundingClientRect(); const b = knob.getBoundingClientRect();
      if (a.width <= 0 || a.height <= 0) return false;
      const y = a.top + a.height / 2; const startX = Math.max(a.left, b.left + b.width / 2);
      const endX = a.right - Math.max(b.width / 2, 1);
      const dispatch = (type, target, x) => {
        const options = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: type.endsWith('up') || type === 'mouseup' ? 0 : 1, pointerId: 1, pointerType: 'mouse' };
        if (type.startsWith('pointer') && typeof PointerEvent === 'function') target.dispatchEvent(new PointerEvent(type, options));
        else target.dispatchEvent(new MouseEvent(type, options));
      };
      if (epoch !== buffActionEpoch) return false;
      dispatch('pointerdown', knob, startX); dispatch('mousedown', knob, startX);
      await new Promise((resolve) => setTimeout(resolve, 150));
      for (let step = 1; step <= 8; step += 1) {
        if (epoch !== buffActionEpoch) return false;
        const x = startX + (endX - startX) * step / 8;
        dispatch('pointermove', knob, x); dispatch('mousemove', knob, x);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (epoch !== buffActionEpoch) return false;
      dispatch('pointerup', knob, endX); dispatch('mouseup', knob, endX);
      return true;
    };
    const releaseWalkKeys = () => {
      const dispatch = (type, key) => {
        const options = { key: key.toLowerCase(), code: 'Key' + key, bubbles: true, cancelable: true, repeat: false };
        document.dispatchEvent(new KeyboardEvent(type, options)); window.dispatchEvent(new KeyboardEvent(type, options));
      };
      walkKeys.forEach((key) => dispatch('keyup', key)); walkKeys.clear();
    };
    const dispatchFarmWalkKey = (type, key) => {
      const options = { key: key.toLowerCase(), code: 'Key' + key, bubbles: true, cancelable: true, repeat: false };
      document.dispatchEvent(new KeyboardEvent(type, options)); window.dispatchEvent(new KeyboardEvent(type, options));
    };
    const releaseFarmWalkKeys = () => {
      if (farmWalkTimer !== null) { clearTimeout(farmWalkTimer); farmWalkTimer = null; }
      farmWalkLeaseAt = 0; farmWalkAnchorKey = ''; farmWalkLastCoordinate = null; farmWalkProgressAt = 0; farmWalkStalledUntil = 0;
      farmWalkKeys.forEach((key) => dispatchFarmWalkKey('keyup', key)); farmWalkKeys.clear();
    };
    const farmWalkTick = () => {
      farmWalkTimer = null;
      if (!farmWalkAnchorKey || Date.now() - farmWalkLeaseAt > 1600) { releaseFarmWalkKeys(); return; }
      const anchor = farmWalkAnchorKey.split('|');
      const current = readLocation(false);
      const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
      const matchesMap = [current.mapKey, current.mapName, current.mapTip].map(normalize).some((value) => value && [anchor[0], anchor[1]].map(normalize).some((target) => target && (value === target || value.includes(target) || target.includes(value))));
      if (!matchesMap || ![current.x, current.y].every(Number.isFinite)) { releaseFarmWalkKeys(); return; }
      const x = Number(anchor[2]); const y = Number(anchor[3]); const tolerance = Number(anchor[4]);
      let desiredKey = '';
      if (x - current.x > tolerance) desiredKey = 'D';
      else if (current.x - x > tolerance) desiredKey = 'A';
      else if (y - current.y > tolerance) desiredKey = 'S';
      else if (current.y - y > tolerance) desiredKey = 'W';
      if (!desiredKey) { releaseFarmWalkKeys(); return; }
      const axis = desiredKey === 'D' || desiredKey === 'A' ? 'x' : 'y';
      if (farmWalkKeys.size && !farmWalkKeys.has(desiredKey)) {
        farmWalkKeys.forEach((key) => { dispatchFarmWalkKey('keyup', key); farmWalkKeys.delete(key); });
      }
      if (!farmWalkKeys.has(desiredKey)) {
        if (Date.now() < farmWalkStalledUntil) return;
        dispatchFarmWalkKey('keydown', desiredKey); farmWalkKeys.add(desiredKey);
        farmWalkLastCoordinate = current[axis]; farmWalkProgressAt = Date.now();
      } else {
        const direction = desiredKey === 'D' || desiredKey === 'S' ? 1 : -1;
        if ((current[axis] - farmWalkLastCoordinate) * direction > 0.05) {
          farmWalkLastCoordinate = current[axis]; farmWalkProgressAt = Date.now();
        } else if (Date.now() - farmWalkProgressAt >= 1200) {
          farmWalkKeys.forEach((key) => { dispatchFarmWalkKey('keyup', key); farmWalkKeys.delete(key); });
          farmWalkLastCoordinate = null; farmWalkProgressAt = 0; farmWalkStalledUntil = Date.now() + 1200;
          return;
        }
      }
      farmWalkTimer = setTimeout(farmWalkTick, 100);
    };
    const startFarmLocalWalk = (anchor, current) => {
      const key = [anchor.mapKey, anchor.mapName || '', Number(anchor.x), Number(anchor.y), Number(anchor.tolerance ?? 3)].join('|');
      if (farmWalkAnchorKey && farmWalkAnchorKey !== key) releaseFarmWalkKeys();
      farmWalkAnchorKey = key; farmWalkLeaseAt = Date.now();
      if (Date.now() < farmWalkStalledUntil) return { success: true, arrived: false, reason: 'farm-walk-waiting-for-progress' };
      if (farmWalkTimer === null) farmWalkTick();
      const arrived = farmWalkAnchorKey === '';
      return { success: true, arrived, reason: arrived ? 'at-farm-anchor' : 'walking-to-farm-anchor', x: current.x, y: current.y };
    };
    const travelToFarmAnchor = async (anchor, isAutoFarm = false) => {
      const epoch = buffActionEpoch;
      const heldKeys = isAutoFarm ? farmWalkKeys : walkKeys;
      const releaseKeys = isAutoFarm ? releaseFarmWalkKeys : releaseWalkKeys;
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim().toLocaleLowerCase();
      const current = readLocation();
      const matchesMap = (point) => sameFarmMap([point.mapKey, point.mapTip, point.mapName], [anchor.mapKey, anchor.mapName]);
      if (!matchesMap(current)) {
        if (epoch !== buffActionEpoch) return { success: false, reason: 'cancelled' };
        if (pendingMapKey === normalize(anchor.mapKey || anchor.mapName)) return { success: true, reason: 'waiting-for-target-map', moving: true };
        releaseKeys(); walkProgressPosition = null; walkProgressCheckedAt = 0;
        releaseFarmWalkKeys(); farmDestinationKey = ''; farmDestinationSentAt = 0; farmDestinationProgressAt = 0; farmDestinationLastPosition = null; farmDestinationRetryCount = 0;
        farmCanvasDestinationKey = ''; farmCanvasProgressAt = 0; farmCanvasStartPosition = null; farmCanvasRetryCount = 0; farmTravelReadyMapKey = '';
        const worldButton = document.querySelector('button[data-toggle="world-window"]');
        if (!worldButton) return { success: false, reason: 'world-map-button-unavailable' };
        if (worldButton.getAttribute('aria-expanded') !== 'true') worldButton.click();
        const normNode = (value) => String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[–—−]/g, '-').replace(/[^\\p{L}\\p{N}]+/gu, ' ').replace(/\\s+/g, ' ').trim();
        const deadline = Date.now() + 10000;
        let target = null;
        while (Date.now() < deadline && !target && epoch === buffActionEpoch) {
          const nodes = [...document.querySelectorAll('#wm-map button.world-node[data-area]')];
          const mapHead = (value) => normNode(String(value || '').split(/[·•|]/)[0].replace(/\\b(?:lv|lvl|level)\\.?\\s*\\d.*$/i, ''));
          const wantedKeys = [anchor.mapKey, anchor.mapName].map(mapHead).filter(Boolean);
          let canonicalWanted = '';
          try { canonicalWanted = typeof canonicalFarmMapIdentity === 'function' ? normNode(canonicalFarmMapIdentity(anchor.mapKey || anchor.mapName)) : ''; } catch {}
          if (canonicalWanted) wantedKeys.push(canonicalWanted);
          const byArea = nodes.filter((node) => wantedKeys.includes(normNode(node.getAttribute('data-area'))));
          if (byArea.length === 1) target = byArea[0];
          else {
            const named = [];
            for (const node of nodes) {
              const texts = [node.textContent, node.getAttribute('aria-label'), node.getAttribute('title'), node.getAttribute('data-tip'), node.getAttribute('data-name')].filter(Boolean).map(mapHead).filter(Boolean);
              let score = 0;
              for (const text of texts) for (const wanted of wantedKeys) {
                if (text === wanted) score = Math.max(score, 3);
                else if (text.includes(wanted) || wanted.includes(text)) score = Math.max(score, 2 - Math.min(1, Math.abs(text.length - wanted.length) / 100));
              }
              if (score > 0) named.push({ node, score });
            }
            named.sort((a, b) => b.score - a.score);
            if (named.length === 1 || (named.length > 1 && named[0].score > named[1].score)) target = named[0].node;
            else if (byArea.length) target = byArea[0];
          }
          if (!target) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (epoch !== buffActionEpoch) return { success: false, reason: 'cancelled' };
        if (!target || target.disabled || target.hidden) return { success: false, reason: 'target-map-unavailable' };
        target.click(); await new Promise((resolve) => setTimeout(resolve, 250));
        if (epoch !== buffActionEpoch) return { success: false, reason: 'cancelled' };
        target.click(); releaseKeys();
        walkProgressPosition = null; walkProgressCheckedAt = 0;
        pendingMapKey = normalize(anchor.mapKey || anchor.mapName);
        return { success: true, reason: 'map-selection-sent', moving: true };
      }
      pendingMapKey = '';
      if (farmTravelReadyMapKey !== normalize(anchor.mapKey)) {
        releaseFarmWalkKeys(); farmDestinationKey = ''; farmDestinationSentAt = 0; farmDestinationProgressAt = 0; farmDestinationLastPosition = null; farmDestinationRetryCount = 0;
        farmCanvasDestinationKey = ''; farmCanvasProgressAt = 0; farmCanvasStartPosition = null; farmCanvasRetryCount = 0;
        farmTravelReadyMapKey = normalize(anchor.mapKey);
      }
      if (!Number.isFinite(Number(current.x)) || !Number.isFinite(Number(current.y))) {
        releaseKeys();
        return { success: true, arrived: false, reason: 'coordinates-unavailable' };
      }
      const x = Number(anchor.x); const y = Number(anchor.y); const tolerance = Number(anchor.tolerance);
      if (epoch !== buffActionEpoch) return { success: false, reason: 'cancelled' };
      if (![x, y, tolerance].every(Number.isFinite)) return { success: false, reason: 'invalid-farm-anchor' };
      if (isAutoFarm) {
        const minimapTravel = farmMinimapTravel(anchor, current, null);
        if (minimapTravel.handled) return minimapTravel;
        return startFarmLocalWalk({ ...anchor, x, y, tolerance }, current);
      }
      const keys = [];
      if (x - current.x > tolerance) keys.push('D'); if (current.x - x > tolerance) keys.push('A');
      if (y - current.y > tolerance) keys.push('S'); if (current.y - y > tolerance) keys.push('W');
      const dispatch = (type, key) => {
        const options = { key: key.toLowerCase(), code: 'Key' + key, bubbles: true, cancelable: true, repeat: false };
        document.dispatchEvent(new KeyboardEvent(type, options)); window.dispatchEvent(new KeyboardEvent(type, options));
      };
      for (const key of [...heldKeys]) if (!keys.includes(key)) { dispatch('keyup', key); heldKeys.delete(key); }
      for (const key of keys) if (!heldKeys.has(key)) { dispatch('keydown', key); heldKeys.add(key); }
      if (!keys.length) { releaseKeys(); walkProgressPosition = null; walkProgressCheckedAt = 0; return { success: true, arrived: true, reason: 'at-farm-anchor' }; }
      const now = Date.now();
      if (!walkProgressPosition || now - walkProgressCheckedAt >= 5000) {
        if (walkProgressPosition && Math.abs(current.x - walkProgressPosition.x) <= 5 && Math.abs(current.y - walkProgressPosition.y) <= 5) {
          releaseKeys();
          walkProgressPosition = { x: current.x, y: current.y };
          walkProgressCheckedAt = now;
          return { success: true, arrived: false, stuckRestarted: true, reason: 'movement-stuck-restarted' };
        }
        walkProgressPosition = { x: current.x, y: current.y };
        walkProgressCheckedAt = now;
      }
      return { success: true, arrived: false, reason: 'walking-to-farm-anchor' };
    };
    const sceneMovementState = (scene) => {
      const path = scene?.paths?.get?.(scene.player);
      const pathActive = Array.isArray(path) ? path.length > 0 : Number.isFinite(path?.size) ? path.size > 0 : false;
      const active = Boolean(scene && (scene.destination || pathActive));
      const mapKey = String(scene?.area || '');
      const x = scene?.player?.x; const y = scene?.player?.y;
      const hasPosition = Number.isFinite(x) && Number.isFinite(y);
      const sameOwner = sceneMovementTracker.scene === scene && sceneMovementTracker.player === scene?.player && sceneMovementTracker.mapKey === mapKey;
      if (!active) {
        Object.assign(sceneMovementTracker, { scene, player: scene?.player || null, mapKey, position: hasPosition ? { x, y } : null, startedAt: 0, progressAt: 0, active: false });
        return { active: false, stalled: false };
      }
      const now = Date.now();
      if (!sameOwner || !sceneMovementTracker.active) {
        Object.assign(sceneMovementTracker, { scene, player: scene.player, mapKey, position: hasPosition ? { x, y } : null, startedAt: now, progressAt: now, active: true });
      } else if (hasPosition && (!sceneMovementTracker.position || Math.hypot(x - sceneMovementTracker.position.x, y - sceneMovementTracker.position.y) >= 1)) {
        sceneMovementTracker.position = { x, y };
        sceneMovementTracker.progressAt = now;
      }
      return { active: true, stalled: hasPosition && Boolean(sceneMovementTracker.position)
        && now - (sceneMovementTracker.progressAt || sceneMovementTracker.startedAt) >= 10_000 };
    };
    const farmState = () => {
      const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      const scene = game?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      const location = readLocation();
      const minimap = readMinimapGeometry();
      const life = readCharacterLifeState();
      const reviveButton = document.getElementById('revive-button');
      const movement = sceneMovementState(scene);
      const sceneUiMapMatches = !scene || !scene.area || [location.mapKey, location.mapName, location.mapTip]
        .some((value) => canonicalFarmMapIdentity(value) && canonicalFarmMapIdentity(value) === canonicalFarmMapIdentity(scene.area));
      const areaKey = canonicalFarmMapIdentity(scene?.area || location.mapKey || location.mapName) || null;
      return { sceneAvailable: Boolean(scene), sceneMapKey: scene?.area || null, uiMapKey: location.mapKey || null, mapKey: scene?.area || location.mapKey || null,
        areaKey, mapAreaNames: Object.fromEntries(learnedAreaNames),
        uiMapName: location.mapName || null, uiMapTip: location.mapTip || null, sceneUiMapMatches,
        x: location.x, y: location.y, channel: location.channel, channelType: location.channelType,
        walkKeysHeld: farmWalkKeys.size > 0,
        sceneMovementActive: movement.active, sceneMovementStalled: movement.stalled,
        sceneX: Number.isFinite(scene?.player?.x) ? scene.player.x : null, sceneY: Number.isFinite(scene?.player?.y) ? scene.player.y : null,
        appMovementActive: Boolean(farmDestinationKey || farmCanvasDestinationKey || farmWalkKeys.size),
        minimapDirectReturn: Boolean(minimap.success && minimap.zoomIndex === 0 && minimap.mapWidth > 0 && minimap.mapHeight > 0 && typeof minimap.canvas.onclick === 'function'),
        screenSaver: isScreenSaverActive(),
        auto: typeof scene?.autoPlay === 'boolean' ? String(scene.autoPlay) : document.getElementById('auto-play')?.getAttribute('aria-pressed') || null,
        lock: document.getElementById('auto-lock')?.getAttribute('aria-pressed') || null,
        dead: life.lifeState === 'dead', lifeState: life.lifeState, lifeStateReason: life.lifeStateReason, hp: life.hp,
        deathEvidence: { sceneDead: life.sceneDead, reviveButtonVisible: life.reviveButtonVisible, reviveHereVisible: life.reviveHereVisible, hpAvailable: life.hpAvailable },
        reviveAvailable: life.reviveButtonEnabled,
        channelOnline: socketChannelState.channelOnline.length && Date.now() - socketChannelState.channelOnlineAt < 120_000 ? [...socketChannelState.channelOnline] : null,
        travelCapabilities: { navigation: typeof window[Symbol.for('lumivara.controller.navigation')]?.run === 'function',
          townTrip: typeof scene?.townTrip?.comeBack === 'function' && typeof scene?.tripHost === 'function' && Number.isFinite(scene?.time?.now),
          reviveAtTown: typeof scene?.reviveAtTown === 'function' } };
    };
    const readFarmMeter = (section) => {
      const value = (key) => section.querySelector('[data-k="' + key + '"]')?.textContent?.trim() || null;
      return { running: section.classList.contains('running'), time: value('time'), silverTotal: value('silverTotal'),
        silverRate: value('silverRate'), expLabel: value('expLabel'), expTotal: value('expTotal'), expShare: value('expShare'),
        expRate: value('expRate'), dpsTotal: value('dpsTotal'), dpsRate: value('dpsRate'), killsTotal: value('killsTotal'),
        killsRate: value('killsRate'), job: value('job'), eta: value('eta'), recent: value('recent'), best: value('best'), crit: value('crit') };
    };
    const resetFarmMeter = async () => {
      let section = document.getElementById('farm-meter');
      let openedForReset = false;
      const showSetting = document.getElementById('show-farm-meter');
      let showPreference = typeof showSetting?.checked === 'boolean' ? showSetting.checked : null;
      if (showPreference === null) {
        try { showPreference = window.localStorage?.getItem('pixelrpg.farm-meter') !== '0'; } catch { showPreference = null; }
      }
      if (!section) {
        const toggle = document.getElementById('farm-meter-toggle');
        if (!toggle || showPreference !== false) return { success: false, reason: 'farm-meter-unavailable' };
        toggle.click();
        openedForReset = true;
        section = document.getElementById('farm-meter');
      }
      const resetButton = section?.querySelector('.farm-meter-reset');
      if (!resetButton || typeof resetButton.click !== 'function') {
        if (openedForReset) document.getElementById('farm-meter-toggle')?.click();
        return { success: false, reason: 'farm-meter-reset-unavailable' };
      }
      let state = null;
      let confirmed = false;
      try {
        resetButton.click();
        await new Promise((resolve) => setTimeout(resolve, 1100));
        section = document.getElementById('farm-meter');
        state = section ? readFarmMeter(section) : null;
        const digits = String(state?.time || '').match(/[0-9]+/g) || [];
        const elapsedSeconds = digits.reduce((seconds, digit) => seconds * 60 + Number(digit), 0);
        confirmed = digits.length > 0 && elapsedSeconds <= 2;
      } finally {
        if (openedForReset) document.getElementById('farm-meter-toggle')?.click();
      }
      return { success: confirmed, reason: confirmed ? 'farm-meter-reset-confirmed' : 'farm-meter-reset-readback-failed', state };
    };
    const worldBossState = async () => {
      const [statusResult, mineResult] = await Promise.all([
        fetch('/api/world-boss', { credentials: 'same-origin', cache: 'no-store' }).then(async (response) => response.ok ? await response.json() : null).catch(() => null),
        fetch('/api/world-boss/mine', { credentials: 'same-origin', cache: 'no-store' }).then(async (response) => response.ok ? await response.json() : null).catch(() => null),
      ]);
      // Save Mode can pause the game scene, so fall back to every scene, not only active ones.
      const bossGame = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      const scene = bossGame?.scene?.getScenes?.(true)?.find((row) => row.player) || bossGame?.scene?.getScenes?.(false)?.find((row) => row.player) || null;
      // The map name shown by the game UI must also say we are in the boss room before any setting is changed.
      const uiLocation = readLocation(false);
      const uiMapValues = [uiLocation.mapKey, uiLocation.mapTip, uiLocation.mapName].map((value) => String(value || '').trim().toLocaleLowerCase()).filter((value) => value && value !== '-');
      // The boss room shows as "Shattered Breach" on screen; scene keys may also differ from plain 'breach'.
      const uiInBossRoom = uiMapValues.some((value) => isBreachArea(value));
      const sceneInBossRoom = isBreachArea(scene?.area);
      const target = document.querySelector('#target-frame .tf-part.met');
      const percentText = document.querySelector('#target-frame .tf-part b')?.textContent || '';
      const percent = Number.parseFloat(percentText.replace(',', '.'));
      return { success: true, status: statusResult, mine: mineResult, statusAvailable: Boolean(statusResult), quotaAvailable: Boolean(mineResult),
        sceneReady: Boolean(scene?.player && !scene.mapLoading && typeof scene.area === 'string' && scene.area), localReadAvailable: Boolean(scene?.player), // User 2026-12-22: the on-screen map name decides whether we are in the boss room; the scene area can
        // stay "breach" after leaving (Save Mode freezes it). Only when no map name is readable fall back to the scene.
        room: uiMapValues.length ? (uiInBossRoom && !scene?.mapLoading) : sceneInBossRoom,
        bossInScene: Object.values(scene?.mobs || {}).some((mob) => mob?.body?.getData?.('worldBoss') === true && !(typeof mob?.hp === 'number' && mob.hp <= 0)),
        sceneArea: scene?.area || null, mapLoading: scene?.mapLoading === true,
        // Boss room proof: breach scene AND (UI map name says breach OR the World Boss mob is in the scene).
        roomConfirmed: (sceneInBossRoom || uiInBossRoom) && (uiInBossRoom || Object.values(scene?.mobs || {}).some((mob) => mob?.body?.getData?.('worldBoss') === true)),
        uiMap: uiMapValues.join('|') || null,
        rewardEligible: Boolean(target?.textContent?.includes('✓ ได้รับรางวัล')),
        contributionPercent: Number.isFinite(percent) ? percent : null,
        lifeState: readCharacterLifeState().lifeState, exitCapability: true, rangeEnabled: document.getElementById('bot-range-enabled')?.checked === true,
        rangeRadius: Number(document.getElementById('bot-range-radius')?.value) || null,
        // In-room loop checks (2026-12-17): position, Auto state and boss HP.
        y: (() => { const loc = readLocation(false); return Number.isFinite(loc?.y) ? loc.y : null; })(),
        autoOn: (() => { if (typeof scene?.autoPlay === 'boolean') return scene.autoPlay; const value = document.getElementById('auto-play')?.getAttribute('aria-pressed'); return value === 'true' ? true : value === 'false' ? false : null; })(),
        bossHp: (() => { const boss = Object.values(scene?.mobs || {}).find((mob) => mob?.body?.getData?.('worldBoss') === true); if (Number.isFinite(boss?.hp)) return boss.hp; const hp = Number(statusResult?.current?.hp); return Number.isFinite(hp) ? hp : null; })() };
    };
    const worldBossAutoOff = () => {
      const scene = bossScene();
      if (scene && typeof scene.setAuto === 'function') { scene.setAuto(false); return { success: true, reason: 'auto-off' }; }
      const button = document.getElementById('auto-play');
      if (button && button.getAttribute('aria-pressed') === 'true') { button.click(); return { success: true, reason: 'auto-off-clicked' }; }
      return { success: Boolean(button), reason: button ? 'auto-already-off' : 'auto-button-missing' };
    };
    // Ways to get into the World Boss room. The controller tries them in turn and remembers the one that worked.
    //  packet: the game's own sender with {"type":"breachEnter"} (captured from the client)
    //  socket: the same packet written straight to the page websocket
    //  button: open the World Boss window and click its enter button
    //  pointer: same button, but with a full pointer/mouse event sequence (for handlers on pointerdown/mousedown)
    //  trusted: same button, clicked with a real OS-level mouse event sent by the app (Electron sendInputEvent)
    const WORLD_BOSS_ENTRY_METHODS = ['packet', 'socket', 'button', 'pointer', 'trusted'];
    const bossScene = () => {
      const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      return game?.scene?.getScenes?.(true)?.find((row) => row.player) || game?.scene?.getScenes?.(false)?.find((row) => row.player) || null;
    };
    const waitForBreachMove = async (ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        const scene = bossScene();
        if (isBreachArea(scene?.area) || scene?.mapLoading || [readLocation(false)].some((loc) => isBreachArea(loc.mapKey) || isBreachArea(loc.mapName) || isBreachArea(loc.mapTip))) return true;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return false;
    };
    const openWorldBossWindow = async () => {
      const opener = document.querySelector('#world-boss-button');
      let windowElement = document.querySelector('#world-boss-window');
      const openedHere = !windowElement || !isVisible(windowElement);
      if (openedHere) {
        if (!opener || !isVisible(opener) || opener.disabled) return { success: false, reason: !opener ? 'world-boss-button-missing' : opener.disabled ? 'world-boss-button-disabled' : 'world-boss-button-hidden' };
        opener.click();
      }
      const deadline = Date.now() + 3000;
      let enter = null;
      while (Date.now() < deadline) {
        windowElement = document.querySelector('#world-boss-window');
        enter = windowElement?.querySelector('button[data-wbw-go="enter"]') || null;
        if (windowElement && isVisible(windowElement) && enter && isVisible(enter)) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!windowElement || !isVisible(windowElement)) return { success: false, reason: 'world-boss-window-not-opened', openedHere };
      if (!enter || !isVisible(enter)) return { success: false, reason: 'world-boss-enter-button-missing', openedHere };
      return { success: true, enter, enterDisabled: enter.disabled === true, enterText: enter.textContent?.trim() || '', openedHere };
    };
    const sendEntryByMethod = async (method) => {
      if (method === 'packet') {
        if (typeof window[packetSenderKey] !== 'function') return { sent: false, reason: 'game-packet-sender-unavailable' };
        return { sent: window[packetSenderKey]({ type: 'breachEnter' }) === true, reason: 'packet-sender-refused' };
      }
      if (method === 'socket') {
        const socket = window[socketKey];
        if (!socket || socket.readyState !== NativeWebSocket.OPEN) return { sent: false, reason: 'page-socket-not-open' };
        try { socket.send(JSON.stringify({ type: 'breachEnter' })); return { sent: true }; } catch (error) { return { sent: false, reason: 'page-socket-send-failed' }; }
      }
      if (method === 'button') {
        const opened = await openWorldBossWindow();
        if (!opened.success) return { sent: false, reason: opened.reason };
        if (opened.enterDisabled) return { sent: false, reason: 'world-boss-enter-button-disabled' };
        opened.enter.click();
        return { sent: true };
      }
      if (method === 'pointer') {
        const opened = await openWorldBossWindow();
        if (!opened.success) return { sent: false, reason: opened.reason };
        if (opened.enterDisabled) return { sent: false, reason: 'world-boss-enter-button-disabled' };
        const rect = opened.enter.getBoundingClientRect();
        const options = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, pointerId: 1, pointerType: 'mouse', isPrimary: true };
        for (const type of ['pointerover', 'pointerenter', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
          const EventType = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
          opened.enter.dispatchEvent(new EventType(type, type.endsWith('up') || type === 'click' ? { ...options, buttons: 0 } : options));
        }
        return { sent: true };
      }
      return { sent: false, reason: 'unknown-entry-method' };
    };
    // For the "trusted" method: the app clicks this spot with a real mouse event.
    const worldBossEnterButtonRect = async () => {
      const opened = await openWorldBossWindow();
      if (!opened.success) return { success: false, reason: opened.reason };
      if (opened.enterDisabled) return { success: false, reason: 'world-boss-enter-button-disabled' };
      const rect = opened.enter.getBoundingClientRect();
      return { success: true, x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), zoom: window.devicePixelRatio || 1 };
    };
    const worldBossEnter = async (method = 'packet', force = false) => {
      const bossState = await worldBossState();
      if (force) {
        // Test button: try this one method even if the boss looks inactive, and report what happened.
        if (bossState.room === true) return { success: true, method, moved: true, reason: 'world-boss-already-in-room' };
        const forcedSent = method === 'trusted' ? { sent: false, reason: 'trusted-runs-in-app' } : await sendEntryByMethod(method);
        if (!forcedSent.sent) return { success: false, method, reason: forcedSent.reason || 'world-boss-entry-not-sent' };
        const forcedMoved = await waitForBreachMove(6000);
        return { success: true, method, moved: forcedMoved, reason: forcedMoved ? 'world-boss-entry-moving' : 'world-boss-entry-sent-unconfirmed' };
      }
      if (!bossState.statusAvailable || !bossState.quotaAvailable || !bossState.status || !bossState.mine) return { success: false, method, reason: 'world-boss-data-unavailable' };
      const event = bossState.status.current;
      if (bossState.status.on !== true || !event || event.area !== 'breach' || Boolean(event.fell) || event.outcome) return { success: false, method, reason: 'world-boss-event-inactive' };
      const count = bossState.mine.count;
      const limit = bossState.mine.limit;
      if (!Number.isInteger(count) || count < 0 || !Number.isInteger(limit) || limit < 0) return { success: false, method, reason: 'world-boss-quota-unavailable' };
      if (limit - Math.min(count, limit) <= 0) return { success: false, method, reason: 'world-boss-quota-exhausted' };
      if (bossState.room === true) return { success: true, method, moved: true, reason: 'world-boss-already-in-room' };
      const chosen = WORLD_BOSS_ENTRY_METHODS.includes(method) ? method : 'packet';
      if (chosen === 'trusted') return { success: false, method: chosen, reason: 'trusted-runs-in-app' };
      const sent = await sendEntryByMethod(chosen);
      if (!sent.sent) return { success: false, method: chosen, reason: sent.reason || 'world-boss-entry-not-sent' };
      const moved = await waitForBreachMove(6000);
      return { success: true, method: chosen, moved, reason: moved ? 'world-boss-entry-moving' : 'world-boss-entry-sent-unconfirmed' };
    };
    // Dry run for the World Boss page: checks every entry method without entering (works when no boss is up).
    const worldBossEntryCheck = async () => {
      const bossState = await worldBossState();
      const socket = window[socketKey];
      const opened = await openWorldBossWindow();
      const methods = {
        packet: typeof window[packetSenderKey] === 'function' ? { ready: true } : { ready: false, reason: 'game-packet-sender-unavailable' },
        socket: socket && socket.readyState === NativeWebSocket.OPEN ? { ready: true } : { ready: false, reason: 'page-socket-not-open' },
        button: opened.success ? { ready: !opened.enterDisabled, reason: opened.enterDisabled ? 'enter-button-disabled' : '', text: opened.enterText } : { ready: false, reason: opened.reason },
      };
      methods.pointer = { ...methods.button };
      methods.trusted = { ...methods.button };
      if (opened.openedHere) {
        const closer = document.querySelector('#world-boss-window [data-close], #world-boss-window .close, #world-boss-window button[aria-label*="ปิด"], #world-boss-window button[aria-label*="Close"]');
        if (closer) closer.click(); else document.querySelector('#world-boss-button')?.click();
      }
      return { success: true, methods, event: { on: bossState.status?.on === true, area: bossState.status?.current?.area || null },
        quota: bossState.mine ? bossState.mine.count + '/' + bossState.mine.limit : null,
        scene: { ready: bossState.sceneReady === true, room: bossState.room === true, roomConfirmed: bossState.roomConfirmed === true, uiMap: bossState.uiMap } };
    };
    const worldBossEnsureAuto = async () => {
      const scene = bossScene();
      const button = document.getElementById('auto-play');
      if (scene && typeof scene.setAuto === 'function') scene.setAuto(true);
      else if (button && button.getAttribute('aria-pressed') !== 'true') button.click();
      const isOn = () => (typeof scene?.autoPlay === 'boolean' ? String(scene.autoPlay) : button?.getAttribute('aria-pressed')) === 'true';
      let buttonTried = !(scene && typeof scene.setAuto === 'function');
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        if (isOn()) return { success: true, reason: buttonTried ? 'auto-enabled-by-button' : 'auto-enabled' };
        // 03:03 round: scene.setAuto(true) did not take. After 1.5 s press the game's own Auto button once.
        if (!buttonTried && deadline - Date.now() <= 1500) {
          buttonTried = true;
          if (button && isVisible(button) && button.getAttribute('aria-pressed') !== 'true') button.click();
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return { success: false, reason: buttonTried ? 'world-boss-auto-unconfirmed-after-button' : 'world-boss-auto-unconfirmed' };
    };
    const worldBossPrepareReturn = async () => {
      const scene = bossScene();
      // Bug 2026-12-19 03:06: after leaving the room the scene object was unreadable for 10 minutes and the return
      // never started. Only hold the return while the scene says we are still loading or still in the boss room;
      // with no scene, fall back to the UI map name and the Auto button (farmTravelStep walks without a scene too).
      const location = readLocation(false);
      const uiInBossRoom = [location.mapKey, location.mapName, location.mapTip].some((value) => isBreachArea(value));
      if (scene?.mapLoading) return { success: false, reason: 'world-boss-return-map-loading' };
      if (scene && typeof scene.area === 'string' && scene.area && isBreachArea(scene.area)) return { success: false, reason: 'world-boss-return-still-in-room' };
      if (!scene && (location.error || uiInBossRoom)) return { success: false, reason: location.error ? 'world-boss-return-scene-unavailable' : 'world-boss-return-still-in-room-ui' };
      releaseWalkKeys();
      releaseFarmWalkKeys();
      pendingMapKey = '';
      walkProgressPosition = null;
      walkProgressCheckedAt = 0;
      farmDestinationKey = '';
      farmDestinationSentAt = 0;
      farmDestinationProgressAt = 0;
      farmDestinationLastPosition = null;
      farmDestinationRetryCount = 0;
      farmCanvasDestinationKey = '';
      farmCanvasProgressAt = 0;
      farmCanvasStartPosition = null;
      farmCanvasRetryCount = 0;
      farmTravelReadyMapKey = '';
      if (scene) { scene.destination = null; scene.paths?.delete?.(scene.player); }
      const autoButtonOn = document.getElementById('auto-play')?.getAttribute('aria-pressed') === 'true';
      if (scene ? scene.autoPlay === true : autoButtonOn) {
        if (typeof scene?.setAuto === 'function') scene.setAuto(false);
        else {
          const auto = document.getElementById('auto-play');
          if (!auto || !isVisible(auto)) return { success: false, reason: 'world-boss-auto-control-unavailable' };
          auto.click();
        }
      }
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const actual = typeof scene?.autoPlay === 'boolean' ? scene.autoPlay : document.getElementById('auto-play')?.getAttribute('aria-pressed') === 'true';
        // The caller logs the reason, so a return prepared without the scene object stays visible in the log.
        if (actual === false) return { success: true, reason: scene ? 'world-boss-return-prepared' : 'world-boss-return-prepared-without-scene' };
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return { success: false, reason: 'world-boss-auto-disable-unconfirmed' };
    };
    // In-place revive in the boss room. The controller calls again every few seconds while the character is still dead;
    // each attempt rotates the press method (plain click, then a full pointer/mouse press). Never uses the town revive.
    const worldBossRevive = async (attemptValue) => {
      const attempt = Number.isInteger(attemptValue) && attemptValue >= 0 ? attemptValue : 0;
      if (readCharacterLifeState().lifeState === 'alive') return { success: true, reason: 'world-boss-already-alive', attempt: attempt + 1 };
      const revive = document.querySelector('#revive-here-button');
      const rect = revive?.getBoundingClientRect?.();
      if (!revive || !isVisible(revive) || !rect || rect.width <= 0 || rect.height <= 0) {
        return { success: false, reason: isScreenSaverActive() ? 'world-boss-revive-save-mode' : 'world-boss-revive-unavailable', attempt: attempt + 1 };
      }
      if (revive.disabled) return { success: false, reason: 'world-boss-revive-disabled', attempt: attempt + 1 };
      const methods = ['click', 'press'];
      const method = methods[attempt % methods.length];
      try {
        if (method === 'press') {
          const init = { bubbles: true, cancelable: true, composed: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
          revive.dispatchEvent(new PointerEvent('pointerdown', init));
          revive.dispatchEvent(new MouseEvent('mousedown', init));
          revive.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
          revive.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
          revive.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
        } else revive.click();
      } catch (error) { return { success: false, reason: 'world-boss-revive-' + method + '-failed: ' + (error instanceof Error ? error.message : String(error)), method, attempt: attempt + 1 }; }
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        if (readCharacterLifeState().lifeState === 'alive') return { success: true, reason: 'world-boss-revived', method, attempt: attempt + 1 };
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return { success: false, reason: 'world-boss-revive-unconfirmed', method, attempt: attempt + 1 };
    };
    // User request (2026-12-16): on entering the boss room and after reviving, click the map center to walk there.
    const worldBossWalkCenter = async (msValue) => {
      const ms = Math.min(15000, Math.max(1000, Number(msValue) || 8000));
      if (readCharacterLifeState().lifeState !== 'alive') return { success: false, reason: 'world-boss-walk-not-alive' };
      const scene = bossScene();
      const navigation = window[Symbol.for('lumivara.controller.navigation')];
      const bounds = scene?.physics?.world?.bounds || scene?.cameras?.main?._bounds || null;
      const width = scene?.areaInfo?.width > 0 ? scene.areaInfo.width : (bounds?.width > 0 ? bounds.width : 0);
      const height = scene?.areaInfo?.height > 0 ? scene.areaInfo.height : (bounds?.height > 0 ? bounds.height : 0);
      if (!scene?.player) return { success: false, reason: 'game-scene-unavailable' };
      if (typeof navigation?.run !== 'function') return { success: false, reason: 'navigation-unavailable' };
      if (!(width > 0) || !(height > 0)) return { success: false, reason: 'map-size-unavailable' };
      const cx = width / 2; const cy = height / 2;
      const startDistance = Math.round(Math.hypot(scene.player.x - cx, scene.player.y - cy));
      navigation.run('move', { x: 0.5, y: 0.5, resumeAuto: false });
      const deadline = Date.now() + ms;
      let distance = startDistance;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        distance = Math.round(Math.hypot(scene.player.x - cx, scene.player.y - cy));
        if (distance <= 120) break;
      }
      return { success: true, startDistance, distance, arrived: distance <= 120, reason: 'world-boss-walked-center' };
    };
    const worldBossExit = async () => {
      const currentScene = () => bossScene();
      const initialScene = currentScene();
      if (!initialScene) {
        // Scene unreadable (hidden canvas): trust the UI map name when it clearly is not the boss room.
        const loc = readLocation(false);
        const uiName = [loc?.mapKey, loc?.mapName].filter(Boolean).join(' ').trim();
        if (uiName && !isBreachArea(uiName)) return { success: true, exited: true, room: false, reason: 'world-boss-already-exited-ui' };
        // Still in the boss room by the map name: send the leave packet anyway and watch the map name change.
        if (uiName && sendAllowedPacket({ type: 'breachLeave' })) {
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            const next = readLocation(false);
            const nextName = [next?.mapKey, next?.mapName].filter(Boolean).join(' ').trim();
            if (nextName && !isBreachArea(nextName)) return { success: true, exited: true, room: false, reason: 'world-boss-room-exited-by-packet-ui' };
          }
          return { success: true, exited: false, room: true, reason: 'world-boss-exit-packet-sent-unconfirmed' };
        }
        return { success: false, reason: 'world-boss-exit-window-unavailable' };
      }
      if (!isBreachArea(initialScene.area)) {
        const alreadyExited = !initialScene.mapLoading && typeof initialScene.area === 'string' && Boolean(initialScene.area);
        if (alreadyExited) return { success: true, exited: true, room: false, reason: 'world-boss-already-exited' };
        const loc = readLocation(false);
        const uiName = [loc?.mapKey, loc?.mapName].filter(Boolean).join(' ').trim();
        return uiName && !isBreachArea(uiName) ? { success: true, exited: true, room: false, reason: 'world-boss-already-exited-ui' }
          : { success: false, reason: 'world-boss-exit-unconfirmed' };
      }
      if (sendAllowedPacket({ type: 'breachLeave' })) {
        const leaveDeadline = Date.now() + 8000;
        while (Date.now() < leaveDeadline) {
          const next = currentScene();
          if (next && !next.mapLoading && typeof next.area === 'string' && next.area && !isBreachArea(next.area)) return { success: true, exited: true, room: false, reason: 'world-boss-room-exited-by-packet' };
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      const opener = document.querySelector('#world-boss-button');
      let windowElement = document.querySelector('#world-boss-window');
      if (!windowElement || !isVisible(windowElement)) {
        if (!opener || !isVisible(opener) || opener.disabled) return { success: false, reason: 'world-boss-exit-window-unavailable' };
        opener.click();
      }
      const controlDeadline = Date.now() + 3000;
      let button = null;
      while (Date.now() < controlDeadline) {
        windowElement = document.querySelector('#world-boss-window');
        button = windowElement?.querySelector('button[data-wbw-go="leave"]') || null;
        if (windowElement && isVisible(windowElement) && button && isVisible(button) && !button.disabled) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!windowElement || !isVisible(windowElement) || !button || !isVisible(button) || button.disabled) {
        return { success: false, reason: 'world-boss-exit-control-unavailable' };
      }
      button.click();
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const next = currentScene();
        if (next && !next.mapLoading && typeof next.area === 'string' && next.area && !isBreachArea(next.area)) return { success: true, exited: true, room: false, reason: 'world-boss-room-exited' };
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return { success: false, reason: 'world-boss-exit-unconfirmed' };
    };
    const worldBossApproach = () => {
      const scene = bossScene();
      if (!scene?.player) return { success: false, reason: 'game-scene-unavailable' };
      const boss = Object.values(scene.mobs || {}).find((mob) => !(typeof mob?.hp === 'number' && mob.hp <= 0)
        && mob?.body?.getData?.('worldBoss') === true && Number.isFinite(mob.x) && Number.isFinite(mob.y));
      if (!boss) return { success: true, found: false, ready: false, reason: 'world-boss-target-unavailable' };
      const distance = Math.hypot(scene.player.x - boss.x, scene.player.y - boss.y);
      if (distance <= 200) {
        scene.destination = null; scene.paths?.delete?.(scene.player); scene.setAuto?.(true);
        return { success: true, found: true, ready: true, distance, reason: 'world-boss-in-range' };
      }
      const navigation = window[Symbol.for('lumivara.controller.navigation')];
      if (typeof navigation?.run !== 'function' || !(scene.areaInfo?.width > 0) || !(scene.areaInfo?.height > 0)) return { success: false, reason: 'navigation-unavailable' };
      const dx = scene.player.x - boss.x; const dy = scene.player.y - boss.y;
      navigation.run('move', { x: (boss.x + dx * 190 / distance) / scene.areaInfo.width,
        y: (boss.y + dy * 190 / distance) / scene.areaInfo.height, resumeAuto: false });
      return { success: true, found: true, ready: false, distance, reason: 'world-boss-approach-requested' };
    };
    // Boss room walk (user plan 2026-12-19): walk to where the boss really is, one short leg per call, instead of
    // clicking the screen centre. The controller calls this every tick and checks that the distance keeps shrinking.
    const WORLD_BOSS_ATTACK_RANGE = 200; // px; same reach worldBossApproach treats as "in range"
    const worldBossWalkToBoss = (legValue) => {
      const scene = bossScene();
      if (!scene?.player) return { success: false, reason: 'game-scene-unavailable' };
      if (readCharacterLifeState().lifeState === 'dead') return { success: false, reason: 'world-boss-walk-not-alive' };
      const boss = Object.values(scene.mobs || {}).find((mob) => !(typeof mob?.hp === 'number' && mob.hp <= 0)
        && mob?.body?.getData?.('worldBoss') === true && Number.isFinite(mob.x) && Number.isFinite(mob.y));
      const px = scene.player.x; const py = scene.player.y;
      if (!boss) {
        // Boss not loaded into the scene yet (too far away): head for the room centre, where it stands, until it appears.
        const area = scene.areaInfo || {};
        if (!(area.width > 0) || !(area.height > 0)) return { success: true, found: false, ready: false, reason: 'world-boss-target-unavailable' };
        const centreDistance = Math.round(Math.hypot(px - area.width / 2, py - area.height / 2));
        if (Number(legValue) === 0 || centreDistance <= WORLD_BOSS_ATTACK_RANGE) return { success: true, found: false, ready: centreDistance <= WORLD_BOSS_ATTACK_RANGE, distance: centreDistance, reason: 'world-boss-target-unavailable' };
        if (scene.autoPlay === true && typeof scene.setAuto === 'function') scene.setAuto(false);
        const navigation = window[Symbol.for('lumivara.controller.navigation')];
        if (typeof navigation?.run !== 'function') return { success: false, found: false, reason: 'navigation-unavailable' };
        navigation.run('move', { x: 0.5, y: 0.5, resumeAuto: false });
        return { success: true, found: false, ready: false, distance: centreDistance, command: 'navigation-centre', reason: 'world-boss-target-unavailable' };
      }
      const distance = Math.hypot(px - boss.x, py - boss.y);
      const base = { success: true, found: true, distance: Math.round(distance), range: WORLD_BOSS_ATTACK_RANGE };
      // leg 0 = read only (the controller uses it to notice the character drifting away once Auto is on).
      if (Number(legValue) === 0) return { ...base, ready: distance <= WORLD_BOSS_ATTACK_RANGE, reason: 'world-boss-distance-read' };
      if (distance <= WORLD_BOSS_ATTACK_RANGE) {
        scene.destination = null; scene.paths?.delete?.(scene.player);
        return { ...base, ready: true, reason: 'world-boss-in-range' };
      }
      // Auto off before walking: Auto pulls the character to other targets, and a walk command drops it anyway.
      if (scene.autoPlay === true && typeof scene.setAuto === 'function') scene.setAuto(false);
      // Stop short of the boss on our side; a shorter leg (when the last one made no progress) aims halfway there.
      const leg = Number(legValue) === 2 ? 2 : 1;
      const stopShort = Math.min(WORLD_BOSS_ATTACK_RANGE - 60, distance - 1);
      const full = distance - stopShort;
      const travel = leg === 2 ? full / 2 : full;
      const tx = px + (boss.x - px) * travel / distance; const ty = py + (boss.y - py) * travel / distance;
      const bounds = scene?.physics?.world?.bounds || scene?.cameras?.main?._bounds || null;
      const width = scene.areaInfo?.width > 0 ? scene.areaInfo.width : (bounds?.width > 0 ? bounds.width : 0);
      const height = scene.areaInfo?.height > 0 ? scene.areaInfo.height : (bounds?.height > 0 ? bounds.height : 0);
      if (!(width > 0) || !(height > 0)) return { ...base, success: false, reason: 'map-size-unavailable' };
      // Minimap click first (the game's own pathfinding, as the user asked); the navigation controller as fallback.
      const frame = readMinimapGeometry();
      const gate = frame.success ? minimapClickGate(true) : 'minimap-unavailable';
      let minimapReason = frame.success ? (frame.zoomIndex !== 0 ? 'minimap-full-map-zoom-required' : gate || '') : (frame.reason || 'minimap-unavailable');
      if (!minimapReason) {
        const j = Math.round(256 * height / width);
        const xFraction = tx / width; const yFraction = (ty * 256 / width) / j;
        if ([xFraction, yFraction].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) && dispatchMinimapClick(frame.canvas, frame.rect, xFraction, yFraction)) {
          return { ...base, ready: false, leg, command: 'minimap-click', reason: 'world-boss-walk-requested' };
        }
        minimapReason = 'minimap-click-handler-unavailable';
      }
      const navigation = window[Symbol.for('lumivara.controller.navigation')];
      if (typeof navigation?.run !== 'function') return { ...base, success: false, reason: 'navigation-unavailable', minimapReason };
      navigation.run('move', { x: tx / width, y: ty / height, resumeAuto: false });
      return { ...base, ready: false, leg, command: 'navigation', minimapReason, reason: 'world-boss-walk-requested' };
    };
    // Boss room centre walk (user 2026-12-22): hold W (W lowers Y) until the minimap Y is at most maxY (centre ~35, 37 is close enough). Held on its own timer, so
    // Auto being on (or turned on by the controller) does not stop it; the controller renews the lease every tick.
    let bossWalkTimer = null; let bossWalkLeaseAt = 0; let bossWalkHeld = false; let bossWalkPressedAt = 0; let bossWalkMaxY = 37;
    const releaseBossWalk = () => {
      if (bossWalkTimer !== null) { clearTimeout(bossWalkTimer); bossWalkTimer = null; }
      bossWalkLeaseAt = 0;
      if (bossWalkHeld) { dispatchFarmWalkKey('keyup', 'W'); bossWalkHeld = false; }
    };
    const bossWalkInRoom = (loc) => [loc?.mapKey, loc?.mapName, loc?.mapTip, bossScene()?.area].some((value) => isBreachArea(value));
    const bossWalkTick = () => {
      bossWalkTimer = null;
      if (!bossWalkLeaseAt || Date.now() - bossWalkLeaseAt > 3000) { releaseBossWalk(); return; }
      const loc = readLocation(false);
      if (!bossWalkInRoom(loc) || readCharacterLifeState().lifeState === 'dead' || (Number.isFinite(loc.y) && loc.y <= bossWalkMaxY)) { releaseBossWalk(); return; }
      if (!bossWalkHeld) { dispatchFarmWalkKey('keydown', 'W'); bossWalkHeld = true; bossWalkPressedAt = Date.now(); }
      else if (Date.now() - bossWalkPressedAt >= 1500) {
        // Press again now and then in case the game dropped the held key (Auto, focus change).
        dispatchFarmWalkKey('keyup', 'W'); dispatchFarmWalkKey('keydown', 'W'); bossWalkPressedAt = Date.now();
      }
      bossWalkTimer = setTimeout(bossWalkTick, 100);
    };
    // Boss room on a background tab (user 2026-12-22): Save Mode stays off so the room loop can act, but the
    // game draws far fewer frames (Phaser loop fps limit) so many open accounts do not lag the machine.
    let lowRenderSaved = null;
    const worldBossLowRender = (enabled, fpsValue) => {
      const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      const loop = game?.loop;
      if (!loop) return { success: false, reason: 'game-loop-unavailable' };
      if (enabled === true) {
        if (!('fpsLimit' in loop) && !('_limitRate' in loop)) return { success: false, reason: 'fps-limit-unsupported' };
        const fps = Math.max(5, Math.min(30, Number(fpsValue) || 15));
        if (!lowRenderSaved) lowRenderSaved = { fpsLimit: loop.fpsLimit, hasFpsLimit: loop.hasFpsLimit, limitRate: loop._limitRate };
        loop.fpsLimit = fps; loop.hasFpsLimit = true; loop._limitRate = 1000 / fps;
        return { success: true, enabled: true, fps, reason: 'boss-low-render-on' };
      }
      if (lowRenderSaved) {
        loop.fpsLimit = lowRenderSaved.fpsLimit; loop.hasFpsLimit = lowRenderSaved.hasFpsLimit; loop._limitRate = lowRenderSaved.limitRate;
        lowRenderSaved = null;
      }
      return { success: true, enabled: false, reason: 'boss-low-render-off' };
    };
    // Background tab with Save Mode off (user 2026-12-22): the game keeps running (scene updates, network, walking) but its
    // scenes are not drawn, so several unlocked accounts do not lag the machine. Hiding the canvas alone does not stop drawing.
    let drawingPauseTimer = null;
    const skipSceneRender = function skipSceneRender() {
      try {
        for (const { sys } of this.scenes) {
          // Same scenes as Phaser's own render (LOADING..PAUSED). Cameras still follow the player: clicks and walking use them.
          if (!sys?.settings?.visible || sys.settings.status < 3 || sys.settings.status >= 7) continue;
          for (const camera of sys.cameras?.cameras || []) if (camera.visible && camera.alpha > 0) camera.preRender();
        }
      } catch {} finally { this.isProcessing = false; }
    };
    const setDrawingPaused = (paused) => {
      const manager = () => window[Symbol.for('lumivara.controller.visualLabGame')]?.()?.scene;
      if (paused === true) {
        // The game object can appear later than this request (login page), so keep checking.
        const apply = () => { const scenes = manager(); if (typeof scenes?.render === 'function' && scenes.render !== skipSceneRender) scenes.render = skipSceneRender; };
        apply();
        if (drawingPauseTimer === null) drawingPauseTimer = setInterval(apply, 1000);
        return { success: true, paused: true, reason: 'background-drawing-paused' };
      }
      clearInterval(drawingPauseTimer); drawingPauseTimer = null;
      const scenes = manager();
      if (scenes?.render === skipSceneRender) delete scenes.render; // back to the game's own method
      return { success: true, paused: false, reason: 'drawing-resumed' };
    };
    const worldBossHoldW = (maxYValue, release) => {
      if (release === true) { releaseBossWalk(); return { success: true, ready: false, holding: false, reason: 'boss-walk-released' }; }
      const maxY = Number.isFinite(Number(maxYValue)) && Number(maxYValue) > 0 ? Number(maxYValue) : 37;
      bossWalkMaxY = maxY;
      const loc = readLocation(false);
      if (!Number.isFinite(loc.y)) { releaseBossWalk(); return { success: false, ready: false, holding: false, reason: loc.error || 'coordinates-unavailable' }; }
      if (loc.y <= maxY) { releaseBossWalk(); return { success: true, ready: true, holding: false, x: loc.x, y: loc.y, maxY, reason: 'boss-centre-reached' }; }
      if (!bossWalkInRoom(loc)) { releaseBossWalk(); return { success: false, ready: false, holding: false, x: loc.x, y: loc.y, maxY, reason: 'not-in-boss-room' }; }
      if (readCharacterLifeState().lifeState === 'dead') { releaseBossWalk(); return { success: false, ready: false, holding: false, x: loc.x, y: loc.y, maxY, reason: 'world-boss-walk-not-alive' }; }
      bossWalkLeaseAt = Date.now();
      if (bossWalkTimer === null) bossWalkTick();
      return { success: true, ready: false, holding: bossWalkHeld, x: loc.x, y: loc.y, maxY, reason: 'holding-w' };
    };
    // Who the character has selected (#target-frame). Used to check that Auto is hitting the boss and not a mob.
    const readTargetFrame = () => {
      const frame = document.getElementById('target-frame');
      if (!frame || !isVisible(frame)) return { visible: false, name: '', monster: false };
      const name = frame.querySelector('.tf-name')?.textContent?.trim() || '';
      const monster = Boolean(frame.querySelector('.tf-portrait.mob'));
      return { visible: Boolean(name), name, monster };
    };
    const applyAutoPolicy = () => {
      const current = farmState().auto;
      if (current !== 'true' && current !== 'false') return { success: false, changed: false, reason: 'auto-state-unavailable' };
      if (current === String(autoPolicyEnabled)) return { success: true, changed: false, reason: 'auto-policy-already-matches' };
      const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      const scene = game?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      if (typeof scene?.setAuto === 'function') scene.setAuto(autoPolicyEnabled);
      else if (!clickBuffControl('auto-play', 0, true)) return { success: false, changed: false, reason: 'scene-auto-unavailable' };
      if (typeof scene?.autoPlay === 'boolean' && scene.autoPlay !== autoPolicyEnabled) return { success: false, changed: true, reason: 'auto-policy-readback-pending' };
      return { success: true, changed: true, reason: 'scene-auto-requested' };
    };
    const dashboardAccessState = () => {
      const saver = document.getElementById('battery-saver');
      const saverStyle = saver ? window.getComputedStyle(saver) : null;
      const saverRect = saver?.getBoundingClientRect();
      const entry = accountEntryState();
      const playerName = document.getElementById('mm-player-name');
      const characterVisible = isVisible(playerName) && Boolean(playerName?.textContent?.trim());
      const location = readLocation(false);
      const locationReady = Number.isFinite(location.x) && Number.isFinite(location.y)
        && typeof location.mapKey === 'string' && Boolean(location.mapKey);
      const autoButton = document.getElementById('auto-play');
      const autoPressed = autoButton?.getAttribute('aria-pressed');
      const autoReady = isVisible(autoButton) && (autoPressed === 'true' || autoPressed === 'false')
        && (locationReady || characterVisible);
      const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      const scene = game?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      const sceneReady = Boolean(scene && scene.player && Number.isFinite(scene.player.x) && Number.isFinite(scene.player.y)
        && typeof scene.area === 'string' && scene.area);
      const hudReady = characterVisible && locationReady;
      const life = readCharacterLifeState();
      const deadReady = life.lifeState === 'dead';
      const screenSaver = isScreenSaverActive();
      const gameReady = screenSaver === false && entry.selectorVisible !== true && Boolean(hudReady || autoReady || sceneReady || deadReady);
      const socket = window[socketKey];
      return {
        success: true, gameReady,
        state: {
          screenSaver, sceneAvailable: Boolean(scene),
          diagnostics: {
            screenSaver,
            saverElementPresent: Boolean(saver), saverHiddenAttribute: saver?.hasAttribute('hidden') === true,
            saverAriaHidden: saver?.getAttribute('aria-hidden') === 'true', saverDisplay: saverStyle?.display || null,
            saverVisibility: saverStyle?.visibility || null, saverOpacity: saverStyle?.opacity || null,
            saverRect: saverRect ? { x: saverRect.x, y: saverRect.y, width: saverRect.width, height: saverRect.height } : null,
            selectorVisible: entry.selectorVisible === true, characterVisible, locationReady,
            mapKey: location.mapKey || null, x: location.x ?? null, y: location.y ?? null,
            autoControlVisible: isVisible(autoButton), autoPressed: autoPressed || null,
            liveSceneAvailable: Boolean(scene), sceneMapKey: scene?.area || null,
            socketCreated: Boolean(socket), socketReadyState: socket ? socket.readyState : null,
            lifeState: life.lifeState, lifeStateReason: life.lifeStateReason,
            deathEvidence: { hpAvailable: life.hpAvailable, sceneDead: life.sceneDead, reviveButtonVisible: life.reviveButtonVisible, reviveHereVisible: life.reviveHereVisible },
            readinessSource: screenSaver ? 'save-mode-active' : entry.selectorVisible ? 'character-selector' : hudReady ? 'hud-location' : autoReady ? 'auto-control' : sceneReady ? 'active-player-scene' : 'unconfirmed',
          },
        },
      };
    };
    const farmTravelStep = async (anchor) => {
      const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      const scene = game?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      if (!anchor || typeof anchor.mapKey !== 'string' || !anchor.mapKey) return { success: false, reason: 'farm-anchor-unavailable' };
      const readGameAuto = () => scene?.autoPlay === true || (typeof scene?.autoPlay !== 'boolean' && document.getElementById('auto-play')?.getAttribute('aria-pressed') === 'true');
      let gameAutoActive = readGameAuto();
      // While the app walks back to the farm spot the dashboard holds Auto off; if Auto is still on here
      // (e.g. it was switched back on mid-walk), turn it off before moving instead of waiting for it.
      if (gameAutoActive && !autoPolicyEnabled) { applyAutoPolicy(); gameAutoActive = readGameAuto(); }
      const movement = sceneMovementState(scene);
      if (scene && anchor.autoWhileWalking !== true && gameAutoActive && autoPolicyEnabled && !farmDestinationKey && !farmCanvasDestinationKey && !farmWalkKeys.size
        && movement.active && !movement.stalled) {
        return { success: true, arrived: false, reason: 'waiting-for-existing-game-movement' };
      }
      const x = Number(anchor.x); const y = Number(anchor.y); const tolerance = Number(anchor.tolerance ?? 3);
      if (![x, y, tolerance].every(Number.isFinite) || x < 0 || x > 100 || y < 0 || y > 100 || tolerance < 0 || tolerance > 20) return { success: false, reason: 'invalid-farm-anchor' };
      const location = readLocation();
      const normalizeMap = (value) => String(value || '').trim().toLocaleLowerCase();
      const uiMapMatches = sameFarmMap([location.mapKey, location.mapName, location.mapTip], [anchor.mapKey, anchor.mapName]);
      const sceneOnTarget = Boolean(scene?.area) && sameFarmMap([scene.area], [anchor.mapKey, anchor.mapName]);
      const sceneMapMatchesUi = !scene || (!location.mapKey && !sceneOnTarget) || Boolean(location.mapKey) && ([location.mapKey, location.mapName, location.mapTip].some((value) => {
        const ui = normalizeMap(value); const area = normalizeMap(scene.area);
        return ui && area && (ui === area || ui.includes(area) || area.includes(ui) || canonicalFarmMapIdentity(ui) === canonicalFarmMapIdentity(area));
      }) || uiMapMatches === sceneOnTarget);
      // Direction keys get stuck on obstacles, so try a minimap click (the game's own pathfinding to the
      // exact cell) whenever possible, even when the game scene object is not readable.
      const keyWalk = async (minimapReason) => {
        const walked = await travelToFarmAnchor(anchor, true);
        return walked && minimapReason ? { ...walked, minimapReason } : walked;
      };
      if (!scene) {
        if (!uiMapMatches) return await travelToFarmAnchor(anchor, true);
        const minimapTravel = farmMinimapTravel(anchor, location, null);
        if (minimapTravel.handled) return minimapTravel;
        return await keyWalk(minimapTravel.reason || 'minimap-unavailable');
      }
      if (!sceneMapMatchesUi || uiMapMatches !== sceneOnTarget && location.mapKey) {
        releaseFarmWalkKeys(); farmDestinationKey = ''; farmDestinationSentAt = 0; farmDestinationProgressAt = 0; farmDestinationLastPosition = null; farmCanvasDestinationKey = ''; farmCanvasProgressAt = 0; farmCanvasStartPosition = null; farmCanvasRetryCount = 0;
        farmTravelReadyMapKey = '';
        return { success: true, arrived: false, reason: 'waiting-for-map-readback' };
      }
      const readyMapKey = normalizeMap(scene.area);
      if (readyMapKey && readyMapKey !== farmTravelReadyMapKey) {
        releaseFarmWalkKeys();
        farmDestinationKey = ''; farmDestinationSentAt = 0; farmDestinationProgressAt = 0; farmDestinationLastPosition = null; farmDestinationRetryCount = 0;
        farmCanvasDestinationKey = ''; farmCanvasProgressAt = 0; farmCanvasStartPosition = null; farmCanvasRetryCount = 0;
        farmTravelReadyMapKey = readyMapKey;
      }
      const navigation = window[Symbol.for('lumivara.controller.navigation')];
      if (sceneOnTarget) {
        const minimapTravel = farmMinimapTravel(anchor, location, scene);
        if (minimapTravel.handled) return minimapTravel;
        if (!(scene.areaInfo?.width > 0) || !(scene.areaInfo?.height > 0) || ![scene.player?.x, scene.player?.y].every(Number.isFinite) || typeof navigation?.run !== 'function') {
          return uiMapMatches ? await keyWalk(minimapTravel.reason || 'minimap-unavailable') : { success: false, reason: 'scene-navigation-unavailable' };
        }
        releaseFarmWalkKeys();
        const targetX = (Math.floor(x) + 0.5) * 32; const targetY = (Math.floor(y) + 0.5) * 32;
        const distance = Math.hypot(scene.player.x - targetX, scene.player.y - targetY);
        if (Math.abs(scene.player.x - targetX) <= 32 * tolerance && Math.abs(scene.player.y - targetY) <= 32 * tolerance) {
          scene.destination = null; scene.paths?.delete?.(scene.player);
          farmDestinationKey = ''; farmDestinationSentAt = 0; farmDestinationProgressAt = 0; farmDestinationLastPosition = null; farmDestinationRetryCount = 0;
          return { success: true, arrived: true, reason: 'farm-arrival-observed', distance };
        }
        const destinationKey = String(scene.area) + '|' + x + '|' + y;
        const now = Date.now();
        const isNewDestination = farmDestinationKey !== destinationKey;
        if (isNewDestination) { farmDestinationProgressAt = 0; farmDestinationLastPosition = null; farmDestinationRetryCount = 0; }
        if (!isNewDestination && farmDestinationLastPosition
          && Math.hypot(scene.player.x - farmDestinationLastPosition.x, scene.player.y - farmDestinationLastPosition.y) >= 1) {
          farmDestinationLastPosition = { x: scene.player.x, y: scene.player.y }; farmDestinationProgressAt = now; farmDestinationRetryCount = 0;
        }
        if (!isNewDestination && now - farmDestinationProgressAt < 2500) return { success: true, arrived: false, command: 'scene-navigation-move', reason: 'waiting-for-scene-movement', distance };
        if (!isNewDestination && farmDestinationRetryCount >= 3) return { success: false, reason: 'farm-movement-stalled' };
        if (isNewDestination || now - farmDestinationProgressAt >= 2500) {
          try { navigation.run('move', { x: targetX / scene.areaInfo.width, y: targetY / scene.areaInfo.height, resumeAuto: autoPolicyEnabled }); }
          catch { return { success: false, reason: 'scene-navigation-move-failed' }; }
          farmDestinationKey = destinationKey;
          farmDestinationSentAt = now;
          farmDestinationProgressAt = now;
          farmDestinationLastPosition = { x: scene.player.x, y: scene.player.y };
          farmDestinationRetryCount = isNewDestination ? 1 : farmDestinationRetryCount + 1;
        }
        return { success: true, arrived: false, command: 'scene-navigation-move', reason: 'move-requested', distance };
      }
      const trip = scene.townTrip;
      farmDestinationKey = ''; farmDestinationSentAt = 0; farmDestinationProgressAt = 0; farmDestinationLastPosition = null; farmDestinationRetryCount = 0;
      releaseFarmWalkKeys();
      if (typeof trip?.comeBack !== 'function' || typeof scene.tripHost !== 'function' || !Number.isFinite(scene.time?.now)) {
        return location.mapKey && !uiMapMatches
          ? await travelToFarmAnchor(anchor, true)
          : { success: false, reason: 'town-trip-unavailable' };
      }
      trip.comeBack(scene.tripHost(), { area: anchor.mapKey, x, y }, scene.time.now, 'farm');
      return { success: true, arrived: false, command: 'town-trip', reason: 'town-trip-requested' };
    };
    const farmSetReviveMode = () => {
      const controller = window[Symbol.for('lumivara.controller.highPet')];
      if (typeof controller?.setSelfRevive !== 'function') return { success: false, reason: 'town-revive-mode-unavailable' };
      const result = controller.setSelfRevive('town');
      return { success: result?.ok === true, reason: result?.ok === true ? 'town-revive-configured' : 'town-revive-mode-rejected' };
    };
    const farmReviveAtTown = () => {
      const life = readCharacterLifeState();
      if (life.lifeState !== 'dead') return { success: false, reason: 'character-not-confirmed-dead' };
      // A sent request is trusted for 8 s only; if the character is still dead after that, try again with the next method.
      if (townReviveRequestSent && Date.now() - townReviveRequestAt < 8000) return { success: true, reason: 'town-revive-already-requested' };
      const attempt = townReviveAttempts;
      townReviveAttempts += 1;
      const sent = (reason) => { townReviveRequestSent = true; townReviveRequestAt = Date.now(); return { success: true, reason, attempt: attempt + 1 }; };
      const townPattern = /(?:กลับ(?:ไป(?:ยัง)?)?เมือง|คืนชีพ(?:ที่|ใน)เมือง|เกิดใหม่(?:ที่|ใน)เมือง|ฟื้นคืนชีพ(?:ที่|ใน)เมือง|เกิดที่เมือง|(?:return|revive|respawn)\\s+(?:to|at|in)\\s+(?:the\\s+)?(?:town|city)|(?:town|city)\\s+(?:revive|respawn))/i;
      const labelOf = (element) => [element.textContent, element.getAttribute('aria-label'), element.getAttribute('title'), element.getAttribute('data-revive-mode')]
        .map((value) => String(value || '')).join(' ').trim();
      const usable = (element) => {
        const rect = element?.getBoundingClientRect?.();
        return Boolean(element && isVisible(element) && !element.disabled && rect && rect.width > 0 && rect.height > 0);
      };
      const press = (element) => {
        const rect = element.getBoundingClientRect();
        const init = { bubbles: true, cancelable: true, composed: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
        element.dispatchEvent(new PointerEvent('pointerdown', init));
        element.dispatchEvent(new MouseEvent('mousedown', init));
        element.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
        element.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
        element.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
      };
      const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      const scene = game?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      const button = document.getElementById('revive-button');
      const buttonDisabled = Boolean(button && isVisible(button) && button.disabled);
      const townButtons = [...document.querySelectorAll('button, [role="button"]')].filter((element) => element !== button && usable(element) && townPattern.test(labelOf(element)));
      // Methods, rotated on every new attempt: scene API, town button click, town button pointer press, any other visible "town" button.
      const methods = [];
      if (typeof scene?.reviveAtTown === 'function') methods.push('scene');
      if (usable(button)) methods.push('button-click', 'button-press');
      if (townButtons.length) methods.push('town-text-button');
      if (!methods.length) return { success: false, reason: buttonDisabled ? 'town-revive-button-disabled' : 'town-revive-control-unavailable', attempt: attempt + 1 };
      const method = methods[attempt % methods.length];
      try {
        if (method === 'scene') { scene.reviveAtTown(); return sent('town-revive-requested-by-scene'); }
        if (method === 'town-text-button') { townButtons[0].click(); return sent('town-revive-requested-by-town-text-button'); }
        // #revive-button is the town revive. When its label does not say "town", ask the game for town mode first,
        // but click it either way: once in-place revives run out it is the only way back.
        const explicitlyTown = townPattern.test(labelOf(button));
        const configured = explicitlyTown ? { success: true } : farmSetReviveMode();
        if (method === 'button-press') press(button); else button.click();
        return sent(method === 'button-press' ? 'town-revive-requested-by-button-press'
          : explicitlyTown ? 'town-revive-requested-by-button' : configured.success ? 'town-revive-requested-after-mode-confirmation' : 'town-revive-requested-by-button-unconfirmed-mode');
      } catch (error) { return { success: false, reason: 'town-revive-' + method + '-failed: ' + (error instanceof Error ? error.message : String(error)), attempt: attempt + 1 }; }
    };
    const setFarmRange = async (rangeEnabled, rangeRadius, allowBossRoom = false) => {
      if (typeof rangeEnabled !== 'boolean') return { success: false, reason: 'farm-range-enabled-invalid' };
      const radius = Number(rangeRadius);
      if (!Number.isSafeInteger(radius) || radius < 50 || radius > 2000 || (radius - 50) % 10 !== 0) return { success: false, reason: 'farm-range-radius-invalid' };
      const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
      const scene = game?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
      // The extension worldBossEntered gate corresponds to its breach area.
      // A nearby boss mob alone does not prove the player entered the boss flow.
      if (!allowBossRoom && isBreachArea(scene?.area)) return { success: false, deferred: true, reason: 'world-boss-room-active' };
      const enabledInput = document.getElementById('bot-range-enabled');
      const radiusInput = document.getElementById('bot-range-radius');
      if (!enabledInput || typeof enabledInput.checked !== 'boolean' || !radiusInput || radiusInput.tagName !== 'INPUT' || radiusInput.type !== 'number') {
        return { success: false, reason: 'farm-range-controls-unavailable' };
      }
      if (Number(radiusInput.value) !== radius) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(radiusInput, String(radius)); else radiusInput.value = String(radius);
        radiusInput.dispatchEvent(new Event('input', { bubbles: true }));
        radiusInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (enabledInput.checked !== rangeEnabled) enabledInput.click();
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && (Number(radiusInput.value) !== radius || enabledInput.checked !== rangeEnabled)) await new Promise((resolve) => setTimeout(resolve, 50));
      const state = { rangeEnabled: enabledInput.checked, rangeRadius: Number(radiusInput.value) };
      const matches = state.rangeEnabled === rangeEnabled && state.rangeRadius === radius;
      return { success: matches, reason: matches ? 'farm-range-dom-readback-confirmed' : 'farm-range-readback-failed', method: { radius: 'native-value-setter-with-input-change-events', enabled: 'conditional-checkbox-click' }, state };
    };
    const restoreFarmCanvas = () => {
      farmCanvasObserver?.disconnect(); farmCanvasObserver = null;
      let restored = 0;
      for (const [canvas, entry] of removedFarmCanvases) {
        const { placeholder, parent, nextSibling } = entry;
        if (placeholder.parentNode) placeholder.replaceWith(canvas);
        else if (parent?.isConnected) {
          if (nextSibling?.parentNode === parent) parent.insertBefore(canvas, nextSibling);
          else parent.appendChild(canvas);
        } else continue;
        if (canvas.isConnected) { removedFarmCanvases.delete(canvas); restored += 1; }
      }
      return { success: removedFarmCanvases.size === 0, restored, remaining: removedFarmCanvases.size };
    };
    const applyFarmCanvasReduction = () => {
      const apply = () => document.querySelectorAll('canvas').forEach((canvas) => {
        if (canvas.id === 'minimap') return;
        if (removedFarmCanvases.has(canvas)) return;
        const placeholder = document.createComment('lumivara-canvas-disabled');
        const parent = canvas.parentNode;
        const nextSibling = canvas.nextSibling;
        canvas.replaceWith(placeholder); removedFarmCanvases.set(canvas, { placeholder, parent, nextSibling });
      });
      apply();
      if (!farmCanvasObserver && document.documentElement && typeof MutationObserver === 'function') {
        farmCanvasObserver = new MutationObserver(apply);
        farmCanvasObserver.observe(document.documentElement, { childList: true, subtree: true });
      }
      return removedFarmCanvases.size;
    };
    // Party Sync: members must still receive mirrored clicks, and a visibility:hidden canvas
    // is skipped by hit testing. In that mode hide background canvases with opacity instead.
    let backgroundCanvasInputSafe = false;
    const setFarmCanvasBackgrounded = (enabled) => {
      if (enabled) {
        const apply = () => document.querySelectorAll('canvas').forEach((canvas) => {
          if (canvas.id === 'minimap') return;
          if (!backgroundedFarmCanvases.has(canvas)) backgroundedFarmCanvases.set(canvas, {
            visibility: canvas.style.getPropertyValue('visibility'),
            priority: canvas.style.getPropertyPriority('visibility'),
            opacity: canvas.style.getPropertyValue('opacity'),
            opacityPriority: canvas.style.getPropertyPriority('opacity'),
          });
          if (backgroundCanvasInputSafe) canvas.style.setProperty('opacity', '0', 'important');
          else canvas.style.setProperty('visibility', 'hidden', 'important');
        });
        apply();
        if (!farmCanvasBackgroundObserver && document.documentElement && typeof MutationObserver === 'function') {
          farmCanvasBackgroundObserver = new MutationObserver(apply);
          farmCanvasBackgroundObserver.observe(document.documentElement, { childList: true, subtree: true });
        }
        return { success: true, reason: 'background-canvases-hidden-without-detaching', canvasCount: backgroundedFarmCanvases.size };
      }
      farmCanvasBackgroundObserver?.disconnect(); farmCanvasBackgroundObserver = null;
      for (const [canvas, style] of backgroundedFarmCanvases) {
        if (style.visibility) canvas.style.setProperty('visibility', style.visibility, style.priority);
        else canvas.style.removeProperty('visibility');
        if (style.opacity) canvas.style.setProperty('opacity', style.opacity, style.opacityPriority);
        else canvas.style.removeProperty('opacity');
        backgroundedFarmCanvases.delete(canvas);
      }
      return { success: true, reason: 'background-canvas-visibility-restored', canvasCount: document.querySelectorAll('canvas').length };
    };
    const bridge = Object.freeze({
      version: 1,
      handle(request) {
        if (!request || typeof request !== 'object' || typeof request.requestId !== 'string') return { success: false, reason: 'invalid-request' };
        if (request.autoPolicyManaged === true) autoPolicyEnabled = request.autoPolicyEnabled === true;
        if (request.action === 'probe') {
          const socket = window[socketKey];
          const entry = accountEntryState();
          return {
            success: true, requestId: request.requestId, action: 'probe',
            phase: 'probe', timestamp: new Date().toISOString(),
            bridgeInstalled: window.WebSocket === TrackedWebSocket,
            socketCreated: Boolean(socket), socketReadyState: socket ? socket.readyState : null,
            socketOpen: Boolean(socket && socket.readyState === TrackedWebSocket.OPEN),
            characterAvailable: Boolean(document.getElementById('mm-player-name')?.textContent?.trim()),
            gameReady: entry.gameReady === true,
            selectorVisible: entry.selectorVisible === true,
            manualCharacterIndex: readManualCharacterCandidate()?.index ?? null,
          };
        }
        if (request.action === 'accountEntryState') return { success: true, requestId: request.requestId, action: request.action, phase: 'account-entry-state', state: accountEntryState(), timestamp: new Date().toISOString() };
        if (request.action === 'accountClearManualSlot') {
          const candidate = readManualCharacterCandidate();
          const matches = candidate && candidate.index === request.index && candidate.at === request.candidateAt;
          if (matches) clearManualCharacterCandidate();
          return { success: true, requestId: request.requestId, action: request.action, phase: 'manual-slot-candidate', reason: matches ? 'candidate-cleared' : 'candidate-changed', timestamp: new Date().toISOString() };
        }
        if (request.action === 'accountClickStart') {
          const state = accountEntryState();
          if (state.gameReady || state.selectorVisible) return { success: false, requestId: request.requestId, action: request.action, phase: 'start-game', reason: 'start-surface-unavailable', timestamp: new Date().toISOString() };
          const candidates = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')]
            .filter((element) => isVisible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true')
            .filter((element) => { const label = String(element.value || element.textContent || element.getAttribute('aria-label') || '').trim().toLocaleLowerCase(); return label === 'start' || label === 'เริ่มเกม'; });
          if (!candidates.length) return { success: false, requestId: request.requestId, action: request.action, phase: 'start-game', reason: 'start-button-unavailable', timestamp: new Date().toISOString() };
          if (candidates.length > 1) return { success: false, requestId: request.requestId, action: request.action, phase: 'start-game', reason: 'start-button-ambiguous', timestamp: new Date().toISOString() };
          candidates[0].click();
          return { success: true, requestId: request.requestId, action: request.action, phase: 'start-game', reason: 'start-clicked', timestamp: new Date().toISOString() };
        }
        if (request.action === 'accountSelectCharacter') {
          const state = accountEntryState();
          if (!state.selectorVisible) return { success: false, requestId: request.requestId, action: request.action, phase: 'account-login-slot', reason: 'character-selector-unavailable', timestamp: new Date().toISOString() };
          const slots = [...document.querySelectorAll('button.char-slot[role="option"]')].filter(isVisible);
          const target = slots[Number(request.index)];
          if (!Number.isSafeInteger(Number(request.index)) || !target || target.disabled || target.getAttribute('aria-disabled') === 'true') {
            return { success: false, requestId: request.requestId, action: request.action, phase: 'account-login-slot', reason: 'character-slot-' + (Number(request.index) + 1) + '-unavailable', timestamp: new Date().toISOString() };
          }
          clearManualCharacterCandidate();
          target.click(); target.click();
          if (typeof MouseEvent === 'function') target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
          return { success: true, requestId: request.requestId, action: request.action, phase: 'account-login-slot', reason: 'character-slot-clicked', timestamp: new Date().toISOString() };
        }
        if (request.action === 'readFarmPoint') {
          const point = readLocation();
          return point.error
            ? { success: false, requestId: request.requestId, action: 'readFarmPoint', phase: 'read-location', reason: point.error, timestamp: new Date().toISOString() }
            : { success: true, requestId: request.requestId, action: 'readFarmPoint', phase: 'read-location', reason: 'location-read', timestamp: new Date().toISOString(), point };
        }
        if (request.action === 'resetFarmMeter') return resetFarmMeter().then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'farm-meter-reset', timestamp: new Date().toISOString() }));
        if (request.action === 'passiveState') return { success: true, requestId: request.requestId, action: request.action, state: readPassives(), timestamp: new Date().toISOString() };
        if (request.action === 'passiveApply') return applyPassives(request.skills, request.classId).then((result) => ({ ...result, requestId: request.requestId, action: request.action, timestamp: new Date().toISOString() }));
        if (request.action === 'buffState') return { success: true, requestId: request.requestId, action: request.action, phase: 'read-state', state: buffState(), timestamp: new Date().toISOString() };
        if (request.action === 'pkState') return { success: true, requestId: request.requestId, action: request.action, phase: 'pk-read-state', state: { ...pkState(), farmArea: readFarmArea(request.farmArea), lastDeath: readLastDeath(request.farmArea) }, timestamp: new Date().toISOString() };
        if (request.action === 'pkSelectClass') {
          if (typeof request.classId !== 'string' || !/^[a-z0-9]+$/.test(request.classId)) return { success: false, requestId: request.requestId, action: request.action, phase: 'pk-class-select', reason: 'invalid-class-id', timestamp: new Date().toISOString() };
          const state = pkState();
          if (!state.ready) return { success: false, requestId: request.requestId, action: request.action, phase: 'pk-class-select', reason: state.readyReason || 'class-switch-not-ready', timestamp: new Date().toISOString() };
          if (!new Set(['swordman', 'mage', 'archer', 'acolyte', 'merchant', 'thief', 'mamushi', 'nekobaku', 'kensei', 'ironfist', 'king', 'sinister', 'harvestknight']).has(request.classId)) return { success: false, requestId: request.requestId, action: request.action, phase: 'pk-class-select', reason: 'class-id-unsupported', method: 'packet', classId: request.classId, timestamp: new Date().toISOString() };
          const returnFarm = request.keepReturn === true ? gameReturnFarm(activeGameScene()) : null; // read before the switch can end it
          const plainWalk = request.keepReturn === true && plainWalkActive(activeGameScene());
          const sent = sendAllowedPacket({ type: 'changeClass', classId: request.classId });
          if (!sent) return { success: false, requestId: request.requestId, action: request.action, phase: 'pk-class-select', reason: 'class-packet-unavailable', method: 'packet', classId: request.classId, timestamp: new Date().toISOString() };
          const returnKept = keepGameReturn(returnFarm, request.restartReturn === true);
          const walkKept = keepPlainWalk(plainWalk);
          return { success: true, returnKept, walkKept, requestId: request.requestId, action: request.action, phase: 'pk-class-select', reason: 'class-packet-sent', method: 'packet', classId: request.classId, timestamp: new Date().toISOString() };
        }
        if (request.action === 'farmState') return { success: true, requestId: request.requestId, action: request.action, phase: 'read-farm-state', state: farmState(), timestamp: new Date().toISOString() };
        if (request.action === 'worldBossState') return worldBossState().then((state) => ({ ...state, requestId: request.requestId, action: request.action, phase: 'world-boss-read-state', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossEntryCheck') return worldBossEntryCheck().then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-entry-check', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossEnterButtonRect') return worldBossEnterButtonRect().then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-enter-rect', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossWaitMove') return waitForBreachMove(Number(request.ms) || 6000).then((moved) => ({ success: true, moved, requestId: request.requestId, action: request.action, phase: 'world-boss-wait-move', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossEnter') return worldBossEnter(request.method, request.force === true).then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-enter', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossEnsureAuto') return worldBossEnsureAuto().then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-auto', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossPrepareReturn') return worldBossPrepareReturn().then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-return-preparation', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossWalkToBoss') return { ...worldBossWalkToBoss(request.leg), target: readTargetFrame(), bossName: (() => { const sc = bossScene(); const b = Object.values(sc?.mobs || {}).find((mob) => mob?.body?.getData?.('worldBoss') === true); return String(b?.name || b?.displayName || b?.body?.getData?.('name') || ''); })(), requestId: request.requestId, action: request.action, phase: 'world-boss-walk-to-boss', timestamp: new Date().toISOString() };
        if (request.action === 'worldBossApproach') return { ...worldBossApproach(), requestId: request.requestId, action: request.action, phase: 'world-boss-approach', timestamp: new Date().toISOString() };
        if (request.action === 'worldBossRevive') return worldBossRevive(request.attempt).then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-revive', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossWalkCenter') return worldBossWalkCenter(request.ms).then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-walk-center', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossPosition') { const loc = readLocation(false); return { success: Number.isFinite(loc?.y), x: loc?.x, y: loc?.y, requestId: request.requestId, action: request.action, phase: 'world-boss-position', timestamp: new Date().toISOString() }; }
        if (request.action === 'worldBossLowRender') return { ...worldBossLowRender(request.enabled, request.fps), requestId: request.requestId, action: request.action, phase: 'world-boss-low-render', timestamp: new Date().toISOString() };
        if (request.action === 'setDrawingPaused') return { ...setDrawingPaused(request.paused), requestId: request.requestId, action: request.action, phase: 'drawing', timestamp: new Date().toISOString() };
        if (request.action === 'worldBossHoldW') return { ...worldBossHoldW(request.maxY, request.release), requestId: request.requestId, action: request.action, phase: 'world-boss-hold-w', timestamp: new Date().toISOString() };
        if (request.action === 'worldBossAutoOff') return { ...worldBossAutoOff(), requestId: request.requestId, action: request.action, phase: 'world-boss-auto-off', timestamp: new Date().toISOString() };
        if (request.action === 'worldBossExit') return worldBossExit().then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-exit', timestamp: new Date().toISOString() }));
        if (request.action === 'worldBossSetRange') return setFarmRange(request.rangeEnabled, request.rangeRadius, true).then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'world-boss-range', timestamp: new Date().toISOString() }));
        if (request.action === 'dashboardAccessState') return { ...dashboardAccessState(), requestId: request.requestId, action: request.action, phase: 'dashboard-game-access-state', timestamp: new Date().toISOString() };
        if (request.action === 'farmScreenSaverUnlockGeometry') return { ...screenSaverUnlockGeometry(), requestId: request.requestId, action: request.action, phase: 'read-save-mode-unlock-geometry', timestamp: new Date().toISOString() };
        if (request.action === 'farmMinimapFrame') return { ...readMinimapFrame(), requestId: request.requestId, action: request.action, phase: 'minimap-frame', timestamp: new Date().toISOString() };
        if (request.action === 'farmMinimapClick') return { ...farmMinimapClick(request.frame, request.xFraction, request.yFraction), requestId: request.requestId, action: request.action, phase: 'minimap-click', timestamp: new Date().toISOString() };
        if (request.action === 'farmTravelStep') return farmTravelStep(request.anchor).then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'farm-travel-step', timestamp: new Date().toISOString() }));
        if (request.action === 'farmReleaseWalkKeys') { releaseFarmWalkKeys(); return { success: true, requestId: request.requestId, action: request.action, phase: 'farm-movement-cleanup', reason: 'farm-walk-keys-released', timestamp: new Date().toISOString() }; }
        if (request.action === 'farmMoveChannel') return (async () => {
          // Move to another normal channel (same region, SEA when unknown) with the channel-picker packet.
          const channel = Number(request.channel);
          const done = (success, reason) => ({ success, requestId: request.requestId, action: request.action, phase: 'channel-readback', reason, channel, timestamp: new Date().toISOString() });
          if (!Number.isSafeInteger(channel) || channel <= 0) return done(false, 'invalid-channel');
          const before = readLocation();
          if (before.channel === channel && before.channelType === 'normal') return done(true, 'channel-already-current');
          const region = socketChannelState.region || 'sea';
          if (!sendAllowedPacket({ type: 'channel', channel, region })) return done(await selectBuffChannel(channel, 'normal'), 'channel-picker-used');
          const deadline = Date.now() + 8000;
          let stable = 0;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 200));
            const point = readLocation();
            stable = point.channel === channel && point.channelType === 'normal' ? stable + 1 : 0;
            if (stable >= 3) return done(true, 'channel-moved-by-packet');
          }
          return done(false, 'channel-move-unconfirmed');
        })();
        if (request.action === 'farmForgetMovementOwnership') {
          releaseFarmWalkKeys(); farmDestinationKey = ''; farmDestinationSentAt = 0; farmDestinationProgressAt = 0; farmDestinationLastPosition = null; farmDestinationRetryCount = 0;
          farmCanvasDestinationKey = ''; farmCanvasProgressAt = 0; farmCanvasStartPosition = null; farmCanvasRetryCount = 0;
          return { success: true, requestId: request.requestId, action: request.action, phase: 'farm-movement-cleanup', reason: 'app-movement-ownership-reset', timestamp: new Date().toISOString() };
        }
        if (request.action === 'farmUnlockScreenSaver') return unlockScreenSaver().then((success) => ({ success, requestId: request.requestId, action: request.action, phase: 'unlock-screen-saver', reason: success ? 'unlock-dragged' : 'unlock-control-unavailable', timestamp: new Date().toISOString() }));
        if (request.action === 'farmSetReviveMode') return { ...farmSetReviveMode(), requestId: request.requestId, action: request.action, phase: 'configure-revive', timestamp: new Date().toISOString() };
        if (request.action === 'farmAutoBuffItems') {
          // Buff items the game shows as chips in #status-bar. A chip with class
          // "expired" is a fading leftover and does not count as an active buff.
          const BUFF_ITEMS = {
            divine_scroll: { alts: ['divine scroll'] },
            berserk_potion: { alts: ['เร่งความเร็ว', 'haste'] },
          };
          const stamp = { requestId: request.requestId, action: request.action, phase: 'auto-buff-items', timestamp: new Date().toISOString() };
          const items = (Array.isArray(request.items) ? request.items : []).filter((item) => Object.hasOwn(BUFF_ITEMS, item));
          const name = document.getElementById('mm-player-name');
          if (!name?.textContent?.trim()) return { success: false, reason: 'game-not-ready', used: [], ...stamp };
          if (readCharacterLifeState().lifeState !== 'alive') return { success: false, reason: 'character-not-alive', used: [], ...stamp };
          const bar = document.getElementById('status-bar');
          if (!bar) return { success: false, reason: 'status-bar-unavailable', used: [], ...stamp };
          const active = new Set();
          for (const chip of bar.querySelectorAll('.status-chip')) {
            if (chip.classList.contains('expired')) continue;
            const img = chip.querySelector('img');
            const alt = String(img?.getAttribute('alt') || '').trim().toLocaleLowerCase();
            const src = String(img?.getAttribute('src') || '');
            for (const [item, spec] of Object.entries(BUFF_ITEMS)) {
              if (src.includes('/items/' + item + '.') || spec.alts.includes(alt)) active.add(item);
            }
          }
          const used = [];
          const failed = [];
          for (const item of items) {
            if (active.has(item)) continue;
            if (sendAllowedPacket({ type: 'use', item })) used.push(item); else failed.push(item);
          }
          return { success: failed.length === 0, reason: failed.length ? 'packet-send-failed' : used.length ? 'buff-items-used' : 'buffs-active', used, failed, active: [...active], ...stamp };
        }
        if (request.action === 'farmDash') {
          // Same order as my-game-helper requestDashFromPage(): press the game's own Dash button
          // (#mobile-btn-dash) when it exists; only without it fall back to the scene's dash().
          const dashButton = document.querySelector('#mobile-btn-dash');
          if (dashButton) {
            if (dashButton.disabled || dashButton.getAttribute('aria-disabled') === 'true') {
              return { success: false, requestId: request.requestId, action: request.action, phase: 'dash', reason: 'dash-button-unavailable', timestamp: new Date().toISOString() };
            }
            const options = { bubbles: true, cancelable: true, view: window };
            if (typeof PointerEvent === 'function') dashButton.dispatchEvent(new PointerEvent('pointerdown', options));
            dashButton.dispatchEvent(new MouseEvent('mousedown', options));
            if (typeof PointerEvent === 'function') dashButton.dispatchEvent(new PointerEvent('pointerup', options));
            dashButton.dispatchEvent(new MouseEvent('mouseup', options));
            dashButton.dispatchEvent(new MouseEvent('click', options));
            return { success: true, requestId: request.requestId, action: request.action, phase: 'dash', reason: 'dash-button-pressed', timestamp: new Date().toISOString() };
          }
          const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
          const scene = game?.scene?.getScenes?.(true)?.find((row) => row.player && typeof row.dash === 'function') || null;
          if (!scene) return { success: false, requestId: request.requestId, action: request.action, phase: 'dash', reason: 'dash-scene-unavailable', timestamp: new Date().toISOString() };
          try { scene.dash(); return { success: true, requestId: request.requestId, action: request.action, phase: 'dash', reason: 'sent-by-game-controller', timestamp: new Date().toISOString() }; }
          catch (error) { return { success: false, requestId: request.requestId, action: request.action, phase: 'dash', reason: error instanceof Error ? error.message : String(error), timestamp: new Date().toISOString() }; }
        }
        if (request.action === 'farmSetCanvas') {
          if (request.enabled === true) {
            const life = readCharacterLifeState();
            if (!document.getElementById('mm-player-name') || life.lifeState !== 'alive' || !document.querySelector('canvas:not(#minimap)')) return { success: false, requestId: request.requestId, action: request.action, phase: 'canvas', reason: 'game-not-ready', timestamp: new Date().toISOString() };
            restoreFarmCanvas(); const count = applyFarmCanvasReduction(); return { success: true, requestId: request.requestId, action: request.action, phase: 'canvas', reason: 'canvases-replaced-with-placeholders', canvasCount: count, timestamp: new Date().toISOString() };
          }
          const restored = restoreFarmCanvas();
          const canvasCount = document.querySelectorAll('canvas').length;
          return { success: restored.success, requestId: request.requestId, action: request.action, phase: 'canvas', reason: restored.success ? 'original-canvases-restored' : 'original-canvas-parent-unavailable', canvasCount, restoredCount: restored.restored, remainingCount: restored.remaining, timestamp: new Date().toISOString() };
        }
        if (request.action === 'packetCaptureStart') {
          Object.assign(packetCapture, { enabled: true, startedAt: Date.now(), packets: [], inputs: [], dropped: 0 });
          return { success: true, requestId: request.requestId, action: request.action, phase: 'packet-capture', reason: 'capture-started', timestamp: new Date().toISOString() };
        }
        if (request.action === 'packetCaptureStop') {
          const captured = { startedAt: packetCapture.startedAt, stoppedAt: Date.now(), packets: packetCapture.packets, inputs: packetCapture.inputs, dropped: packetCapture.dropped };
          Object.assign(packetCapture, { enabled: false, packets: [], inputs: [], dropped: 0 });
          return { success: true, requestId: request.requestId, action: request.action, phase: 'packet-capture', reason: 'capture-stopped', captured, timestamp: new Date().toISOString() };
        }
        if (request.action === 'partySyncCanvasInput') {
          const wasBackgrounded = Boolean(farmCanvasBackgroundObserver) || backgroundedFarmCanvases.size > 0;
          if (wasBackgrounded) setFarmCanvasBackgrounded(false);
          backgroundCanvasInputSafe = request.enabled === true;
          const result = wasBackgrounded ? setFarmCanvasBackgrounded(true) : { success: true, reason: 'canvas-not-backgrounded' };
          return { ...result, requestId: request.requestId, action: request.action, phase: 'canvas-input', inputSafe: backgroundCanvasInputSafe, timestamp: new Date().toISOString() };
        }
        if (request.action === 'farmSetCanvasBackgrounded') {
          const result = setFarmCanvasBackgrounded(request.enabled === true);
          return { ...result, requestId: request.requestId, action: request.action, phase: 'canvas-background', timestamp: new Date().toISOString() };
        }
        if (request.action === 'farmSetRange') return setFarmRange(request.rangeEnabled, request.rangeRadius).then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: result.deferred ? 'range-deferred' : 'range-readback', timestamp: new Date().toISOString() }));
        if (request.action === 'farmRevive') {
          return { ...farmReviveAtTown(), requestId: request.requestId, action: request.action, phase: 'revive', timestamp: new Date().toISOString() };
        }
        if (request.action === 'farmToggleControl') {
          if (request.name === 'screen-saver') return (async () => {
            const before = isScreenSaverActive();
            if (!clickBuffControl('screen-saver')) return { success: false, requestId: request.requestId, action: request.action, phase: 'screen-saver-click', reason: 'control-unavailable', timestamp: new Date().toISOString() };
            const deadline = Date.now() + 3000;
            while (Date.now() < deadline) {
              const active = isScreenSaverActive();
              if (active !== before) return { success: true, requestId: request.requestId, action: request.action, phase: 'screen-saver-readback', reason: active ? 'screen-saver-enabled' : 'screen-saver-disabled', active, timestamp: new Date().toISOString() };
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            return { success: false, requestId: request.requestId, action: request.action, phase: 'screen-saver-readback', reason: 'screen-saver-state-unchanged', active: isScreenSaverActive(), timestamp: new Date().toISOString() };
          })();
          const ok = request.name === 'auto-play' ? false : clickBuffControl(request.name);
          return { success: ok, requestId: request.requestId, action: request.action, phase: 'farm-control', reason: request.name === 'auto-play' ? 'auto-controlled-by-dashboard-policy' : ok ? 'control-clicked' : 'control-unavailable', timestamp: new Date().toISOString() };
        }
        if (request.action === 'farmShortcutAdjacentChannel') return (async () => {
          const direction = request.direction === -1 ? -1 : request.direction === 1 ? 1 : 0;
          const readChannel = () => {
            for (const selector of ['#minimap-channel .channel-badge', '#minimap-channel .ch-channel', '.ch-channel', '#minimap-channel']) {
              for (const element of document.querySelectorAll(selector)) {
                if (element.hidden || element.getAttribute('aria-hidden') === 'true') continue;
                for (const text of [element.textContent, element.getAttribute('aria-label'), element.getAttribute('title')]) {
                  const value = String(text || '');
                  const match = value.match(/(?:\\bPK(?:\\s*[·.-]?\\s*CH)?|\\b(?:CH|Channel)|ช่องที่|แชแนล)\\s*[:#-]?\\s*(\\d+)/i);
                  if (!match) continue;
                  const channel = Number(match[1]);
                  if (!Number.isSafeInteger(channel) || channel <= 0) continue;
                  const contextText = element.closest('#minimap-channel')?.textContent || '';
                  const isPk = /\\bPK\\b/i.test(value) || /\\bPK\\b/i.test(contextText)
                    || element.classList.contains('channel-pk') || Boolean(element.closest('.channel-pk'));
                  return { channel, channelType: isPk ? 'pk' : 'normal' };
                }
              }
            }
            return null;
          };
          const current = readChannel();
          if (!direction) return { success: false, requestId: request.requestId, action: request.action, phase: 'channel-validate', reason: 'invalid-direction', timestamp: new Date().toISOString() };
          if (!Number.isSafeInteger(current?.channel) || !current?.channelType) return { success: false, requestId: request.requestId, action: request.action, phase: 'channel-read', reason: 'current-channel-unavailable', timestamp: new Date().toISOString() };
          // Fast path: normal channels in a known region switch by sending the same packet the
          // channel picker sends. PK channels and unknown regions keep the picker flow below.
          const badgeRegion = (() => {
            const badge = document.querySelector('#minimap-channel');
            const text = [badge?.getAttribute('data-region'), badge?.querySelector('.channel-badge')?.getAttribute('data-region'),
              badge?.querySelector('.channel-badge')?.getAttribute('title'), badge?.textContent].filter(Boolean).join(' ').toUpperCase();
            const codes = { SEA: 'sea', EA: 'ne', EU: 'eur', NA: 'nam', AU: 'oc' };
            for (const word of text.split(/[^A-Z]+/)) if (codes[word]) return codes[word];
            return '';
          })();
          const packetRegion = socketChannelState.region && socketChannelState.channel === current.channel ? socketChannelState.region : badgeRegion;
          const directTarget = current.channel + direction;
          const countKnown = socketChannelState.channelCount > 0;
          if (current.channelType === 'normal' && packetRegion && directTarget >= 1
            && (!countKnown || directTarget <= socketChannelState.channelCount)
            && sendAllowedPacket({ type: 'channel', channel: directTarget, region: packetRegion })) {
            const directBy = Date.now() + 4000;
            let directSamples = 0;
            while (Date.now() < directBy) {
              await new Promise((resolve) => setTimeout(resolve, 150));
              const latest = readChannel();
              directSamples = latest?.channel === directTarget && latest?.channelType === 'normal' ? directSamples + 1 : 0;
              if (directSamples >= 2) return { success: true, requestId: request.requestId, action: request.action, phase: 'channel-readback', reason: 'adjacent-channel-confirmed-by-packet', channel: directTarget, channelType: 'normal', region: packetRegion, timestamp: new Date().toISOString() };
            }
            const afterDirect = readChannel();
            if (afterDirect?.channel !== current.channel || afterDirect?.channelType !== current.channelType) {
              return { success: false, requestId: request.requestId, action: request.action, phase: 'channel-readback', reason: 'channel-packet-readback-mismatch', channel: afterDirect?.channel ?? null, timestamp: new Date().toISOString() };
            }
            // Packet was ignored (e.g. channel does not exist); fall back to the picker.
          }
          const opener = document.querySelector('#minimap-channel .channel-badge');
          if (!opener) return { success: false, requestId: request.requestId, action: request.action, phase: 'channel-open', reason: 'channel-selector-unavailable', timestamp: new Date().toISOString() };
          const visible = (element) => {
            for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
              const style = getComputedStyle(node);
              if (node.hidden || node.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden') return false;
            }
            return Boolean(element);
          };
          const visibleChoices = () => [...document.querySelectorAll('.channel-grid .channel-cell')].filter(visible);
          if (!visibleChoices().length) opener.click();
          const deadline = Date.now() + 15000;
          let target = null;
          let choices = visibleChoices();
          while (Date.now() < deadline && !choices.length) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            choices = visibleChoices();
          }
          if (!choices.length) return { success: false, requestId: request.requestId, action: request.action, phase: 'channel-select', reason: 'channel-list-unavailable', timestamp: new Date().toISOString() };
          const candidates = choices.filter((button) => {
              const number = Number(button.querySelector('.channel-num')?.textContent?.trim());
              return Number.isSafeInteger(number) && number > 0 && !button.disabled
                && button.classList.contains('channel-pk') === (current.channelType === 'pk')
                && (number - current.channel) * direction > 0;
            }).sort((a, b) => direction * (Number(a.querySelector('.channel-num')?.textContent) - Number(b.querySelector('.channel-num')?.textContent)));
          target = candidates[0] || null;
          if (!target) return { success: false, requestId: request.requestId, action: request.action, phase: 'channel-select', reason: 'adjacent-channel-unavailable', timestamp: new Date().toISOString() };
          const number = Number(target.querySelector('.channel-num')?.textContent?.trim());
          const latestBeforeClick = readChannel();
          if (latestBeforeClick?.channel !== current.channel || latestBeforeClick?.channelType !== current.channelType) return { success: false, requestId: request.requestId, action: request.action, phase: 'channel-select', reason: 'channel-changed-before-selection', timestamp: new Date().toISOString() };
          target.click();
          const verifyBy = Date.now() + 15000;
          let stableSamples = 0;
          while (Date.now() < verifyBy) {
            const latest = readChannel();
            stableSamples = latest?.channel === number && latest?.channelType === current.channelType ? stableSamples + 1 : 0;
            if (stableSamples >= 3) return { success: true, requestId: request.requestId, action: request.action, phase: 'channel-readback', reason: 'adjacent-channel-confirmed', channel: number, channelType: current.channelType, timestamp: new Date().toISOString() };
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
          return { success: false, requestId: request.requestId, action: request.action, phase: 'channel-readback', reason: 'channel-readback-failed', channel: number, timestamp: new Date().toISOString() };
        })();
        if (request.action === 'farmSetAuto') {
          const result = applyAutoPolicy();
          return { success: result.success, requestId: request.requestId, action: request.action, phase: 'farm-control', reason: result.reason, timestamp: new Date().toISOString() };
        }
        if (request.action === 'farmStop') return (async () => {
          stopReturnKeeper(); keepPlainWalk(false);
          buffActionEpoch += 1; releaseWalkKeys(); releaseFarmWalkKeys(); pendingMapKey = ''; walkProgressPosition = null; walkProgressCheckedAt = 0; farmDestinationKey = ''; farmDestinationSentAt = 0; farmCanvasDestinationKey = ''; farmCanvasProgressAt = 0; farmCanvasStartPosition = null;
          const game = window[Symbol.for('lumivara.controller.visualLabGame')]?.();
          const scene = game?.scene?.getScenes?.(true)?.find((row) => row.player) || null;
          if (scene) { scene.destination = null; scene.paths?.delete?.(scene.player); }
          applyAutoPolicy();
          const lock = document.getElementById('auto-lock');
          if (lock?.getAttribute('aria-pressed') === 'true') {
            clickBuffControl('auto-lock');
            const deadline = Date.now() + 3000;
            while (Date.now() < deadline && lock.getAttribute('aria-pressed') !== 'false') await new Promise((resolve) => setTimeout(resolve, 50));
            if (lock.getAttribute('aria-pressed') !== 'false') return { success: false, requestId: request.requestId, action: request.action, phase: 'farm-cleanup', reason: 'lock-readback-failed', timestamp: new Date().toISOString() };
          }
          return { success: true, requestId: request.requestId, action: request.action, phase: 'farm-cleanup', reason: 'navigation-cleared-policy-auto-and-lock-disabled-and-keys-released', timestamp: new Date().toISOString() };
        })();
        if (request.action === 'buffClick') {
          const ok = clickBuffControl(request.name, request.index);
          return { success: ok, requestId: request.requestId, action: request.action, phase: 'click', reason: ok ? 'clicked' : 'control-unavailable', timestamp: new Date().toISOString() };
        }
        if (request.action === 'buffToggleControl') {
          const ok = request.name === 'auto-play' ? false : clickBuffControl(request.name);
          return { success: ok, requestId: request.requestId, action: request.action, phase: 'toggle-control', reason: request.name === 'auto-play' ? 'auto-controlled-by-dashboard-policy' : ok ? 'toggled' : 'control-unavailable', timestamp: new Date().toISOString() };
        }
        if (request.action === 'buffPacket') {
          const ok = sendAllowedPacket(request.payload);
          return { success: ok, requestId: request.requestId, action: request.action, phase: 'packet-send', reason: ok ? 'packet-sent' : 'packet-not-allowed-or-socket-unavailable', timestamp: new Date().toISOString() };
        }
        if (request.action === 'buffSelectChannel') return selectBuffChannel(Number(request.channel), request.channelType === 'pk' ? 'pk' : 'normal').then((success) => ({ success, requestId: request.requestId, action: request.action, phase: 'channel-readback', reason: success ? 'channel-ready' : 'channel-unavailable', timestamp: new Date().toISOString() }));
        if (request.action === 'buffDoubleClickCharacter') {
          const slots = [...document.querySelectorAll('button.char-slot[role="option"]')].filter(isVisible);
          const target = slots[Number(request.index)];
          if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return { success: false, requestId: request.requestId, action: request.action, phase: 'login-slot', reason: 'character-slot-' + (Number(request.index) + 1) + '-unavailable', timestamp: new Date().toISOString() };
          clearManualCharacterCandidate();
          target.click(); target.click();
          if (typeof MouseEvent === 'function') target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
          return { success: true, requestId: request.requestId, action: request.action, phase: 'login-slot', reason: 'character-slot-clicked', timestamp: new Date().toISOString() };
        }
        if (request.action === 'buffFollowFirstPartyChannel') return followFirstPartyChannel().then((success) => ({ success, requestId: request.requestId, action: request.action, phase: 'party-channel-readback', reason: success ? 'party-channel-followed' : 'party-channel-unavailable', timestamp: new Date().toISOString() }));
        if (request.action === 'buffUnlockScreenSaver') return unlockScreenSaver().then((success) => ({ success, requestId: request.requestId, action: request.action, phase: 'unlock-screen-saver', reason: success ? 'unlock-dragged' : 'unlock-control-unavailable', timestamp: new Date().toISOString() }));
        if (request.action === 'buffTravelStep') return travelToFarmAnchor(request.anchor).then((result) => ({ ...result, requestId: request.requestId, action: request.action, phase: 'travel-to-farm-anchor', timestamp: new Date().toISOString() }));
        if (request.action === 'buffReleaseWalkKeys') { releaseWalkKeys(); return { success: true, requestId: request.requestId, action: request.action, phase: 'travel-cleanup', reason: 'walk-keys-released', timestamp: new Date().toISOString() }; }
        if (request.action === 'buffStop') return (async () => {
          buffActionEpoch += 1;
          releaseWalkKeys();
          pendingMapKey = ''; walkProgressPosition = null; walkProgressCheckedAt = 0;
          for (const id of ['auto-lock']) {
            const button = document.getElementById(id);
            if (!button || button.getAttribute('aria-pressed') !== 'true') continue;
            const options = { bubbles: true, cancelable: true, view: window };
            if (typeof PointerEvent === 'function') button.dispatchEvent(new PointerEvent('pointerdown', options));
            button.dispatchEvent(new MouseEvent('mousedown', options));
            if (typeof PointerEvent === 'function') button.dispatchEvent(new PointerEvent('pointerup', options));
            button.dispatchEvent(new MouseEvent('mouseup', options)); button.dispatchEvent(new MouseEvent('click', options));
            const deadline = Date.now() + 10000;
            while (Date.now() < deadline && button.getAttribute('aria-pressed') !== 'false') await new Promise((resolve) => setTimeout(resolve, 50));
            if (button.getAttribute('aria-pressed') !== 'false') return { success: false, requestId: request.requestId, action: request.action, phase: 'stop-controls', reason: id + '-readback-failed', timestamp: new Date().toISOString() };
          }
          return { success: true, requestId: request.requestId, action: request.action, phase: 'stop-cleanup', reason: 'controls-disabled-and-keys-released', timestamp: new Date().toISOString() };
        })();
        return { success: false, requestId: request.requestId, action: String(request.action || ''), phase: 'dispatch', reason: 'unsupported-action', timestamp: new Date().toISOString() };
      },
    });
    Object.defineProperty(window, bridgeKey, { value: bridge, configurable: false, enumerable: false, writable: false });
  })();`;
}

function sendCommandWithTimeout(debuggerApi, method, params, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('bridge-request-timeout')), timeoutMs);
    debuggerApi.sendCommand(method, params).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function installEarlyPageBridge(webContents) {
  const debuggerApi = webContents.debugger;
  if (debuggerApi.isAttached()) throw new Error('webContents debugger is already attached');
  debuggerApi.attach('1.3');
  try {
    await sendCommandWithTimeout(debuggerApi, 'Page.enable');
    await sendCommandWithTimeout(debuggerApi, 'Runtime.enable');
    const { identifier } = await sendCommandWithTimeout(debuggerApi, 'Page.addScriptToEvaluateOnNewDocument', {
      // Lab Loop goes first: the bridge checks that its own WebSocket class is the outermost one.
      source: labLoopPageSource() + pageBridgeSource(),
      // Omitting worldName executes in the page's main world.
    });
    return { identifier, dispose: async () => {
      if (!debuggerApi.isAttached()) return;
      try { await sendCommandWithTimeout(debuggerApi, 'Page.removeScriptToEvaluateOnNewDocument', { identifier }, 1000); } catch {}
      if (debuggerApi.isAttached()) debuggerApi.detach();
    } };
  } catch (error) {
    if (debuggerApi.isAttached()) debuggerApi.detach();
    throw error;
  }
}

async function loadWithEarlyPageBridge(webContents, gameUrl) {
  // Electron may defer CDP responses until the target has navigated. Establish
  // an empty document first, then await script registration before loading game code.
  await webContents.loadURL('about:blank');
  const lifecycle = await installEarlyPageBridge(webContents);
  const navigation = webContents.loadURL(gameUrl);
  navigation.catch(() => {});
  return { lifecycle, navigation };
}

function evaluateBridgeRequest(debuggerApi, request, timeoutMs = 5000) {
  const encoded = JSON.stringify(request);
  const expression = `(() => { const bridge = window[Symbol.for('app-lumivara.pageBridge')]; return bridge ? bridge.handle(${encoded}) : { success: false, requestId: ${JSON.stringify(request.requestId)}, action: ${JSON.stringify(request.action)}, phase: 'probe', reason: 'bridge-unavailable', timestamp: new Date().toISOString() }; })()`;
  return sendCommandWithTimeout(debuggerApi, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  }, timeoutMs).then((response) => {
    const result = response.result?.value;
    if (result?.requestId !== request.requestId) throw new Error('bridge-response-mismatch');
    return result;
  });
}

// A character-slot click can trigger a full document navigation inside the
// same task. CDP may then lose Runtime.evaluate's return value even though both
// extension-equivalent clicks ran. Reconcile that one action through fresh
// game-state reads; never report login success without observing the game UI.
async function dispatchLoginAndConfirm({ dispatch, readState, isCurrent = () => true, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs = 30000 }) {
  let dispatchResult = null;
  let dispatchError = null;
  try {
    dispatchResult = await dispatch();
  } catch (error) {
    dispatchError = error;
  }
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  if (dispatchResult?.success === false && dispatchResult.reason !== 'bridge-unavailable') return dispatchResult;

  const deadline = now() + timeoutMs;
  while (isCurrent() && now() < deadline) {
    try {
      const state = await readState();
      if (!isCurrent()) return { success: false, reason: 'cancelled' };
      if (state?.gameReady === true) {
        return { success: true, phase: 'login-slot', reason: 'character-login-observed', state };
      }
    } catch {
      // Loading documents have no bridge yet; keep polling until the bounded
      // readiness window closes, while the controller generation stays live.
    }
    await sleep(100);
  }
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  return {
    success: false,
    reason: dispatchError?.message === 'bridge-response-mismatch'
      ? 'bridge-response-mismatch-login-state-unconfirmed'
      : 'character-login-state-unconfirmed',
  };
}

async function dispatchSelectorAndConfirm({ dispatch, readState, characterIndex = 0, isCurrent = () => true, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs = 15000 }) {
  let dispatchResult = null;
  let dispatchError = null;
  try { dispatchResult = await dispatch(); } catch (error) { dispatchError = error; }
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  if (dispatchResult?.success === false && dispatchResult.reason !== 'bridge-unavailable') return dispatchResult;

  const deadline = now() + timeoutMs;
  let selectorSeen = false;
  while (isCurrent() && now() < deadline) {
    try {
      const state = await readState();
      if (!isCurrent()) return { success: false, reason: 'cancelled' };
      selectorSeen ||= state?.selectorVisible === true;
      if (state?.selectorVisible === true && Number(state.characterSlots) > characterIndex) {
        return { success: true, phase: 'open-selector', reason: 'character-selector-observed', state };
      }
    } catch {
      // Navigation temporarily removes the old execution context/bridge.
    }
    await sleep(100);
  }
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  if (selectorSeen) return { success: false, reason: 'character-selector-slot-' + (characterIndex + 1) + '-unavailable' };
  return {
    success: false,
    reason: dispatchError?.message === 'bridge-response-mismatch'
      ? 'bridge-response-mismatch-selector-unconfirmed'
      : 'character-selector-readback-timeout',
  };
}

module.exports = { pageBridgeSource, installEarlyPageBridge, loadWithEarlyPageBridge, evaluateBridgeRequest, dispatchLoginAndConfirm, dispatchSelectorAndConfirm };
