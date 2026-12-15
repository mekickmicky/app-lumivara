'use strict';

// "The Last Lantern" dungeon: auto-pick a boon card when the pick appears.
// Ported from my-game-helper content.js respondToLanternQuestion(): priority
// Lumen > ATK/MATK > run/walk speed > anything else, random among equal cards.
// The page loop (MutationObserver + 250ms poll) only acts while the map is The Last Lantern.

function lanternBoonsScript(enabled) {
  return `(${function installLanternBoons(turnOn) {
    const key = Symbol.for('app-lumivara.lanternBoons');
    let state = window[key];
    if (!state) {
      state = { enabled: false, count: 0, lastChoice: '', lastRank: 0, lastSignature: '', observer: null, timer: null, at: 0 };
      window[key] = state;
    }
    const mapName = () => String(document.querySelector('.minimap-name')?.textContent || document.querySelector('.bs-map')?.textContent || '').trim();
    const inLantern = () => /the\s*last\s*lantern/i.test(mapName());
    const cardsNow = () => [...document.querySelectorAll('#lantern-pick-cards button.lantern-card:not([disabled])')]
      .filter((card) => card.offsetParent !== null || card.getClientRects().length > 0);
    const rank = (card) => {
      const value = ((card.dataset.boon || '') + ' ' + (card.textContent || '')).trim();
      if (/lumen|คะแนน\s*lumen|lumens/i.test(value)) return 1;
      if (/\b(?:atk|matk)\b|โจมตี/i.test(value)) return 2;
      if (/วิ่ง|ความเร็วเดิน|ความเร็ววิ่ง|\b(?:stride|speed)\b/i.test(value)) return 3;
      return 4;
    };
    const respond = () => {
      if (!state.enabled || !inLantern()) return false;
      const cards = cardsNow();
      if (!cards.length) { state.lastSignature = ''; return false; }
      const signature = cards.map((card) => (card.dataset.boon || '') + ':' + card.textContent.trim()).join('|');
      if (signature === state.lastSignature) return false;
      state.lastSignature = signature;
      const best = Math.min(...cards.map(rank));
      const candidates = cards.filter((card) => rank(card) === best);
      const selected = candidates[Math.floor(Math.random() * candidates.length)];
      if (!selected) return false;
      selected.click();
      state.count += 1;
      state.lastRank = best;
      state.lastChoice = String(selected.querySelector('b')?.textContent || selected.dataset.boon || 'พรตะเกียง').trim().slice(0, 60);
      state.at = Date.now();
      return true;
    };
    if (turnOn && !state.enabled) {
      state.enabled = true;
      state.lastSignature = '';
      respond();
      if (typeof MutationObserver === 'function' && document.body) {
        state.observer = new MutationObserver(() => respond());
        state.observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      }
      state.timer = setInterval(respond, 250);
    } else if (!turnOn && state.enabled) {
      state.enabled = false;
      state.observer?.disconnect(); state.observer = null;
      if (state.timer) clearInterval(state.timer);
      state.timer = null;
      state.lastSignature = '';
    }
    return { enabled: state.enabled, inLantern: inLantern(), count: state.count, lastChoice: state.lastChoice, lastRank: state.lastRank, at: state.at };
  }})(${enabled === true})`;
}

module.exports = { lanternBoonsScript };
