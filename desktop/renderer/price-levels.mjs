// The price levels of pieces for the market: the same buttons above the "ขายตลาด" list and in "ลองลงตลาด". max is the highest price of a level.
export const LEVELS = [
  { id: 'low', label: 'ไม่เกิน 1,000', max: 1_000 },
  { id: 'small', label: '1,001–10,000', max: 10_000 },
  { id: 'middle', label: '10,001–30,000', max: 30_000 },
  { id: 'high', label: '30,001–199,999', max: 199_999 },
  { id: 'dear', label: '200,000 ขึ้นไป', max: Infinity },
];
export const NO_PRICE = { id: 'none', label: 'ไม่มีราคา' }; // its button is only there when such pieces are
export const levelOf = (price) => (price > 0 ? LEVELS.find((level) => price <= level.max) : NO_PRICE).id;
export const levelNames = (on) => [...LEVELS, NO_PRICE].filter((level) => on.has(level.id)).map((level) => level.label);

// on: the chosen levels, changed by a press; none = every price. prices: of the pieces the other filters leave. changed(): draw again.
export function levelButtons({ on, prices, changed, disabled = false }) {
  const count = new Map(); for (const price of prices) count.set(levelOf(price), (count.get(levelOf(price)) || 0) + 1);
  const button = (label, amount, pressed, press) => {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'inv-chip'; node.textContent = `${label} (${amount.toLocaleString('en-US')})`; node.disabled = disabled;
    node.setAttribute('aria-pressed', String(pressed)); node.addEventListener('click', () => { press(); changed(); }); return node;
  };
  const title = document.createElement('small'); title.textContent = 'ระดับราคา';
  const shown = [...LEVELS, ...(count.has(NO_PRICE.id) || on.has(NO_PRICE.id) ? [NO_PRICE] : [])];
  return [title, button('ทั้งหมด', prices.length, !on.size, () => on.clear()), ...shown.map(({ id, label }) => button(label, count.get(id) || 0, on.has(id), () => { if (!on.delete(id)) on.add(id); }))];
}
