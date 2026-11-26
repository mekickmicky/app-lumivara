export const FARM_MAPS = Object.freeze([
  ['rome', 'Aurelia Forum'], ['arena', 'Aurelia Arena'], ['training', 'Training Grounds'],
  ['field', 'Verdant Forest'], ['meadow', 'Honeybloom Meadow'], ['snow', 'Frostveil Pass'],
  ['desert', 'Sunscar Desert'], ['swamp', 'Mirewillow Marsh'], ['wildwood', 'Elderwood Forest'],
  ['shrine', 'Sakuramori Shrine'], ['dunes', 'Crimson Dunes'], ['glacier', 'Frostfang Glacier'],
  ['caldera', 'Emberfall Caldera'], ['moor', 'Gloomveil Moor'], ['crystal', 'Amethyst Hollows'],
  ['tempest', 'Stormcrest Peaks'], ['citadel', 'Sunfallen Citadel'], ['colony', 'Iron Graveyard'],
  ['toyworks', 'Frostbell Toyworks'], ['chocolate', 'Frostbell Chocolate Works'],
  ['starfall', 'Starfall Ruins'], ['abyss', 'Drowned Sanctum'], ['lunar', 'Shattered Moon'],
  ['castle', 'Crownhold Castle'],
]);

function normalize(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase()
    .replace(/[–—−]/g, '-').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function resolveFarmMapKey(rawKey, mapName = '') {
  const key = normalize(rawKey);
  const name = normalize(mapName);
  const exactKey = FARM_MAPS.find(([id]) => key === id);
  if (exactKey) return exactKey[0];
  const exactName = FARM_MAPS.find(([, label]) => name === normalize(label));
  if (exactName) return exactName[0];
  const keyPrefix = FARM_MAPS.find(([id]) => key === id || key.startsWith(`${id} `));
  if (keyPrefix) return keyPrefix[0];
  return String(rawKey || '').trim();
}
