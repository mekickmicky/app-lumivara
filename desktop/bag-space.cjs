'use strict';
// How full the bag is, as the game shows it on the bag button. Passed into the page as source, so it uses nothing from outside.
// The button's text is known in two forms, "น้ำหนัก 100/6000 · ช่อง 17/300" and "ช่องที่ใช้ 17 / 300" with the weight as a percentage beside it.
// Returns { success, weight, maxWeight, percent, used, slots, seen }. percent: the weight is only known as a percentage (maxWeight is 100 then).
// seen: the texts that were read, for the log when they could not be understood.
function readBagSpace() {
  const byId = (id) => document.getElementById(id); const bag = byId('bag-weight');
  const clean = (text) => String(text || '').replace(/\s+/g, ' ').replace(/(\d),(?=\d{3})/g, '$1').trim();
  const texts = [bag?.title, bag?.dataset?.tip, bag?.ariaLabel, byId('bag-summary')?.textContent].map(clean).filter(Boolean);
  const badge = clean(byId('bag-weight-badge')?.textContent); const seen = [...texts, badge].join(' | ').slice(0, 160);
  const find = (pattern) => { for (const text of texts) { const match = pattern.exec(text); if (match) return match.slice(1).map(Number); } return null; };
  const both = find(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\D+(\d+)\s*\/\s*(\d+)/);
  const places = find(/(?:ช่อง(?:ที่ใช้)?|slots?)\s*:?\s*(\d+)\s*\/\s*(\d+)/i) || both?.slice(2);
  const load = find(/(?:น้ำหนัก|weight)\s*:?\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/i) || (both && both[2] === places[0] && both[3] === places[1] ? both.slice(0, 2) : null);
  const share = /(\d+(?:\.\d+)?)\s*%/.exec(badge)?.[1] ?? find(/(\d+(?:\.\d+)?)\s*%/)?.[0];
  if (!places || !(places[1] > 0) || (!(load?.[1] > 0) && share === undefined)) return { success: false, seen };
  const percent = !(load?.[1] > 0); const [weight, maxWeight] = percent ? [Number(share), 100] : load;
  return { success: true, weight, maxWeight, percent, used: places[0], slots: places[1], seen };
}
module.exports = { readBagSpace };
