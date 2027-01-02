// The numbers of the market rules that the user can set, kept on this Mac. The first six: agreed by the user on 2027-01-02 ("ok ตามแนะนำ").
// The last three are only starting values.
const KEY = 'lumivara-market-rules';
export const RULE_FIELDS = [
  { id: 'waitDays', label: 'รอขายกี่วันก่อนลดราคา', unit: 'วัน', value: 2, min: 1, max: 27 },
  { id: 'dearWaitDays', label: 'ของแพง รอกี่วัน', unit: 'วัน', value: 7, min: 1, max: 27 },
  { id: 'cutPercent', label: 'ลดราคาครั้งละ', unit: '%', value: 20, min: 1, max: 80 },
  { id: 'tries', label: 'ลงได้กี่ครั้ง แล้วแนะนำขายร้าน', unit: 'ครั้ง', value: 3, min: 1, max: 10 },
  { id: 'cheapPrice', label: 'ของถูก ลงครั้งเดียว: ราคาไม่เกิน', unit: 'Silver', value: 1_000, min: 0, max: 50_000 },
  { id: 'dearPrice', label: 'ของแพง ถามก่อน: ราคาตั้งแต่', unit: 'Silver', value: 200_000, min: 10_000, max: 100_000_000 },
  { id: 'pieces', label: 'ลงรอบละไม่เกิน', unit: 'ชิ้น', value: 10, min: 1, max: 10 },
  { id: 'dailyPieces', label: 'ลงวันละไม่เกิน (ต่อตัว)', unit: 'ชิ้น', value: 40, min: 1, max: 100 },
  { id: 'dailyFees', label: 'ค่าธรรมเนียมวันละไม่เกิน (ต่อตัว)', unit: 'Silver', value: 30_000, min: 0, max: 5_000_000 },
];
// Whole numbers inside their limits; anything unreadable is the default.
export const cleanRules = (raw) => Object.fromEntries(RULE_FIELDS.map(({ id, value, min, max }) => { const number = raw?.[id] === '' || raw?.[id] === null || raw?.[id] === undefined ? NaN : Math.round(Number(raw[id])); return [id, Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : value]; }));
export function readRules() {
  try { return cleanRules(JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (error) { console.warn(`market rules: ${KEY} is unreadable, using the defaults`, error); return cleanRules({}); }
}
export function saveRules(rules) {
  const clean = cleanRules(rules);
  try { localStorage.setItem(KEY, JSON.stringify(clean)); return { saved: true, rules: clean }; } catch (error) { console.warn(`market rules: could not save ${KEY}`, error); return { saved: false, rules: clean }; }
}
