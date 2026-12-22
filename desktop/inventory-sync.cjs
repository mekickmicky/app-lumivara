const PLAYER_URL = 'https://lumivaraonline.com/api/explorer/player?name=';
const ICON_BASE = 'https://lumivaraonline.com/items/';
const ICON_ID = /^[a-z0-9_]{1,80}$/;

// Reads one character's holdings from the game's public, read-only Explorer API (same data the Explorer page shows).
async function fetchCharacter(name, fetchImpl = fetch) {
  const response = await fetchImpl(`${PLAYER_URL}${encodeURIComponent(name)}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (!body?.player || typeof body.player !== 'object') throw new Error('no data');
  return body.player;
}

function numericMap(value) {
  const out = {};
  for (const [key, number] of Object.entries(value && typeof value === 'object' ? value : {})) if (Number.isFinite(number)) out[String(key).slice(0, 24)] = number;
  return out;
}

function normalizeGear(raw, source) {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string') return null;
  const bonuses = {};
  for (const [key, value] of Object.entries(raw.bonuses && typeof raw.bonuses === 'object' ? raw.bonuses : {})) {
    if (Number.isFinite(value)) bonuses[String(key).slice(0, 24)] = value;
  }
  const quality = raw.quality && typeof raw.quality === 'object' ? raw.quality : {};
  return {
    serial: String(raw.serial || '').slice(0, 24),
    name: raw.name.slice(0, 80),
    slot: String(raw.slot || '').slice(0, 24),
    tier: Number.isFinite(raw.tier) ? raw.tier : 0,
    refine: Number.isFinite(raw.refine) ? raw.refine : 0,
    cards: Array.isArray(raw.cards) ? raw.cards.map((card) => String(card).slice(0, 60)).slice(0, 8) : [],
    bonuses,
    set: String(raw.set || '').slice(0, 24),
    grade: Number.isFinite(quality.grade) ? quality.grade : -1,
    style: String(quality.style || '').slice(0, 12),
    score: Number.isFinite(quality.score) ? quality.score : 0,
    max: Number.isFinite(quality.max) ? quality.max : 0,
    top: Array.isArray(raw.top) ? raw.top.map((key) => String(key).slice(0, 24)).slice(0, 12) : [],
    refineGain: numericMap(raw.refineGain),
    worn: raw.worn === true,
    at: String(raw.at || '').slice(0, 24),
    // The Explorer's bag list includes equipped pieces, flagged worn:true; label them so they never read as "in the bag".
    source: source === 'bag' && raw.worn === true ? 'worn' : source,
  };
}

// Keeps wearable gear only (storage + bag, where equipped bag pieces get source 'worn'), as a small per-character snapshot.
function buildSnapshot(characterName, data, now = Date.now()) {
  const gear = [
    ...(Array.isArray(data?.storage?.gear) ? data.storage.gear : []).map((item) => normalizeGear(item, 'storage')),
    ...(Array.isArray(data?.gear) ? data.gear : []).map((item) => normalizeGear(item, 'bag')),
  ].filter(Boolean);
  return {
    version: 1,
    characterName,
    classId: String(data?.classId || '').slice(0, 32),
    level: Number.isFinite(data?.level) ? data.level : 0,
    syncedAt: now,
    gearHidden: Boolean(data?.gearHidden) || !Array.isArray(data?.gear) || data.gear.length === 0,
    gear,
  };
}

async function downloadItemIcon(id, fetchImpl = fetch) {
  if (!ICON_ID.test(id)) return null;
  const response = await fetchImpl(`${ICON_BASE}${id}.webp`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return null;
  return Buffer.from(await response.arrayBuffer());
}

// Pictures for the worn-equipment panel (frame, empty slots, class sprites), by the paths the Explorer page uses.
// A sprite folder carries its version, so a new version in the game needs a new path here.
const EQUIPMENT_ASSETS = Object.freeze({
  frame: 'ui/equipment/frame.webp',
  ...Object.fromEntries(['head', 'mouth', 'sword', 'garment', 'accessory', 'face', 'armor', 'shield', 'shoes'].map((slot) => [`slot-${slot}`, `ui/equipment-slots/${slot}.webp`])),
  'class-novice': 'novice-v10/player.webp',
  ...Object.fromEntries(['mage-v4', 'swordman-v10', 'archer-v7', 'thief-v9', 'mamushi-v2', 'kensei-v6', 'ironfist-v4', 'necromancer-v1', 'king-v1', 'sinister-v4', 'templar-v3', 'angler-v2',
    'harvestknight-v3', 'berserker-v1', 'battlechef-v1', 'mechanist-v1', 'spellblade-v1', 'plaguedoctor-v1', 'nekobaku-v2', 'acolyte-v4', 'merchant-v5'].map((folder) => [`class-${folder.replace(/-v\d+$/, '')}`, `jobs/${folder}/player.webp`])),
});

async function downloadEquipmentAsset(id, fetchImpl = fetch) {
  if (!Object.hasOwn(EQUIPMENT_ASSETS, id)) return null;
  const response = await fetchImpl(`https://lumivaraonline.com/${EQUIPMENT_ASSETS[id]}`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok || !String(response.headers.get('content-type') || '').startsWith('image/')) return null;
  return Buffer.from(await response.arrayBuffer());
}

module.exports = { fetchCharacter, buildSnapshot, normalizeGear, downloadItemIcon, ICON_ID, EQUIPMENT_ASSETS, downloadEquipmentAsset };
