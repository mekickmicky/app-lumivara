# แนวคิดประเมินราคาของในตลาด (Market search)

อัปเดต 2026-12-16 · ฟีเจอร์: แท็บ 🛒 "ค้นหาตลาด" (แถบขวา) + หน้า "ราคาตลาด" (บันทึกราคา)

## หลักการ
- ค้นหาเฉพาะตอนผู้ใช้กดเท่านั้น ไม่เฝ้าตลาดเอง (กันโดนแบน)
- ดูเฉพาะ **Tier VI**
- กดปุ่ม → แอปเช็กว่าหน้าตลาดเปิดไหม (ไม่เปิดจะกด Z) → ตั้งตัวกรองในเกม (Tier, อาชีพ, เซต, ปักหมุด stat คู่, ออปพิเศษ, ออปชั่น 6+) → อ่านหน้าแรก → เก็บราคาไว้
- ไม่ต้องใส่ค่าขั้นต่ำของ stat ให้ใช้การเรียง "สเตตัสที่กรอง สูงไปต่ำ" เพื่อดูของที่ stat สูงพร้อมราคา

## stat ของแต่ละสาย (จากผู้ใช้ + wiki)
| สาย | stat คู่ | หมายเหตุ |
|---|---|---|
| Kensei, HarvestKnight, Swordsman, Iron Fist, Thief | สายดาเมจ STR/VIT · สายหลบ STR/AGI | STR สำคัญกว่า AGI · ใส่ STR/AGI 3–4 ชิ้น เพื่อให้ ASPD ถึง 193 ที่เหลือเป็น STR/VIT · HK ใช้สูตร [ATK+STR+VIT] |
| Mage | INT/DEX, INT/LUK | |
| Wicked Necromancer | INT/AGI (หลบ) หรือ INT/DEX | ยังไม่ชัวร์ว่าแบบไหนดีกว่า (Necro ตอนนี้อันดับ 1 ใน arena) |
| Nekobaku | INT/AGI > INT/LUK | ได้ MATK จาก AGI |
| Archer, Mamushi, Sinister | DEX/AGI, DEX/LUK | |
| The King | STR/INT (ต้องเท่ากัน) + AGI, LUK, VIT | ทำ stat ยาก |
| Templar, Cleric | VIT/AGI | เน้น FLEE/DEF/MDEF, HP ดีมาก |

- stat หลักต้องมีทุกชิ้น
- สาย INT ไม่ต้องมี HIT เพราะเวทโดน 100%
- ชิ้นที่ดีที่สุดมี 6 ออปชั่น เรียงความสำคัญ: stat1, stat2, FLEE, HIT, ออปพิเศษ (DEF/MDEF ติดมากับชิ้นอยู่แล้ว)
- ชิ้นที่ไม่ใช่ Armor/Spell Breaker ควรมี 6 ออปชั่นและมีออปพิเศษ ส่วน Breaker แม้มี 5 ออปชั่นก็ขายแพงแล้ว

## เซต
- **เจาะเกราะสำคัญที่สุด** เพราะมอนเลเวล 150+ มี DEF/MDEF ประมาณ 255 ทำให้ดาเมจลด 85%
- สาย STR ใส่ Armor Breaker ครบ 6 ชิ้น ส่วนอาวุธและประดับใช้ ATK% (ของ VI 2 ชิ้นได้ ATK% 12% มากกว่าเซต Warlord 2 ชิ้นที่ได้ 10%) สาย INT ทำแบบเดียวกันด้วย Spell Breaker + MATK%
- Executioner (คริดาเมจ) ใช้ตีบอสโลกเท่านั้น เพราะบอสไม่มีเกราะ
- Lucky Star แทบไม่มีคนใช้
- Iron Bastion และ Phantom Dancer สำหรับสาย tank และสายหลบ
- ในตัวกรองเลือกเซตได้ทีละเซต
- ปุ่มเซตในแอป: STR หลบ = Breaker/Phantom/Warlord/Executioner · STR ดาเมจ = Breaker/Warlord/Executioner/Iron Bastion · DEX = Breaker/Hawkeye/Warlord/Executioner · INT = Spell Breaker/Archmage/Mystic Sage/Executioner (สาย INT/AGI ใช้ Phantom แทน Executioner) · King = Hawkeye/Breaker/Spell Breaker/Warlord/Archmage · Templar/Cleric = Iron Bastion/Phantom
- สีระดับเซต: พบบ่อย = เขียว, หายาก = ม่วง, หายากที่สุด = เหลือง

## กติกาเกมที่มีผลกับราคา (wiki)
- stat หลักสุ่มได้ 1–3×Tier (VI = สูงสุด 18) โอกาสออกค่าเต็มมีแค่ 5% · โอกาสออก 2 stat มี 25%
- FLEE/HIT สุ่มได้ (0–4)×Tier (VI สูงสุด 24)
- โอกาสดรอปเซต: พบบ่อย 18%, หายาก 3%, หายากที่สุด 0.33% ต่อชิ้น
- มอนท้ายเกมมี FLEE 450–1030 · FLEE 1000 = หลบมอนได้ 95%

## วิเคราะห์ราคาตั้งขาย Kensei/HK (2026-12-16, 165 ชิ้น)
1. **ชื่อเซตกำหนดราคามากที่สุด**
   - Armor Breaker: ต่ำสุดราว 0.8M แม้ stat ไม่สวย · stat คู่ 18/18 อยู่ราว 3.5–5M · ถ้ามี Blood (HP 180), ตีบวก หรือการ์ด จะอยู่ 6–25M
   - Warlord/Phantom: ส่วนใหญ่ 20k–500k แม้มี 6 ออป · ชิ้นดีจริงอยู่ 1.5–5M (ถูกกว่า Breaker ราว 10–30 เท่า)
2. **ในเซต Breaker เดียวกัน stat คู่ 18/18 สำคัญที่สุด**
   - ถ้ามีตัวหนึ่งต่ำกว่า ~15 ราคาตกครึ่งหนึ่ง
   - ออปพิเศษ Blood (HP) แพงสุด ตามด้วย Steadfast/Ironhide · FLEE/HIT แทบไม่มีผลกับราคา
3. **ตัวอย่างของหลุด**
   - Warlord Blood Explorer Glasses STR18/VIT16 HP180 = 100k
   - Warlord Ironhide Muffler 18/17 FLEE17 HIT19 = 222k
   - Breaker Red Scarf STR18/VIT18 HIT18 = 3.9M (ชิ้นคล้ายกันตั้งขาย 6–8M)
4. **ข้อควรระวัง**
   - ข้อมูลเป็นราคาตั้งขาย ไม่ใช่ราคาที่ขายได้จริง ควรเทียบกับประวัติขายจริงจาก Explorer (market-history.cjs)
   - ผลของ HK ซ้ำกับ Kensei เพราะของชิ้นเดียวกันใส่ได้หลายอาชีพ

## ไฟล์ในโค้ด
- `desktop/market-search.cjs`: preset, สคริปต์ที่ตั้งตัวกรองในเกม, บันทึกราคา
- `desktop/renderer/drawer.*`: แท็บ 🛒
- `desktop/renderer/market-log-view.js`: หน้า "ราคาตลาด"
- ข้อมูลราคา: ตอนรัน dev อยู่ที่ `builds/market-observations.json` ส่วนตัว build อยู่ในโฟลเดอร์ userData ของแอป

## ทำต่อได้
- ให้คะแนนแต่ละชิ้น (stat เทียบกับ 18, ออปพิเศษ, เซต) แล้วติดป้ายของหลุดโดยเทียบกับค่ากลางของประวัติขายจริง
