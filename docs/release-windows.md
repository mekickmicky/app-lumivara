# การ build และปล่อยเวอร์ชัน Windows

เอกสารนี้อธิบายวิธี build ตัวติดตั้ง, ปล่อยขึ้น GitHub Releases และวิธีที่ผู้ใช้อัปเดตผ่านปุ่ม "อัปเดต" ในแอป
ใช้ได้ตั้งแต่ **1.1.13** เป็นต้นไป (ทดสอบอัปเดตจากในแอป 1.1.13 → 1.1.14 บน Windows จริงผ่านแล้วเมื่อ 2026-12-17)

## ภาพรวม

- แอปแจกเป็น **ตัวติดตั้ง NSIS** (`Lumivara-Setup-x.y.z.exe`) แบบติดตั้งเฉพาะผู้ใช้ ไม่ต้องใช้สิทธิ์ admin
  ติดตั้งไว้ที่ `%LOCALAPPDATA%\Programs\app-lumivara`
- ปุ่ม "อัปเดต" ใช้ **electron-updater** อ่าน `latest.yml` จาก Release ล่าสุดของ `mekickmicky/app-lumivara`
  แล้วดาวน์โหลดเฉพาะส่วนที่เปลี่ยน (ใช้ไฟล์ `.blockmap`) จากนั้นปิดแอป ติดตั้งแบบเงียบ แล้วเปิดใหม่เอง
- ข้อมูลบัญชีและ login อยู่ที่ `%APPDATA%\app-lumivara` (ตั้งชื่อตาม `name` ใน package.json) ตัวติดตั้งไม่แตะโฟลเดอร์นี้
  ห้ามเปลี่ยน `name` ใน package.json ไม่อย่างนั้นแอปจะไปใช้โฟลเดอร์ใหม่และ login หายทั้งหมด
- เลขเวอร์ชันต้องเป็นแบบ `x.y.z` เท่านั้น (เช่น `1.1.15`) ห้ามมีตัวอักษรต่อท้าย และต้องไม่ซ้ำกับ tag ที่ขึ้น GitHub ไปแล้ว

## ไฟล์ที่เกี่ยวข้อง

| ไฟล์ | หน้าที่ |
|---|---|
| `package.json` → `build` | ตั้งค่า electron-builder: เป้าหมาย `nsis` + `zip`, `nsis.include`, `publish` (GitHub) |
| `build/installer.nsh` | แทนที่ขั้นตอนตรวจว่าแอปเปิดอยู่ของ NSIS ให้ใช้ `taskkill` แทน PowerShell (ดูหัวข้อด้านล่าง) |
| `desktop/main.cjs` → `app:check-update` | ปุ่มอัปเดต: ใช้ electron-updater ถ้ามี `resources/app-update.yml` (ติดตั้งจาก Setup) ไม่อย่างนั้นพาไปหน้าดาวน์โหลด |
| `desktop/app-updater.cjs` | เช็กเวอร์ชันจาก GitHub API สำหรับตัวที่ลงจาก zip |
| `scripts/release-win.sh` (`pnpm release:win`) | push, สร้าง tag และอัปโหลดไฟล์ขึ้น GitHub Release |
| `scripts/check-asar-requires.cjs` | เช็กว่าไฟล์ที่ `desktop/*.cjs` เรียกใช้ อยู่ใน build ครบ |

## ขั้นตอน build

1. เลือกเลขเวอร์ชันถัดไป โดยดู tag ล่าสุด: `git ls-remote --tags origin`
2. ใช้สำเนาของโค้ด (ไม่แก้ `version` ใน repo) แล้วตั้งเวอร์ชันในสำเนานั้น:
   ```
   npm pkg set version=1.1.15
   pnpm install --frozen-lockfile
   ```
3. **ถ้า build บน Linux หรือ macOS ที่ไม่มี wine ใช้งานได้** ให้แก้ไฟล์ของ electron-builder ในสำเนา `node_modules` ก่อน
   (ไม่ต้อง commit ส่วนนี้) เพื่อให้ดึงตัวถอนการติดตั้งออกจากไฟล์ติดตั้งโดยไม่ต้องรันผ่าน wine:
   ```
   f=$(ls node_modules/.pnpm/app-builder-lib@*/node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js)
   sed -i 's/if ((0, macosVersion_1.isMacOsCatalina)()) {/if (true) {/' "$f"
   ```
   ถ้าไม่ทำ จะเจอ `spawn wine ENOENT` หรือ `wine process failed` ตอนสร้าง NSIS
4. Build:
   ```
   pnpm package:win-x64
   ```
   จะได้ใน `release/`: `Lumivara-Setup-1.1.15.exe`, `Lumivara-Setup-1.1.15.exe.blockmap`, `latest.yml`, `Lumivara-1.1.15-win.zip`
5. เช็กว่าไฟล์ครบใน build (เคยพลาดมาแล้วใน 1.1.10 ที่ไฟล์ `.json` ไม่ถูกใส่ ทำให้แอปเปิดไม่ขึ้น):
   ```
   node scripts/check-asar-requires.cjs release/win-unpacked/resources/app.asar
   ```
   ต้องได้ `missing 0`
6. เช็กว่า `latest.yml` มีเลขเวอร์ชันถูกต้อง และ `release/builder-debug.yml` มีบรรทัด `!include ".../build/installer.nsh"`
7. คัดลอกทั้ง 4 ไฟล์ไปไว้ที่ `builds/v1.1.15/` บน Mac (โฟลเดอร์ `builds/` อยู่ใน `.gitignore`)

## ขั้นตอนปล่อย (บน Mac)

ต้องมี GitHub CLI ที่ login ด้วยบัญชีที่ push repo ได้ (`brew install gh` แล้ว `gh auth login` ครั้งเดียว)

```
cd ~/Desktop/app-lumivara
git add -A
git commit -m "สรุปสิ่งที่เปลี่ยน"
pnpm release:win 1.1.15
```

สคริปต์จะ push branch, สร้างและ push tag `v1.1.15`, แล้วสร้าง Release แบบ published (ไม่ใช่ draft)
พร้อมแนบไฟล์ทั้ง 4 ตัวจาก `builds/v1.1.15/` ถ้ามี Release นั้นอยู่แล้ว จะอัปโหลดไฟล์ทับ (`--clobber`)

GitHub Actions (`.github/workflows/release-win.yml`) ตั้งให้รันเมื่อกดเองเท่านั้น ไม่ได้ build ตอน push tag แล้ว

## ผู้ใช้อัปเดตอย่างไร

- เปิด Lumivara จากไอคอนบนเดสก์ท็อปหรือ Start แล้วกด "อัปเดต" ตามด้วย "อัปเดตเลย"
- แถบโหลดบน taskbar จะเต็ม จากนั้นแอปปิด ติดตั้ง และเปิดใหม่เองภายในราว 1 นาที
- ถ้าเปิดจากโฟลเดอร์ที่แตก zip (ไม่ได้ติดตั้งผ่าน Setup) ปุ่มจะแค่พาไปหน้าดาวน์โหลด ให้ติดตั้ง Setup ครั้งเดียว

## ทำไมต้องมี `build/installer.nsh` (ไม่ใช้ PowerShell)

บนเครื่อง Windows ที่ใช้งานจริง ถ้า PowerShell ถูกโปรแกรมอื่นสั่งรัน (ไม่ได้เปิดเอง) มันจะปิดตัวทันทีด้วย code 0 โดยไม่ทำอะไรเลย
ปัญหานี้ทำให้ตัวอัปเดตแบบเก่าทุกตัว (1.1.3 ถึง 1.1.10 ที่ใช้สคริปต์ PowerShell) พังเงียบ ๆ
และทำให้ตัวติดตั้งมาตรฐานของ electron-builder (ใช้ PowerShell เช็กว่าแอปเปิดอยู่ไหม) คิดว่าแอปไม่ยอมปิด
จนจบด้วย error `Failed to uninstall old application files. Please try running the installer again.: 2`

`build/installer.nsh` จึง:
- `customCheckAppRunning`: รอแอปปิด แล้วสั่ง `taskkill /F /T /IM Lumivara.exe` ผ่าน `cmd.exe` แทน PowerShell
- `customUnInstallCheck` และ `customUnInstallCheckCurrentUser`: ถ้าตัวถอนการติดตั้งของเวอร์ชันเก่าล้มเหลว ให้ติดตั้งทับต่อไปเลย

ก่อนสั่ง `quitAndInstall` แอปจะบันทึก cookie ลงดิสก์ (`flushAccountSessions`) และปล่อยสิทธิ์ PK/World Boss ที่ถืออยู่
เพื่อไม่ให้ `before-quit` หน่วงการปิดแอประหว่างที่ตัวติดตั้งกำลังแทนที่ไฟล์

**อย่าใช้ PowerShell ในขั้นตอนใดของการอัปเดตหรือติดตั้งอีก**

## Log และการตรวจสอบเมื่อมีปัญหา

- `%APPDATA%\app-lumivara\updater.log`: log ของ electron-updater (เช็กเวอร์ชัน, ดาวน์โหลด, สั่งติดตั้ง)
  ถ้ากดอัปเดตแล้วไม่มีบรรทัดใหม่เลย แปลว่าแอปที่เปิดอยู่ไม่ได้ติดตั้งผ่าน Setup
- ไฟล์ที่ดาวน์โหลดมารอติดตั้ง: `%LOCALAPPDATA%\app-lumivara-updater\pending\`
- ถ้าอัปเดตไม่ผ่าน ให้ขอจากผู้ใช้: แคปข้อความ error, ท่อนท้ายของ `updater.log` และเวอร์ชันที่เปิดขึ้นมาตอนนี้

## ทางสำรองเมื่ออัปเดตในแอปไม่ผ่าน

1. ปิด Lumivara ด้วยปุ่ม X (อย่ากด End task ถ้าไม่จำเป็น เพราะอาจทำให้ login ที่ยังไม่ได้บันทึกหายได้)
2. ดาวน์โหลด `Lumivara-Setup-x.y.z.exe` จากหน้า Release แล้วดับเบิลคลิก
   (ถ้า SmartScreen เตือน ให้กด More info แล้วกด Run anyway เพราะตัวติดตั้งยังไม่ได้ทำ code signing)
3. ถ้าตัวติดตั้งก็ไม่ผ่าน: ปิดแอปให้หมดใน Task Manager แล้วแตก `Lumivara-x.y.z-win.zip`
   วางทับใน `%LOCALAPPDATA%\Programs\app-lumivara`

## ข้อควรระวัง

- `build.files` ต้องมีทั้ง `desktop/*.cjs` และ `desktop/*.json` ถ้าเพิ่มไฟล์ชนิดอื่นที่ `main.cjs` ใช้ ต้องเพิ่มใน `files` ด้วย แล้วรันข้อ 5 ทุกครั้ง
- ห้ามเปลี่ยน `name`, `appId` หรือ `publish` ใน package.json (กระทบโฟลเดอร์ข้อมูล, การติดตั้งทับ และแหล่งอัปเดต)
- ไฟล์ใหญ่กว่า 25 MB คัดลอกจากเครื่อง build กลับ Mac ทีเดียวไม่ได้ ให้แบ่งเป็นชิ้นละ 20 MB แล้วต่อกลับ และเช็ก sha256 ทุกครั้ง
- Test ในโฟลเดอร์ `tests/` ยังไม่ผ่าน 19 ตัว (auto-farm, dashboard poll, Dash/Canvas, websocket bridge) ตั้งแต่ก่อนเปลี่ยนระบบอัปเดต ไม่เกี่ยวกับการ release
