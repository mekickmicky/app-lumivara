// When may the PK switch go back to the safe class? After a death the character first has to be back where it farmed,
// because a class switch on the way stops the walk (user 2026-12-28, 2026-12-30).
// "Where it farmed" = the selected farm preset's area when the death was on that map, else the spot of the death itself.
const { ACCOUNT_FARM_POINT_ID } = require('./farm-presets-store.cjs');

const CELL = 32;
const MIN_CELLS = 5; // radius off or tiny: same distance the farm mode counts as "still at the farm spot"
const MAX_TRIP_MS = 10 * 60_000;
const STILL_MS = 90_000;

// Selected preset first, then the account's own farm point.
function farmAreaOf(profile, presets = []) {
  const id = profile?.dashboardFarmPresetId || '';
  const preset = id && id !== ACCOUNT_FARM_POINT_ID ? presets.find((item) => item.id === id) : null;
  const point = preset?.point || profile?.automation?.farmPoint;
  const config = preset ? preset.farmConfig : profile?.automation?.farmConfig;
  if (!point || !(point.mapKey || point.mapName) || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) return null;
  const radius = config?.rangeEnabled === true ? Number(config.rangeRadius) / CELL : 0;
  return { mapKey: point.mapKey || '', mapName: point.mapName || '', x: Number(point.x), y: Number(point.y), cells: Math.max(MIN_CELLS, Number.isFinite(radius) ? radius : 0) };
}

// memory.trip: the way back that is being waited for; memory.doneDeath: the last death whose way back is over.
// state: pkState with lifeState, gameReturning, farmArea { onMap, inside, map, x, y } and lastDeath
// { id, onFarmMap, spot: { onMap, inside, map, x, y } } (kept by the page itself, so a quick revive is not missed).
// Returns { hold, reason, place } and updates memory.
function holdSafeSwitch(memory, state, now) {
  const death = state?.lastDeath;
  if (death && death.id !== memory.doneDeath && memory.trip?.death !== death.id) {
    // Killed again on the way: still the same place to get back to.
    memory.trip = { death: death.id, toArea: memory.trip ? memory.trip.toArea : death.onFarmMap === true, since: now, last: null, movedAt: now, insideSeen: false };
  }
  const trip = memory.trip;
  const done = (reason, place) => { memory.doneDeath = trip.death; memory.trip = null; return { hold: false, reason, place }; };
  if (trip) {
    const place = trip.toArea ? state?.farmArea : death?.spot;
    if (state?.lifeState === 'dead') { trip.insideSeen = false; trip.movedAt = now; return { hold: true, reason: 'dead', place }; }
    if (!death) return done('arrived', state?.farmArea); // the page saw the character back at the spot of the death
    if (now - trip.since >= MAX_TRIP_MS) return done('took-too-long', place);
    if (!place) return { hold: true, reason: 'place-unreadable', place: null }; // e.g. while a map loads
    if (place.inside === true) {
      // Two readings in a row: right after a revive the old place can still show.
      if (trip.insideSeen) return done('arrived', place);
      trip.insideSeen = true;
      return { hold: true, reason: 'checking-arrival', place };
    }
    trip.insideSeen = false;
    const moved = !trip.last || trip.last.map !== place.map || Math.hypot(place.x - trip.last.x, place.y - trip.last.y) >= 1;
    if (moved) { trip.last = { map: place.map, x: place.x, y: place.y }; trip.movedAt = now; }
    if (now - trip.movedAt >= STILL_MS) return done('standing-still', place);
    return { hold: true, reason: trip.toArea ? 'walking-to-farm-area' : 'walking-to-death-spot', place };
  }
  // No death seen on this page (e.g. the game was reopened on the way): the game's own walk back.
  if (state?.gameReturning === true) return { hold: true, reason: 'game-walking-back', place: state.farmArea };
  return { hold: false, reason: 'not-returning', place: state?.farmArea };
}

module.exports = { farmAreaOf, holdSafeSwitch };
