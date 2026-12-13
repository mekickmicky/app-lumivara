# คู่มือทดสอบ Buff ในเกมจริง

เอกสารนี้ใช้ตรวจพฤติกรรมจริงใน Electron กับบัญชีทดสอบ ก่อนสรุปว่า Buff ทำงานครบ ไม่มีการยืนยันผลจาก source test หรือ build เพียงอย่างเดียว

## เตรียมบัญชี

1. รัน `pnpm build` และ `pnpm dev` แล้วล็อกอินด้วยบัญชีทดสอบ A
2. เปิดแท็บ **จุด** กดอ่านตำแหน่ง แล้วบันทึก Farm Point ที่มี Map, X/Y และ Channel ถูกต้อง
3. ตรวจว่า **จุดฟาร์ม** แสดงจุดที่บันทึกแล้ว; การกด **อ่านตำแหน่งปัจจุบัน** เติมฟอร์มอย่างเดียว ต้องกด **บันทึกจุด** อีกครั้งก่อน Buff ใช้ได้ จากนั้นเปิด Farm Point anchor ตั้ง tolerance แล้วเริ่มด้วยโหมดปกติ
4. ระหว่างแต่ละกรณี จดชื่อบัญชี, ตัวเลือกที่เปิด, phase/status, error reason, Map/X/Y/Channel ที่เห็น, อาชีพ, สถานะ Auto/Lock และผล cooldown ก่อนกด Stop

อย่าถือว่า `success:true`, การคลิก, หรือการส่ง packet เป็นหลักฐานว่าฝั่งเกมยอมรับแล้ว ต้องตรวจค่าในหน้าเกมหลังการกระทำทุกครั้ง

## ทดสอบตามลำดับ

| กรณี | ขั้นตอน | สถานะที่ควรเห็น / ผลที่ต้องตรวจ |
| --- | --- | --- |
| รอบปกติและเวลา | ตั้ง `seconds` สั้น ๆ ที่ปลอดภัย แล้วเริ่ม Buff | เริ่มที่ `CHECK_AREA` แล้วเห็น `FIRST_CLASS`, `SECOND_CLASS`, `RESTORE_CLASS`, `CLEANUP`, `WAITING`; F7 และ F8 เปลี่ยนอาชีพและ slot บัพมี cooldown ใหม่ รอบถัดไปนับจากเริ่มบัพอาชีพที่สอง |
| กลับอาชีพเดิม | เปิด **กลับอาชีพเดิม** | `RESTORE_CLASS`; ชื่ออาชีพกลับตรงกับก่อนเริ่ม ถ้าปิดตัวเลือกต้องกลับด้วย F7 |
| Holy Guard | ให้รอบที่ F7 เลือก Priest/Cleric | ต้องเห็นการส่ง `holyguard` และตรวจผลที่เห็นในเกม หาก F7 เป็นอาชีพอื่นต้องไม่มีการส่ง Holy Guard; cooldown ของ hotbar ร่วมไม่ใช่หลักฐานแยกว่าสกิลนี้สำเร็จ |
| F9 assist marker | เปิด **Assist marker** | เห็น `ASSIST_MARKER`; F9 และ slot 4 ทำงาน จากนั้นปิดหน้าต่างอุปกรณ์ ตรวจว่าอาชีพ marker คงอยู่ตาม flow ของ extension |
| จุดฟาร์มและ tolerance | ยืนบน Map เดียวกันแต่ห่างจาก anchor เกิน tolerance แล้วเริ่ม | `TRAVELING_TO_FARM_AREA`; ตรวจการเลือก Map, การเคลื่อนที่ และการมาถึงใน tolerance ก่อน `FIRST_CLASS` จำลองเดินไม่คืบเกิน 5 วินาที ตรวจ log `movement-stuck-restarted` และการปล่อย/เริ่มปุ่มเดินใหม่ ลอง Stop ระหว่างเดินและยืนยันว่าปุ่มเดินถูกปล่อย จากนั้นทดสอบภายใน tolerance เพื่อยืนยันว่าไม่เดิน |
| ไม่มีจุด / Map ไม่พร้อม | เปิด anchor โดยยังไม่บันทึก Farm Point | start ต้องถูกปฏิเสธทันทีด้วย `farm-point-not-saved` และข้อความให้บันทึกจุดก่อน; ไม่ควรเริ่ม controller หรือวน retry |
| Map / พิกัดอ่านไม่ได้หรือไปไม่ถึง | บันทึกจุดที่เคยใช้ได้ แล้วทำให้ Map/พิกัดปัจจุบันไม่พร้อม หรือเลือกจุดที่ไปไม่ถึง | ตรวจ `TRAVELING_TO_FARM_AREA` แล้วอ่านข้อความที่เฉพาะเจาะจง เช่น `world-map-button-unavailable`, `target-map-unavailable`, `farm-anchor-readback-failed` หรือ `farm-area-travel-timeout`; ไม่ควรได้ `farm-point-not-saved` เมื่อมีจุดบันทึกอยู่ |
| Fixed Channel | เปิด **Fixed Channel** และตั้งจุดที่ Channel ปกติ CH 13; จากนั้นให้สมาชิกปาร์ตี้คนแรกอยู่ Map เดียวกันแต่อีก Channel | เห็น `CHECK_CHANNEL`; ตรวจว่าค่า Channel จุดฟาร์มถูกอัปเดตตามสมาชิกคนแรกและยังอยู่กับ account เดิม แล้วรอ Channel ที่อ่านจากหน้าเกมตรงกันก่อนเริ่มบัพ |
| Channel อื่นและ PK | เปลี่ยนจุดเป็น Channel ปกติอื่น และทดสอบ PK หากมีในรายการ | ต้องเลือกผ่านหน้าต่าง Channel แล้วอ่านค่า Channel/ชนิดกลับมาตรงกัน หากไม่พบตัวเลือกหรือไม่มี anchor ต้องเห็น `farm-channel-unavailable` หรือ `farm-channel-readback-failed` |
| Party leader channel follow | เปิด rotation, เปิด follow, ปิด Fixed Channel; ให้สมาชิกคนแรกอยู่ Map เดียวกันที่ Channel อื่น | `CHECK_CHANNEL`; กดทางลัดสมาชิกคนแรกและอ่าน Channel กลับให้คงที่ หากอยู่คนละ Map/ไม่มีข้อมูล ต้องเห็น error แล้ว retry; เปิด Fixed Channel แล้ว follow ต้องถูกปิดตามข้อจำกัดในแผง |
| First party member map check | เปิด **ตรวจสมาชิกปาร์ตี้คนแรกใน Map** แล้วให้สมาชิกคนแรกอยู่นอก Map | cycle ต้องรอและ retry โดยไม่เริ่มบัพ เมื่อสมาชิกเข้า Map แล้วรอบถัดไปจึงดำเนินต่อ |
| Character rotation | เปิด rotation แล้วทดสอบ slot 1, 2, 3 แยกกัน (index 0, 1, 2) | เห็น `CHECK_AREA`, `CHECK_CHANNEL`, `CAST_FIRST_BUFF`, `SWITCH_CLASS`, `WAIT_TARGET_CLASS`, `CAST_SECOND_BUFF`, `OPEN_SELECTOR`, `WAIT_SELECTOR_COOLDOWN`, `LOGIN_SLOT`, `WAIT_GAME_READY`; ตรวจ Blessing/Overthrust cooldown, class ที่อ่านได้, การเปิดหน้าเลือกตัวละครและเข้า slot หลังช่วงรอ 25 วินาที |
| SP sit หลัง login | ใช้ rotation และเปิด **นั่งพักฟื้น SP**; ทดสอบเมื่อ SP ต่ำกว่า 143 และเมื่อ SP สูงกว่า 143 | เมื่อ SP ต่ำ: `RECOVER_SP`, Auto/Lock ปิด, สถานะนั่งจากปุ่ม mount, SP ถึง 143, ส่งลุกและอ่านสถานะกลับก่อนบัพ; เมื่อ SP พอให้ตรวจการพักตาม flow หลัง login |
| Screen saver | เปิด **Screen saver** และปิด rotation | ตรวจเวลานำรอบแรก (`seconds - 10s`), การลาก `.bs-unlock`, overlay หาย, บัพทำงาน, ปุ่ม `#hud-battery-saver` เปิด overlay กลับ และรอบต่อไปตามเวลา |
| Stop / reload / retry | กด Stop ระหว่างรอ channel, เดิน, cooldown, หน้าเลือกตัวละคร และ screen saver; แยกทดสอบ reload หน้าเกมระหว่างแต่ละ phase | หลัง Stop ต้องไม่มี action รอบเก่าตามมา, ปล่อยปุ่มเดิน และ Auto/Lock ปิดเมื่อหน้าเกมพร้อม; หลัง reload ให้ตรวจ phase ใหม่, readback และ bounded retry หรือ error ที่บอกสาเหตุ |
| แยกบัญชี | ตั้ง Farm Point และ Buff config ต่างกันใน A กับ B, เปลี่ยนแท็บ, reload หน้า, ปิด/เปิดแอป | จุดและตัวเลือกต้องอยู่กับ account ID เดิม ไม่เปลี่ยนข้ามบัญชี; automation จะไม่เริ่มต่อเองหลังเปิดแอปใหม่จนกดเริ่ม |

## ข้อความที่ควรส่งกลับหลังทดสอบ

รายงานผลเป็นข้อความโดยระบุ: account A/B, กรณีในตาราง, ตัวเลือกที่เปิด, `status`/`phase`, `reason` หรือ error ล่าสุด, ค่า Map/X/Y/Channel ที่เห็น, อาชีพก่อน/หลัง, Auto/Lock, cooldown ที่เกิดขึ้น, และ action ที่เห็นหลัง Stop หรือ reload หากไม่ผ่านให้บอกขั้นตอนสุดท้ายที่สำเร็จและข้อความ error ตรงตามหน้าจอ โดยไม่ต้องส่งข้อมูลล็อกอินหรือ session

Electron runtime และเกมจริงยังไม่ได้รันใน environment นี้ จึงยังไม่มีผล live test ให้รายงาน
