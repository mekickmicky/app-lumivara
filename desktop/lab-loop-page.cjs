// Made by scripts/make-lab-loop.mjs from the Lab Loop extension (lab-loop.js). Do not edit here: change the extension and run
// that script again. Runs inside the game page before the game's own code; an account takes a new version when its game is
// switched off and on.
/* eslint-disable */
function labLoopPage() {
  if (window.top !== window || location.protocol !== 'https:' || !/(^|\.)lumivaraonline\.com$/.test(location.hostname)) return;
// Lab Loop: วนลงดัน Clone Laboratory
// อ่านสถานะจากข้อความที่เกมได้รับอยู่แล้ว (อ่านอย่างเดียว) แล้วสั่งงานผ่านปุ่ม คีย์บอร์ด และมินิแมพของเกม
// ยกเว้น Auto Dash ที่ส่งคำสั่ง dash (และคำสั่งเดินเดิมซ้ำหลัง dash) และการเปลี่ยนอาชีพกับสกิล Grand Light และ Strike ของ Templar ผ่าน WebSocket ของเกมโดยตรง
(() => {
  'use strict';
  if (window.__labLoop) return;

  // ---- ค่าที่ปรับได้ ----
  const CFG = {
    tickMs: 500,
    autoCheckMs: 3000, // toggle เช็ค Auto: กดเปิดห่างกันอย่างน้อยเท่านี้
    huntTickMs: 50, // ลำดับตีมอน: ดูเป้าถี่เท่านี้
    huntPressMs: 100, // กด Ctrl เปลี่ยนเป้าห่างกันอย่างน้อยเท่านี้
    huntSlowMs: 400, // แถบเป้าหมายยังไม่เปลี่ยนหลังกด รอได้นานสุดเท่านี้ก่อนกดซ้ำ
    huntHoldMs: 2500, // ตีตัวที่เลือกมานานเท่านี้แล้วเป้าหลุด จึงถือว่าเดินไปไม่ถึง
    huntPauseMs: 4000, // กดวนครบแล้วไม่เจอ พักเท่านี้ก่อนหาใหม่
    huntSkipMs: 15000, // เลือกแล้วบอทเดินไปไม่ถึง ข้ามตัวนั้นเท่านี้
    followTickMs: 200, // ตามหัวตี้: เช็คระยะถี่เท่านี้
    followDist: 10, // ค่าเริ่มต้นของระยะที่ทิ้งห่างจากหัวตี้ (พิกัดบนมินิแมพ 1 พิกัด = 32 พิกเซล)
    followGap: 2, // ไกลกว่าที่ตั้งเกินเท่านี้จึงเปิด Auto เดินต่อ จะได้ไม่เปิดปิดถี่ๆ
    followAutoMs: 800, // เปิด Auto ห่างกันอย่างน้อยเท่านี้
    followStuckMs: 6000, // เปิด Auto แล้วไม่ขยับนานเท่านี้ แตะพื้นพาเดินไปหาหัวตี้เอง
    followLostGap: 12, // เปิด Auto แล้วยิ่งห่างกว่าเดิมเกินเท่านี้ แปลว่าไปคนละทาง
    followStepMs: 1500, // ถอยแล้วไม่ขยับนานเท่านี้ ลองจุดอื่น
    dashTickMs: 100, // Auto Dash: เช็คถี่เท่านี้
    dashEveryMs: 2100, // คูลดาวน์ dash ของเกมคือ 2 วินาที เผื่อเวลาเน็ตแกว่ง
    dashClearMs: 500, // ไม่มีเป้าขึ้นต่อเนื่องนานเท่านี้ก่อน dash จะได้ไม่พุ่งออกระหว่างเปลี่ยนตัว
    dashRoom: 160, // dash ไป 120 พิกเซล จุดหมายใกล้กว่านี้ไม่ dash จะได้ไม่เลยจุด
    dashResumeMs: 250, // dash แล้วสั่งเดินไปจุดเดิมต่อ
    tankTickMs: 50, // Templar: เช็คถี่เท่านี้
    tankNear: 200, // มอนที่เป็นเป้าอยู่ใกล้กว่านี้ (พิกเซล) และเลือดลดแล้ว จึงนับว่าเดินมาถึง
    tankDelayMs: 300, // เดินมาถึงแล้วหน่วงก่อนเริ่มเดินซ้ายขวา
    tankWalkMs: 1500, // เดินข้างละเท่านี้ ไม่หยุด
    tankSquareGoMs: [800, 1000, 1200], // เดินสี่เหลี่ยม: ขาไป (ซ้าย ขึ้น) เดินด้านละเท่านี้ เลือกในแผง ค่าเริ่มต้นคือตัวสุดท้าย
    tankSquareMs: 2500, // เดินสี่เหลี่ยม: ขากลับ (ขวา ลง) เดินจนถึงแนวจุดเริ่ม ไม่นานเกินเท่านี้
    tankSquareRoom: 480, // เดินสี่เหลี่ยมไม่ให้ห่างกลางห้องเกินเท่านี้ (พิกเซล) จะได้ไม่ออกทางประตู
    tankSquareSpan: 350, // เผื่อที่ให้ด้านหนึ่งของสี่เหลี่ยมเท่านี้ เริ่มใกล้กำแพงจะขยับวงเข้าหากลางห้อง
    tankDashPx: 130, // dash ไป 120 พิกเซล เหลือทางน้อยกว่านี้ไม่ dash จะได้ไม่เลยมุม
    tankDashAt: 150, // เริ่มเดินแล้วนานเท่านี้จึง dash
    grandRetryMs: 300, // ส่ง Grand Light แล้วยังไม่ออก ส่งซ้ำห่างกันเท่านี้
    grandReach: 150, // รัศมีของ Grand Light ไม่มีมอนในวงไม่ใช้
    grandMinHp: 0.45, // Grand Light ใช้ HP 35% เลือดต่ำกว่านี้ไม่ใช้
    strikeReach: 170, // รัศมีของ Shield Sacrificial Strike
    strikeMinHp: 0.5, // Strike ใช้ HP 3% เลือดต่ำกว่านี้ไม่ใช้ เก็บไว้ให้ Grand Light
    strikeMinSp: 50, // Strike ใช้ SP 10 เหลือให้ Grand Light 40
    strikeHoldMs: 500, // Grand Light จะพร้อมในเท่านี้ ให้ Strike รอก่อน
    skillGapMs: 150, // ส่งสกิลห่างกันอย่างน้อยเท่านี้ ไม่ส่งสองสกิลพร้อมกัน
    barrierMinHp: 0.5, // Light-Reflect Barrier ใช้ HP 5% เลือดต่ำกว่านี้ไม่ใช้
    barrierMinSp: 65, // Light-Reflect ใช้ SP 25 เหลือให้ Grand Light 40
    prepWaitMs: 4000, // เตรียมของ: ถอนของหรือเปิดคลังแล้วรอเท่านี้
    prepOutMs: 3000, // ยาหมดทั้งกระเป๋าและคลังต่อเนื่องนานเท่านี้ จึงออกจากดัน
    prepTries: 2, // ถอนของชิ้นเดิมไม่สำเร็จครบเท่านี้ เลิกลองในรอบนี้
    prepMaxWeight: 0.85, // ถอนแล้วกระเป๋าต้องไม่หนักเกินเท่านี้ (90% เกมไม่ให้โจมตี)
    botReadyMs: 3000, // เห็นช่องตั้งค่าบอทแล้วรอค่าจากเซิร์ฟเวอร์เท่านี้ก่อนกด
    divineRetryMs: 3000,
    focusRetryMs: 3000, // ติ๊ก Focus (แสดงเลือดเป้าหมาย) ไม่ติด ลองใหม่ห่างเท่านี้
    shopPriceMs: 15000, // ซื้อของ: รอราคาตลาดกลางนานเท่านี้
    shopSettleMs: 3000, // ราคาตลาดมาแล้วรอให้นิ่งก่อนเลือกของ
    shopArriveMs: 12000, // กดซื้อแล้วรอของเข้ากระเป๋าเท่านี้ (เกมเองรอคำตอบ 10 วินาที)
    shopRetryMs: 60000, // ซื้อไม่ได้เพราะราคาหรือเงิน ลองใหม่ทุกเท่านี้
    shopMaxTimes: 3, // ซื้อของชิ้นเดิมไม่เกินเท่านี้ใน shopWindowMs
    shopWindowMs: 600000,
    fullExitMs: 10000, // ครบทั้งสองชั้นแล้วรอเท่านี้ก่อนออกไปหน้าเลือกตัวละคร
    fullRetryMs: 5000,
    fullTries: 3,
    prepSettleMs: 10000, // เข้าแมพใหม่ เช็คค่าบอทและอาชีพนานเท่านี้
    prepSaveMs: 1500, // ตั้งค่าบอทแล้วรอเกมบันทึก (0.6 วินาที) ก่อนเข้าดัน
    prepClassMs: 12000, // เปลี่ยนเป็น Templar ไม่สำเร็จนานเท่านี้ ลงดันต่อพร้อม ⚠️
    strikeYieldMs: 1500, // Grand Light พร้อมแล้วยังไม่ออกนานเท่านี้ Strike ไม่ต้องรอแล้ว
    tankDashEveryMs: 2050, // คูลดาวน์ dash ของเกมคือ 2 วินาที ยังไม่หมดให้รอแล้ว dash ในข้างนั้นเมื่อพร้อม
    tankStuckMs: 800, // กดเดินแล้วพิกัดไม่ขยับนานเท่านี้ (ติดกำแพง) เปลี่ยนข้างเลย
    tankCountAfterMs: 10000, // เริ่มเดินซ้ายขวานานเท่านี้ก่อน จึงเริ่มนับมอนเพื่อสลับอาชีพ
    tankFewer: 3, // เหลือเท่านี้หรือน้อยกว่าจึงสลับอาชีพ: ค่าเริ่มต้นของช่องในแผง
    tankFewerMax: 6, // ตั้งได้มากสุดเท่านี้
    tankStand: 6, // ค่าเริ่มต้นของช่องในแผง: มอนในจอเหลือเท่านี้หรือน้อยกว่าเลิกเดินซ้ายขวาและ dash ให้ Auto ตี
    tankStandMax: 18, // ตั้งได้มากสุดเท่านี้
    tankHealExtra: 4, // มีตัวฮีล (Cleric, Nekobaku) ในจอ เลิกเดินเร็วขึ้น: เมื่อเหลือ (ค่าที่ตั้ง + เท่านี้) หรือน้อยกว่า แล้วตีตัวฮีลก่อน
    grindMs: 120000, // ตีตัวเดิมรวมกันนานเท่านี้ยังไม่ล้ม เปลี่ยนไปตัวอื่น และ Templar เดินอยู่แต่ไม่มีมอนตายนานเท่านี้ หยุดเดินให้ Auto ตี
    duelRestMs: 60000, // เปลี่ยนไปอาชีพสำหรับตอนค้างไม่สำเร็จ รอเท่านี้ก่อนลองใหม่
    grindGapMs: 10000, // เป้าหลุดไปไม่เกินเท่านี้แล้วกลับมา ยังนับเป็นตัวเดิมต่อ
    grindRestMs: 60000, // เปลี่ยนแล้วไม่กลับไปตีตัวนั้นเท่านี้ (เว้นแต่ไม่มีตัวอื่น)
    grindPressMs: 500, // หนีตัวที่ตีไม่ลง กด Ctrl ห่างกว่าปกติ รอให้รู้ว่าเป็นตัวไหนแล้ว
    tankStallMs: 21000, // เดินนานเท่านี้ (Grand Light 3 รอบ) แล้วมอนไม่ลดเลย หยุดยืนตี เริ่มตอน Grand Light พร้อม
    tankStallWaitMs: 28000, // Grand Light ยังไม่พร้อม รอได้ถึงเท่านี้แล้วหยุดเลย
    tankStallStandMs: 8000, // หยุดนานเท่านี้ให้ Grand Light ออก 2 รอบ แล้วเดินต่อ
    tankStallMaxMs: 10000, // รอบที่ 2 ยังไม่ออก รอต่อได้ถึงเท่านี้
    tankManyMs: 1000, // หยุดเดินแล้วมอนกลับมามากกว่านั้นนานเท่านี้ จึงเดินต่อ
    tankFewMs: 300, // จำนวนต้องต่ำต่อเนื่องนานเท่านี้
    tankClearMs: 600, // ไม่มีมอนในจอต่อเนื่องนานเท่านี้ จึงนับว่าหมด
    tankNoTargetMs: 1500, // อยู่อาชีพที่เลือกแล้วไม่มีเป้าหมายขึ้นนานเท่านี้ ก็นับว่าหมด
    tankUpMs: 300, // กลับเป็น Templar แล้วเดิน W นานเท่านี้
    swapRetryMs: 1500, // ส่งคำสั่งเปลี่ยนอาชีพแล้วยังไม่เปลี่ยน ส่งซ้ำห่างกันเท่านี้
    swapCooldownMs: 3100, // คูลดาวน์เปลี่ยนอาชีพของเกมคือ 3 วินาที เผื่อเวลาเน็ตแกว่ง
    swapGiveUpMs: 8000, // เปลี่ยนไปอาชีพที่เลือกไม่สำเร็จนานเท่านี้ เดินซ้ายขวาต่อจนหมดห้อง
    leavingMs: 10000, // กดออกแล้วถือว่ากำลังออกนานเท่านี้ ช่วงนี้ไม่เปิด Auto
    backToTownMs: 5000, // ออกจากห้องกลับมา Neon แล้วรอก่อนกด Space เริ่มรอบใหม่
    enterRetryMs: 5000, // หัวหน้ากดปุ่มพาเข้าซ้ำห่างกันเท่าไร
    selfReviveRetryMs: 3000, // กดเกิดจุดเดิมแล้วยังไม่ฟื้น กดซ้ำห่างกันเท่าไร
    reviveDelayMs: 2500, // รอก่อนชุบเพื่อน ให้เวลาตัวที่เกิดจุดเดิมเองลุกก่อน จะได้ไม่เสียสิทธิ์
    reviveTurnMs: 3000, // คนถัดไปรอกี่ ms ก่อนชุบ กันทุกคนใช้สิทธิ์กับคนเดียวกัน
    reviveTryMs: 8000, // ให้เวลาเดินไปชุบ
    afterBossMs: 3000, // บอสตายแล้วรอก่อนเดินไปกล่อง
    walkRetryMs: 2500, // ไม่ขยับนานเท่านี้ ให้คลิกมินิแมพใหม่ (ในเมือง)
    tapMs: 1500, // ในดัน: แตะพื้นนำทางซ้ำห่างกันไม่เกินเท่านี้
    tapStuckMs: 1000, // ในดัน: แตะแล้วไม่ขยับนานเท่านี้ ให้ลองทิศอื่น
    openHoldMs: 2500, // กดเปิดหีบแล้วหยุดนิ่งรอเกมตอบ
    chestReach: 60, // ระยะห่างจากกล่อง (พิกเซลในแมพ) ที่จะกด Space
    rewardWaitMs: 8000, // กล่องเปิดแล้วนานเท่านี้ยังไม่มีหน้าต่างรับของ ให้เตือน (ไม่ออกจากห้องเอง)
    noChestWarnMs: 60000, // เกมบอกว่าเคลียร์แล้วนานเท่านี้ยังไม่มีหีบ ให้เตือน (ไม่ออกจากห้องเอง)
    claimDelayMs: 3000, // หน้าต่างรับของขึ้นแล้วรอก่อนกดรับทั้งหมด
    claimConfirmMs: 3000, // กดรับแล้วหน้าต่างต้องปิดและไม่เด้งกลับมานานเท่านี้ จึงนับว่ารับสำเร็จ
    claimSlowMs: 10000, // กดรับแล้วเด้งกลับหลายครั้ง (กระเป๋าเต็ม) เว้นระยะกดใหม่
    allDeadLeaveMs: 20000, // ตายหมดทั้งตี้ ไม่มีใครชุบได้
    allDeadReviveMs: 2000, // ตายครบทุกคนแล้วรอเท่านี้ ทุกตัวจะได้กดเกิดพร้อมกัน
    wipeLimit: 10, // toggle ออกเมื่อตายหมดตี้: ค่าเริ่มต้นของช่องจำนวนครั้งในแผง
    stuckMin: 5, // toggle ออกเมื่อห้องไม่คืบหน้า: ค่าเริ่มต้นของช่องจำนวนนาทีในแผง
    stuckMinLow: 3, // ตั้งต่ำสุด ให้มีเวลาเปลี่ยนตัวตีก่อน
    stuckMinHigh: 30,
    stuckStep: 0.02, // เลือดต่ำกว่าที่เคยต่ำสุดเกินส่วนนี้ นับว่าคืบหน้า
    npcRange: 380, // เกมให้เข้าดันได้เมื่ออยู่ห่างจุดประจำของดร.เวกาไม่เกิน 420 ไม่ว่าตัวเวกาเดินไปทางไหน
    npcNear: 120, // เดินเข้าไปใกล้เท่านี้ก่อน เวกาจะหยุดเดิน
    npcTries: 4, // อยู่ในระยะแล้วแต่เข้าใกล้กว่านี้ไม่ได้ คลิกเดินครบเท่านี้ให้เริ่มเลย
  };
  const LAB = 'clonelab';
  const TOWN = 'neon';
  const NPC = { x: 1536, y: 1600 }; // ดร.เวกา
  const MAP_WIDTH = { [LAB]: 6144, [TOWN]: 3072 };
  const ZOOMS = [1, 1.5, 2, 3, 4];

  // ---- อ่านข้อมูลจาก WebSocket ----
  let self = {};
  let socket = null;
  const opened = new WeakMap(); // ลำดับที่เกมเปิด socket
  let openCount = 0;
  let heardAt = 0; // เวลาที่ได้ข้อความล่าสุดจากเกม ใช้ดูว่ายังต่อกับเซิร์ฟเวอร์อยู่
  const partyAt = new Map(); // ตำแหน่งของคนในปาร์ตี้
  // ทางที่คนในปาร์ตี้เดินผ่านมาแล้วในชั้นนี้ เดินได้แน่นอน ใช้หาทางอ้อมกำแพง (ช่องละ 64 พิกเซล)
  const trail = { floor: 0, links: new Map(), last: new Map() };
  const track = (id, x, y) => {
    const floor = self.depths ? self.depths.floor || 1 : 0;
    if (trail.floor !== floor) { trail.floor = floor; trail.links.clear(); trail.last.clear(); }
    if (!floor || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const cell = [Math.floor(x / 64), Math.floor(y / 64)];
    const key = cell.join();
    const from = trail.last.get(id);
    trail.last.set(id, key);
    if (!trail.links.has(key)) trail.links.set(key, new Set());
    if (!from || from === key) return;
    const [fx, fy] = from.split(',').map(Number);
    if (Math.max(Math.abs(fx - cell[0]), Math.abs(fy - cell[1])) > 4) return; // กระโดดไกล คือวาร์ป ไม่ใช่ทางเดิน
    trail.links.get(from)?.add(key); trail.links.get(key).add(from);
  };
  const wipes = { count: 0, down: false }; // ตายหมดทั้งตี้กี่ครั้งในรอบนี้
  // นับจากข้อความของเกมโดยตรง บางตัวกดเกิดทันที ถ้ารอเช็คเป็นรอบอาจไม่ทันเห็นว่าตายครบ
  const countWipe = () => {
    const inside = (self.depths?.members || []).filter((m) => m.here);
    if (!inside.length) return;
    const down = inside.every((m) => m.dead || m.hp === 0);
    if (down && !wipes.down) wipes.count += 1;
    wipes.down = down;
  };
  // มอนที่อยู่รอบตัว จากข้อความของเกม ใช้ดูว่ามีตัวที่อยากตีก่อนในจอไหม จะได้ไม่กดเปลี่ยนเป้าเปล่าๆ
  const JOBS = [
    ['swordman', 'Swordsman'], ['mage', 'Mage'], ['archer', 'Archer'], ['acolyte', 'Cleric'], ['merchant', 'Merchant'], ['thief', 'Thief'],
    ['nekobaku', 'Nekobaku'], ['templar', 'Templar'], ['kensei', 'Kensei'], ['ironfist', 'Iron Fist'], ['harvestknight', 'HarvestKnight'],
    ['mamushi', 'Mamushi'], ['sinister', 'Sinister'], ['necromancer', 'Necromancer'], ['king', 'The King'],
  ];
  const HEALERS = ['acolyte', 'nekobaku']; // ฮีลมอนตัวอื่นได้
  const BASE_JOBS = 6; // ที่เหลือคืออาชีพขั้นสูง
  const jobName = (job) => JOBS.find(([id]) => id === job)?.[1] || job;
  const mobJobs = new Map(); // เลขมอน -> อาชีพของโคลน
  const mobLeads = new Set(); // เลขมอนที่เป็น Leader เกมดูจากชื่อที่ขึ้นต้นว่า Leader เหมือนกัน
  const mobsAt = new Map(); // เลขมอน -> { x, y, hp, alive }
  let mobArea = '';
  let killAt = 0; // เวลาที่มอนในแล็บตายล่าสุด
  const readMobs = (msg) => {
    if (msg.v !== undefined) mobsAt.clear();
    if (self.area !== mobArea) { mobArea = self.area; mobJobs.clear(); mobLeads.clear(); mobsAt.clear(); }
    for (const mob of Array.isArray(msg.mobInfo) ? msg.mobInfo : []) {
      const job = /^clone-([a-z]+)/.exec(mob?.key || '')?.[1];
      if (job) mobJobs.set(mob.id, job); else mobJobs.delete(mob?.id);
      if (/^Leader /.test(mob?.name || '')) mobLeads.add(mob.id); else mobLeads.delete(mob?.id);
    }
    for (const id of Array.isArray(msg.mg) ? msg.mg : []) mobsAt.delete(id);
    for (const row of Array.isArray(msg.mobs) ? msg.mobs : []) {
      if (!Array.isArray(row)) continue;
      const [id, x, y, hp, alive, , to] = row;
      if (!alive && mobJobs.has(id) && mobsAt.get(id)?.alive) killAt = Date.now();
      // กำลังเดินอยู่ เกมบอกจุดปลายทางมาครั้งเดียว
      mobsAt.set(id, { x: Array.isArray(to) ? to[0] : x, y: Array.isArray(to) ? to[1] : y, hp, alive: !!alive });
    }
  };
  // ตำแหน่งล่าสุดของตัวเองที่เซิร์ฟเวอร์บอก ใช้ดูว่ากำลังเดินไปทางไหน
  const steps = [];
  // คำสั่งเดินล่าสุดที่เกมส่งออกไป และเวลาที่ dash ล่าสุด (รวมที่ผู้ใช้กดเอง)
  const sent = { ws: null, type: '', move: null, serial: 0, dashAt: 0, mob: undefined };
  const onSend = (ws, data) => {
    if (typeof data !== 'string' || !/"type":"(move|stop|attack|attackPlayer|pickup|travel|dash)"/.test(data)) return;
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (msg.type === 'dash') { sent.dashAt = Date.now(); return; }
    if (msg.type === 'attack') sent.mob = msg.mob;
    sent.ws = ws; sent.type = msg.type; sent.serial += 1;
    sent.move = msg.type === 'move' && Number.isFinite(msg.x) && Number.isFinite(msg.y) ? msg : null;
  };
  // หัวตี้คือใคร และผู้เล่นที่เห็นอยู่ตอนนี้อยู่ตรงไหน (ข้อมูลปาร์ตี้อาจมาช้ากว่าตอนที่เห็นตัวกัน จึงใช้อันที่ใหม่กว่า)
  let partyLead = '';
  const playerIds = new Map(); // เกมส่งเลขย่อแทน id หลังจากบอกครั้งแรก
  const playersAt = new Map();
  const readPlayers = (msg) => {
    if (msg.v !== undefined) { playerIds.clear(); playersAt.clear(); }
    if (msg.party === null || msg.partyRows?.reset) partyLead = '';
    if (msg.party) partyLead = msg.party.leader || '';
    if (msg.partyRows?.top?.leader !== undefined) partyLead = msg.partyRows.top.leader;
    for (const row of Array.isArray(msg.players) ? msg.players : []) {
      if (!row || typeof row !== 'object') continue;
      if (row.n !== undefined && row.id !== undefined) playerIds.set(row.n, row.id);
      const id = row.id ?? playerIds.get(row.n);
      if (id && Number.isFinite(row.x) && Number.isFinite(row.y)) playersAt.set(id, { t: Date.now(), x: row.x, y: row.y, to: Array.isArray(row.to) ? row.to : null });
    }
  };
  const memberAt = (id) => {
    const party = partyAt.get(id);
    const seen = playersAt.get(id);
    if (!seen || (party?.t ?? 0) > seen.t) return Number.isFinite(party?.x) && Number.isFinite(party?.y) ? party : null;
    if (!seen.to) return seen;
    // กำลังเดินอยู่ เกมบอกปลายทางและความเร็วมาครั้งเดียว คิดตำแหน่งตอนนี้เอง
    const [x, y, speed] = seen.to;
    const far = Math.hypot(x - seen.x, y - seen.y);
    const part = far ? Math.min(1, (speed || 0) * (Date.now() - seen.t) / 1000 / far) : 1;
    return { x: seen.x + (x - seen.x) * part, y: seen.y + (y - seen.y) * part };
  };
  // คูลดาวน์ของ Grand Light เกมส่งเวลาที่จะพร้อมมา (ตามนาฬิกาของเซิร์ฟเวอร์) ทุกครั้งที่สกิลออก รวมส่วนที่ลดคูลดาวน์แล้ว
  const GRAND = 'lightdevastation';
  const STRIKE = 'sacrificestrike';
  const BARRIER = 'lightbarrier';
  const grand = { readyAt: 0, clock: 0, casts: 0 };
  let strikeAt = 0; // เวลาที่ Strike จะพร้อม
  let barrierAt = 0; // เวลาที่ Light-Reflect Barrier จะพร้อม
  const readGrand = (msg) => {
    if (Number.isFinite(msg.time)) grand.clock = msg.time - Date.now();
    const rows = msg.cdRows;
    if (!rows) return;
    if (rows.reset || rows.del?.includes(GRAND)) grand.readyAt = 0;
    if (rows.reset || rows.del?.includes(STRIKE)) strikeAt = 0;
    if (Number.isFinite(rows.set?.[STRIKE])) strikeAt = rows.set[STRIKE];
    if (rows.reset || rows.del?.includes(BARRIER)) barrierAt = 0;
    if (Number.isFinite(rows.set?.[BARRIER])) barrierAt = rows.set[BARRIER];
    const at = rows.set?.[GRAND];
    if (!Number.isFinite(at)) return;
    if (!rows.reset && at > grand.readyAt) grand.casts += 1;
    grand.readyAt = at;
  };
  const grandWait = () => Math.max(0, grand.readyAt - Date.now() - grand.clock);
  // ของในกระเป๋าและในคลัง เกมส่งครบครั้งแรก แล้วส่งเฉพาะชิ้นที่เปลี่ยน
  const stock = { id: '', ws: null, known: false, bag: {}, vault: null };
  const applyRows = (counts, rows) => {
    const next = rows.reset ? {} : { ...counts };
    Object.assign(next, rows.set);
    for (const id of rows.del || []) delete next[id];
    return next;
  };
  const readStock = (ws, msg) => {
    if (stock.id !== self.id) Object.assign(stock, { id: self.id, ws: null, vault: null });
    if (stock.ws !== ws) Object.assign(stock, { ws, known: false, bag: {} });
    if (msg.self?.inventory) { stock.bag = { ...msg.self.inventory }; stock.known = true; }
    // นับว่ารู้ครบเมื่อได้ข้อมูลชุดเต็มเท่านั้น ได้แค่ชิ้นที่เปลี่ยนห้ามเดาว่าชิ้นอื่นหมด
    if (msg.invRows) { stock.bag = applyRows(stock.bag, msg.invRows); if (msg.invRows.reset || msg.self?.id !== undefined) stock.known = true; }
    else if (msg.unset?.includes?.('inventory')) stock.bag = {};
    // ย้ายแมพแล้วเกมอาจไม่ส่งของในคลังซ้ำ ใช้ของที่รู้ล่าสุดต่อ
    if (msg.self?.storage?.inventory) { stock.vault = { ...msg.self.storage.inventory }; }
    const rows = msg.bagRows?.storage?.inventory;
    if (rows) { stock.vault = applyRows(stock.vault, rows); }
  };
  let jobAt = 0; // เวลาที่เกมบอกว่าอาชีพเปลี่ยนล่าสุด
  const onMessage = (ws, data) => {
    if (ws === socket) heardAt = Date.now();
    else if ((opened.get(ws) ?? 0) < (opened.get(socket) ?? 0)) return; // socket เก่า
    if (typeof data !== 'string' || !/"(self|unset|cdRows|party|partyRows|players|mobs|mobInfo|mg|invRows|bagRows)"/.test(data)) return;
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    readPlayers(msg);
    if (msg.partyRows?.reset) partyAt.clear();
    for (const m of [...(msg.party?.members || []), ...(msg.partyRows?.members || [])]) {
      if (m?.id) partyAt.set(m.id, { ...partyAt.get(m.id), ...(Number.isFinite(m.x) && { x: m.x }), ...(Number.isFinite(m.y) && { y: m.y }), ...((Number.isFinite(m.x) || Number.isFinite(m.y)) && { t: Date.now() }) });
      const at = m?.id && partyAt.get(m.id);
      if (at) track(m.id, at.x, at.y);
    }
    const hasSelf = msg.self && typeof msg.self === 'object' && !Array.isArray(msg.self);
    if (!hasSelf && !Array.isArray(msg.unset) && !msg.cdRows && !msg.mobs && !msg.mobInfo && !msg.mg && !msg.invRows && !msg.bagRows) return;
    // ย้ายแมพ เกมจะเปิด socket ใหม่และส่งข้อมูลเต็ม (มี id) มาอีกครั้ง ข้อความที่ค้างมาจาก socket เก่าต้องทิ้งเหมือนที่เกมทำ
    // ไม่อย่างนั้นข้อมูลตัวละครจะหายทั้งชุด แล้วบอทหยุดนิ่งจนกว่าจะรีเฟรช
    if (ws !== socket) { if (!hasSelf || msg.self.id === undefined) return; socket = ws; self = {}; steps.length = 0; setTimeout(tick, 0); } // เช็คทันที ถ้าถูกพาออกจากแล็บจะได้ปิด Auto ก่อนไปตีมอน
    readGrand(msg);
    if (hasSelf && self.classId && msg.self.classId && msg.self.classId !== self.classId) jobAt = Date.now();
    if (hasSelf) Object.assign(self, msg.self);
    if (hasSelf && (msg.self.x !== undefined || msg.self.y !== undefined) && Number.isFinite(self.x) && Number.isFinite(self.y)) {
      steps.push({ t: Date.now(), x: self.x, y: self.y });
      if (steps.length > 60) steps.shift();
    }
    for (const key of msg.unset || []) delete self[key];
    readStock(ws, msg);
    readMobs(msg);
    if (msg.self?.depths) countWipe();
  };
  const NativeWebSocket = window.WebSocket;
  window.WebSocket = new Proxy(NativeWebSocket, {
    construct(target, args, newTarget) {
      const ws = Reflect.construct(target, args, newTarget);
      opened.set(ws, openCount += 1);
      try { ws.addEventListener('message', (event) => onMessage(ws, event.data)); } catch {}
      const send = ws.send;
      ws.send = function (data) { try { onSend(ws, data); } catch {} return send.call(ws, data); };
      return ws;
    },
  });

  // ---- ตัวช่วย ----
  const $ = (selector) => document.querySelector(selector);
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    for (let node = el; node instanceof Element; node = node.parentElement) {
      if (node.hidden || getComputedStyle(node).display === 'none') return false;
    }
    return true;
  };
  const ready = (el) => shown(el) && !el.disabled;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const last = {};
  const due = (name, ms) => {
    const now = Date.now();
    if (now - (last[name] ?? -Infinity) < ms) return false;
    last[name] = now;
    return true;
  };
  const keyCode = (action, fallback) => {
    try { return JSON.parse(localStorage.getItem('pixelrpg.keybinds.v1'))?.key?.[action] || fallback; } catch { return fallback; }
  };
  const fireKey = (type, code) => {
    const key = code === 'Space' ? ' ' : /^Control/.test(code) ? 'Control' : /^Shift/.test(code) ? 'Shift' : code.replace(/^Key/, '').toLowerCase();
    document.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
  };
  const press = (action, fallback, holdMs = 60) => {
    const code = keyCode(action, fallback);
    fireKey('keydown', code);
    setTimeout(() => fireKey('keyup', code), holdMs);
  };
  const area = () => {
    const name = ($('.minimap-name')?.textContent || '').toLowerCase();
    if (name.includes('clone laboratory')) return LAB;
    if (name.includes('neon sprawl')) return TOWN;
    return name ? 'other' : self.area || '';
  };
  const position = () => {
    // มินิแมพบอกพิกัดเป็นช่อง ช่องละ 32 พิกเซล และอัปเดตตลอด ส่วน packet อาจไม่ส่ง x,y ของตัวเองทุกครั้ง
    const m = ($('.minimap-coords')?.textContent || '').match(/(-?\d+)\s*,\s*(-?\d+)/);
    if (m) return { x: (Number(m[1]) + 0.5) * 32, y: (Number(m[2]) + 0.5) * 32 };
    return Number.isFinite(self.x) && Number.isFinite(self.y) ? { x: self.x, y: self.y } : null;
  };

  const autoButton = () => document.getElementById('bot-run') || document.getElementById('auto-play');
  const isAuto = () => autoButton()?.getAttribute('aria-pressed') === 'true';
  const setAuto = (on) => {
    const button = autoButton();
    if (!button || button.disabled || isAuto() === on) return;
    // ล็อกบอทอยู่ เกมไม่ยอมให้ปิด Auto ปลดชั่วครู่แล้วล็อกคืน
    const locked = !on && isLocked();
    if (locked) flipLock();
    button.click();
    if (locked && !isLocked()) flipLock();
  };

  // คลิกมินิแมพ เกมจะหาทางเดินอ้อมกำแพงให้เอง
  const clickMinimap = (map, target) => {
    const canvas = document.getElementById('minimap');
    const box = canvas?.closest('section.minimap');
    if (!canvas) return false;
    if (box?.classList.contains('collapsed')) { document.getElementById('minimap-toggle')?.click(); return false; }
    const rect = canvas.getBoundingClientRect();
    const me = position();
    if (!(rect.width > 0) || !(rect.height > 0) || !me) return false;
    let zoom = 1;
    try {
      const pair = (localStorage.getItem('pixelrpg.minimap-zoom') || '0,0').split(',').map(Number);
      zoom = ZOOMS[pair[box?.classList.contains('expanded') ? 1 : 0]] || 1;
    } catch {}
    const scale = 256 / MAP_WIDTH[map]; // ทั้งสองแมพเป็นสี่เหลี่ยมจัตุรัส
    const view = 256 / zoom;
    const clamp = (value, max) => Math.max(0, Math.min(max, value));
    const left = clamp(me.x * scale - view / 2, 256 - view);
    const top = clamp(me.y * scale - view / 2, 256 - view);
    // เป้าหมายอยู่นอกมินิแมพที่ซูมไว้ ให้เดินไปขอบก่อน แล้วรอบหน้าคลิกใหม่
    const fx = Math.max(0.03, Math.min(0.97, (target.x * scale - left) / view));
    const fy = Math.max(0.03, Math.min(0.97, (target.y * scale - top) / view));
    canvas.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true, view: window,
      clientX: rect.left + fx * rect.width, clientY: rect.top + fy * rect.height,
    }));
    return true;
  };

  // แตะพื้นในจอเกมขณะ Auto เปิดอยู่: ตัวละครเดินไปจุดนั้นโดยบอทไม่หยุด แล้วบอทตีต่อเอง
  // (มินิแมพใช้ในดันไม่ได้ เพราะเกมปิด Auto ทุกครั้งที่คลิก)
  const gameCanvas = () => document.querySelector('#game canvas');
  // กี่พิกเซลบนจอต่อ 1 พิกเซลในแมพ คิดแบบเดียวกับกล้องของเกม
  const cameraScale = () => {
    const ratio = window.devicePixelRatio || 1;
    const short = Math.min(innerWidth, innerHeight) * ratio;
    let normal = Math.max(1, Math.floor(short / 320));
    if (Math.abs(short / (normal + 1) - 320) < Math.abs(short / normal - 320)) normal += 1;
    let view = NaN;
    try { view = Number(localStorage.getItem('pixelrpg.view-height')) || NaN; } catch {}
    let level = normal;
    if (view > 0) {
      for (let n = 1; n <= normal + 1; n += 1) {
        if (n > normal && short / n < 200) break;
        if (Math.abs(short / n - view) < Math.abs(short / level - view)) level = n;
      }
    }
    return level / ratio;
  };
  const lockButton = () => document.getElementById('auto-lock');
  const isLocked = () => !!lockButton()?.classList.contains('locked');
  const flipLock = () => {
    const button = lockButton();
    const before = isLocked();
    button.click();
    if (isLocked() !== before) return;
    for (const type of ['pointerdown', 'pointerup']) button.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, isPrimary: true }));
  };
  const tapGround = (dx, dy) => {
    const canvas = gameCanvas();
    const rect = canvas.getBoundingClientRect();
    const scale = cameraScale();
    const at = {
      bubbles: true, cancelable: true, view: window, button: 0, pointerType: 'mouse', isPrimary: true,
      clientX: rect.left + rect.width / 2 + dx * scale, clientY: rect.top + rect.height / 2 + dy * scale,
    };
    // ล็อกบอทอยู่ เกมไม่รับการแตะพื้น ปลดชั่วครู่แล้วล็อกคืนทันที
    const locked = isLocked();
    if (locked) flipLock();
    canvas.dispatchEvent(new PointerEvent('mousedown', { ...at, buttons: 1 }));
    canvas.dispatchEvent(new PointerEvent('pointerup', at));
    canvas.dispatchEvent(new PointerEvent('mouseup', at));
    if (locked && !isLocked()) flipLock();
  };
  // จุดที่ห้ามแตะ: โดนตัวเพื่อนหรือหีบ เกมจะนับว่าเลือกคนหรือเปิดหีบแทนการเดิน
  const onSomething = (x, y) => {
    for (const [id, at] of partyAt) if (id !== self.id && Math.abs(x - at.x) < 50 && y > at.y - 110 && y < at.y + 40) return true;
    return (self.depths?.chests || []).some((c) => Math.abs(x - c.x) <= 56 && y >= c.y - 104 && y <= c.y + 40);
  };
  // หาทางตามรอยเท้าของปาร์ตี้ คืนลำดับจุดจากตัวเราไปถึงเป้าหมาย
  const trailTo = (me, target) => {
    const center = (key) => { const [x, y] = key.split(',').map(Number); return { x: x * 64 + 32, y: y * 64 + 32 }; };
    const from = new Map();
    const queue = [...trail.links.keys()].filter((key) => dist(center(key), me) < 110);
    for (const key of queue) from.set(key, null);
    for (let i = 0; i < queue.length; i += 1) {
      const key = queue[i];
      if (dist(center(key), target) < 160) {
        const path = [];
        for (let k = key; k; k = from.get(k)) path.unshift(center(k));
        return path;
      }
      const [x, y] = key.split(',').map(Number);
      const near = [];
      for (let ax = -1; ax <= 1; ax += 1) for (let ay = -1; ay <= 1; ay += 1) near.push(`${x + ax},${y + ay}`);
      for (const next of [...trail.links.get(key), ...near]) if (trail.links.has(next) && !from.has(next)) { from.set(next, key); queue.push(next); }
    }
    return null;
  };
  const TURNS = [0, 40, -40, 80, -80, 125, -125];
  const tapWalk = (target, name) => {
    const now = Date.now();
    const me = position();
    if (!me || !gameCanvas()) return;
    const key = `tap:${name}`; // เป้าหมายขยับได้เล็กน้อยตามฝั่งที่เรายืน จึงจำด้วยชื่อ
    if (walk?.key !== key) walk = { key, at: 0, movedAt: now, x: me.x, y: me.y, best: Infinity, tries: 0, goal: null, trail: false };
    if (me.x !== walk.x || me.y !== walk.y) { walk.x = me.x; walk.y = me.y; walk.movedAt = now; }
    const away = dist(me, target);
    if (away < walk.best - 48) { walk.best = away; if (!walk.trail) walk.tries = 0; }
    const stuck = now - Math.max(walk.movedAt, walk.at) >= CFG.tapStuckMs;
    if (walk.goal && !stuck && now - walk.at < CFG.tapMs && dist(me, walk.goal) > 64) return;
    if (stuck && walk.goal) walk.tries += 1;
    else if (walk.tries) walk.tries = Math.max(0, walk.tries - 2); // เลี้ยวหลบมาแล้ว ค่อยๆ หันกลับไปหาเป้าหมาย
    if ($('#mm-btn-mount')?.classList.contains('active')) press('sit', 'KeyR'); // นั่งอยู่ เกมไม่ยอมให้เดิน
    // แตะได้เฉพาะพื้นที่เห็นในจอ
    const rect = gameCanvas().getBoundingClientRect();
    const scale = cameraScale();
    const halfX = rect.width / scale / 2 * 0.8;
    const halfY = rect.height / scale / 2 * 0.8;
    const inView = (point) => Math.abs(point.x - me.x) <= halfX && Math.abs(point.y - me.y) <= halfY;
    // เดินตรงไปแล้วติดกำแพง ให้ตามรอยเท้าของปาร์ตี้แทน
    let next = target;
    if (walk.tries || walk.trail) {
      const path = trailTo(me, target);
      if (path && !walk.trail) walk.tries = 0;
      walk.trail = !!path;
      const seen = (path || []).findIndex((point) => !inView(point));
      if (seen > 0) next = path[seen - 1]; // เดินทีละช่วงเท่าที่เห็นในจอ
      else if (path) next = dist(me, path.at(-1)) > 64 ? path.at(-1) : target;
    }
    const dx = next.x - me.x;
    const dy = next.y - me.y;
    const fit = Math.min(1, halfX / Math.abs(dx || 1), halfY / Math.abs(dy || 1));
    const before = isAuto();
    for (let i = 0; i < TURNS.length; i += 1) {
      const turn = TURNS[(walk.tries + i) % TURNS.length] * Math.PI / 180;
      let x = (dx * Math.cos(turn) - dy * Math.sin(turn)) * fit;
      let y = (dx * Math.sin(turn) + dy * Math.cos(turn)) * fit;
      const cut = Math.min(1, halfX / Math.abs(x || 1), halfY / Math.abs(y || 1));
      x *= cut; y *= cut;
      if (onSomething(me.x + x, me.y + y)) continue;
      tapGround(x, y);
      walk.at = now; walk.goal = { x: me.x + x, y: me.y + y };
      if (isAuto() === before) return;
      // แตะโดนของที่ไม่ใช่พื้น เกมปิด Auto รอบหน้าลองทิศอื่น ส่วน Auto ให้ toggle เช็ค Auto เปิดคืน
      walk.tries += 1;
      return;
    }
  };

  let walk = null;
  const OFFSETS = [[0, 0], [0, 48], [-48, 0], [48, 0], [0, -48]];
  const walkTo = (map, target, name) => {
    // ไปหีบใช้มินิแมพ เกมหาทางให้ทั้งเส้น ส่วนการแตะพื้นไปได้แค่จุดที่เห็นในจอ จึงหลงในมุมที่ทางออกอยู่คนละทิศกับหีบ
    if (map === LAB && name !== 'chest') { tapWalk(target, name); return; }
    const now = Date.now();
    const me = position();
    if (!me) return;
    const key = `${map}:${Math.round(target.x)}:${Math.round(target.y)}`;
    if (walk?.key !== key) walk = { key, at: 0, x: NaN, y: NaN, tries: 0 };
    if (me.x !== walk.x || me.y !== walk.y) {
      const first = walk.at === 0;
      walk.x = me.x; walk.y = me.y;
      if (!first) { walk.at = now; return; }
    }
    if (now - walk.at < CFG.walkRetryMs) return;
    if ($('#mm-btn-mount')?.classList.contains('active')) press('sit', 'KeyR'); // นั่งอยู่ เกมไม่ยอมให้เดิน
    const [dx, dy] = OFFSETS[walk.tries % OFFSETS.length]; // ติดอยู่ ลองจุดข้างๆ
    if (clickMinimap(map, { x: target.x + dx, y: target.y + dy })) { walk.at = now; walk.tries += 1; }
  };

  // ---- ค่าที่ผู้ใช้ตั้ง แยกตามตัวละคร ----
  const STORE = 'labLoop.v1';
  const readAll = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
  const SWITCHES = ['priest', 'wipeLeave', 'dash', 'follow', 'tank', 'square', 'stallStand', 'prep', 'prepBuy', 'lateLead'];
  const amount = (value, normal, max) => Math.max(1, Math.min(max, Math.round(Number(value)) || normal));
  const settings = () => {
    const saved = (self.id && readAll()[self.id]) || {};
    // role: 'leader' | 'member' | '' (ปิด) ค่าจากเวอร์ชันก่อนเก็บเป็น on + leader
    const role = saved.role ?? (saved.on ? (saved.leader ? 'leader' : 'member') : '');
    const opt = { role, wipeLimit: saved.wipeLimit ?? CFG.wipeLimit, followDist: saved.followDist ?? CFG.followDist };
    for (const name of SWITCHES) opt[name] = saved[name] === true;
    // ชั้นที่หัวหน้าพาเข้า ค่าเดิมก่อนเกมแยกดัน: เปิด "ลงแค่ชั้น 1" คือชั้น 1 ปิดไว้คือลงถึงชั้น 2
    opt.floor = saved.floor ?? (saved.role && saved.floorOne === false ? 2 : 1);
    opt.hunt = Array.isArray(saved.hunt) ? saved.hunt.filter((job) => JOBS.some(([id]) => id === job)) : [];
    opt.squareMs = CFG.tankSquareGoMs.includes(saved.squareMs) ? saved.squareMs : CFG.tankSquareGoMs.at(-1);
    opt.swapFew = Math.max(1, Math.min(CFG.tankFewerMax, Math.round(Number(saved.swapFew)) || CFG.tankFewer));
    opt.tankStand = Math.max(1, Math.min(CFG.tankStandMax, Math.round(Number(saved.tankStand)) || CFG.tankStand));
    opt.refill = {}; // ของแต่ละอย่าง: เหลือเท่านี้เริ่มเติม (0 = หมดก่อน) และเติมครั้งละเท่าไร ใช้ทั้งตอนซื้อและตอนถอน
    for (const item of PREP) {
      const own = saved.refill?.[item.id] || {};
      opt.refill[item.id] = { low: Math.max(0, Math.min(item.max, Math.round(Number(own.low ?? item.low)) || 0)), amount: amount(own.amount, item.amount, item.max) };
    }
    opt.swapJob = typeof saved.swapJob === 'string' && saved.swapJob !== 'templar' ? saved.swapJob : ''; // '' = ไม่สลับอาชีพ
    opt.stuckJob = typeof saved.stuckJob === 'string' && saved.stuckJob !== 'templar' ? saved.stuckJob : ''; // ตีค้างแล้วเปลี่ยนไปอาชีพนี้ '' = ไม่เปลี่ยน
    opt.longSwap = saved.longSwap !== false; // เปิดไว้ตั้งแต่แรก
    opt.stuckLeave = saved.stuckLeave !== false; // เปิดไว้ตั้งแต่แรกเหมือนกัน
    opt.stuckMin = Math.max(CFG.stuckMinLow, Math.min(CFG.stuckMinHigh, Math.round(Number(saved.stuckMin)) || CFG.stuckMin));
    opt.payRevive = !!role; // หัวหน้าและลูกทีม: ตายหมดตี้แล้วจ่าย Silver เกิดเองเสมอ
    // ยังไม่เคยตั้ง: เปิดไว้เมื่อใช้ toggle อื่นอยู่ ปิดทุกอย่างไว้ก็ไม่ไปยุ่งกับ Auto
    opt.checkAuto = saved.checkAuto ?? (!!role || SWITCHES.some((name) => !['dash', 'follow', 'tank', 'square', 'stallStand', 'prep', 'prepBuy', 'lateLead'].includes(name) && opt[name]));
    return opt;
  };
  const save = (patch) => {
    if (!self.id) return;
    const all = readAll();
    all[self.id] = { ...settings(), checkAuto: all[self.id]?.checkAuto, ...patch };
    try { localStorage.setItem(STORE, JSON.stringify(all)); } catch {}
  };

  // ---- รอบที่เหลือของสัปดาห์ แยกตามชั้น ----
  // เป็นของตัวละครนี้คนเดียว เกมนับใหม่วันจันทร์ เที่ยงคืนเวลาไทย ครบแล้วเกมยังให้เข้าและใช้ตั๋ว แต่เปิดหีบบอสไม่ได้
  // อ่านไม่ได้ให้เป็น null ห้ามเดาว่าเป็น 0
  const RUNS_MAX = 70;
  const weekNow = () => Math.floor((Date.now() + 7 * 3600e3 - 4 * 86400e3) / (7 * 86400e3));
  const runsLeft = (floor) => {
    // หน้าต่างดันเปิดอยู่ ใช้เลขที่เกมแสดง
    const row = document.querySelector(`#dungeon-floors .dungeon-floor[data-floor="${floor}"] .dungeon-floor-runs b`);
    const seen = shown(document.getElementById('dungeon-window')) && shown(row) ? /^\s*(\d+)\s*\/\s*\d+\s*$/.exec(row.textContent) : null;
    if (seen) return Number(seen[1]);
    const lab = self.labWeek;
    if (!lab || !Number.isFinite(lab.week)) return null;
    if (lab.week < weekNow()) return RUNS_MAX; // ข้อมูลของสัปดาห์ก่อน สัปดาห์นี้ยังไม่ได้ลง
    const used = (floor === 2 ? lab.runs2 : lab.runs) ?? lab.clears;
    return Number.isFinite(used) ? Math.max(0, RUNS_MAX - used) : null;
  };

  // ชั้นที่เลือกครบแล้วและรู้แน่ว่าอีกชั้นยังเหลือ: ลงอีกชั้นแทน ค่าที่ผู้ใช้เลือกไว้ไม่เปลี่ยน สัปดาห์หน้ากลับมาชั้นเดิมเอง
  const floorNow = (opt) => (runsLeft(opt.floor) === 0 && runsLeft(3 - opt.floor) > 0 ? 3 - opt.floor : opt.floor);
  // ครบทั้งสองชั้น: ออกไปหน้าเลือกตัวละครด้วยปุ่มของเกม สัปดาห์ละครั้งต่อตัว กลับเข้ามาเล่นอย่างอื่นจะได้ไม่ถูกพาออกอีก
  const FULL_STORE = 'labLoop.full.v1';
  const readFull = () => { try { return JSON.parse(localStorage.getItem(FULL_STORE)) || {}; } catch { return {}; } };
  const allFull = () => runsLeft(1) === 0 && runsLeft(2) === 0;
  const full = { id: '', at: 0, tries: 0, triedAt: 0 };
  const fullStep = () => {
    const now = Date.now();
    if (full.id !== self.id) Object.assign(full, { id: self.id, at: 0, tries: 0, triedAt: 0 });
    const text = `ครบ ${RUNS_MAX} รอบทั้งสองชั้นแล้ว`;
    if (!full.tries && readFull()[self.id] === weekNow()) return `${text} หยุดลงดัน (นับใหม่วันจันทร์ เที่ยงคืน)`;
    full.at ||= now;
    const wait = CFG.fullExitMs - (now - full.at);
    if (wait > 0) return `${text} จะออกไปหน้าเลือกตัวละครใน ${Math.ceil(wait / 1000)} วิ`;
    if (now - full.triedAt < CFG.fullRetryMs) return `${text} กำลังออกไปหน้าเลือกตัวละคร`;
    const button = $('#character-switch .cs-manage');
    if (!button || full.tries >= CFG.fullTries) return `⚠️ ${text} แต่ออกไปหน้าเลือกตัวละครไม่ได้ ออกเองได้เลย`;
    try { localStorage.setItem(FULL_STORE, JSON.stringify({ ...readFull(), [self.id]: weekNow() })); } catch {}
    full.tries += 1; full.triedAt = now;
    button.click();
    return `${text} กำลังออกไปหน้าเลือกตัวละคร`;
  };

  // ---- ขั้นตอนในเมือง ----
  let lastPlace = '';
  let leftLabAt = 0;
  let atNpc = false;
  const townStep = (opt, preparing) => {
    run = newRun();
    // เชื่อหน้าต่างเกิดของเกมด้วย ถ้าไม่มีแล้วแปลว่าฟื้นแล้ว
    if (self.deadUntil && shown(document.getElementById('death-window'))) {
      // ออกจากห้องตอนล้มแล้วยังไม่ฟื้น กดกลับเมืองให้ รอบใหม่จะได้เริ่มได้
      const home = document.getElementById('revive-button');
      if (opt.wipeLeave && leftLabAt && Date.now() - leftLabAt < 60000 && home && !home.hidden && !home.disabled && due('home', 3000)) home.click();
      return 'ตายอยู่ใน Neon Sprawl กดเกิดก่อน';
    }
    if (isAuto()) setAuto(false); // กันเดินหนี NPC
    if (allFull()) return fullStep();
    full.at = 0;
    // ของหมดและเติมไม่ได้: หัวหน้าไม่พาเข้า ลูกทีมไม่กดพร้อม เติมของแล้วทำต่อเอง
    if (prep.stop && !preparing) return `⚠️ หยุดลงดัน: ${prep.stop}`;
    const yes = document.getElementById('lr-yes');
    if (ready(yes) && preparing) return preparing;
    if (ready(yes)) { if (due('ready', 1000)) yes.click(); return 'กดพร้อมแล้ว'; }
    if (shown(document.getElementById('lab-ready-window'))) return 'รอทุกคนกดพร้อม';
    const me = position();
    if (!me) return 'รอพิกัดตัวละคร';
    // ถึงตัวแล้วขยับนิดหน่อยไม่ต้องเดินใหม่ หลุดระยะเข้าดันเมื่อไรค่อยเดินกลับ
    const away = dist(me, NPC);
    if (away > CFG.npcRange) atNpc = false;
    if (!atNpc && (away <= CFG.npcNear || (away <= CFG.npcRange && walk?.tries >= CFG.npcTries))) { atNpc = true; walk = null; }
    if (!atNpc) { walkTo(TOWN, NPC); return 'เดินกลับไปหาดร.เวกา'; }
    if (preparing) return preparing;
    if (opt.role !== 'leader') return 'รอหัวหน้าพาเข้า';
    const go = floorNow(opt);
    if (runsLeft(go) === 0) return `⚠️ ชั้น ${go} ครบ ${RUNS_MAX} รอบของสัปดาห์นี้แล้ว หยุดไม่พาเข้า (นับใหม่วันจันทร์ เที่ยงคืน)`;
    const enter = document.getElementById('dungeon-enter');
    if (!shown(document.getElementById('dungeon-window'))) {
      const wait = CFG.backToTownMs - (Date.now() - leftLabAt);
      if (wait > 0) return `กลับมาแล้ว เริ่มรอบใหม่ใน ${Math.ceil(wait / 1000)} วิ`;
      // เปิดด้วยปุ่มเมนูของเกม ห้ามกด Space ในเมือง เพราะถ้าเกมไม่นับว่าคุยกับเวกา จะกลายเป็นไปตีมอนใกล้ๆ
      const menu = document.querySelector('[data-toggle="dungeon-window"]');
      if (!menu) return '⚠️ ไม่เจอปุ่มดันเจี้ยนของเกม เปิดหน้าต่างดันเจี้ยนเองก่อน';
      if (due('talk', 3000)) menu.click();
      return 'เปิดหน้าต่างดันเจี้ยน';
    }
    // ชั้น 1 กับชั้น 2 เป็นคนละดัน เลือกให้ตรงกับแผงก่อน ยังไม่ตรงห้ามกดเข้า
    const pressed = (el) => el.getAttribute('aria-pressed') === 'true';
    const kind = document.querySelector('#dungeon-window .dungeon-kind[data-kind="clonelab"]');
    if (kind && !pressed(kind)) { if (due('kind', 1000)) kind.click(); return 'เลือกห้องทดลองโคลนนิ่ง'; }
    const floor = document.querySelector(`#dungeon-window .dungeon-floor[data-floor="${go}"]`);
    if (!floor) return `⚠️ ไม่เจอปุ่มเลือกชั้น ${go} ในหน้าต่างดัน จึงไม่กดเข้า`;
    if (!pressed(floor)) { if (due('floor', 1000)) floor.click(); return `เลือกชั้น ${go}`; }
    const named = enter.textContent.match(/ชั้น\s*(\d)/)?.[1];
    if (named && Number(named) !== go) return `รอปุ่มเข้าเปลี่ยนเป็นชั้น ${go}`;
    // เกมบอกว่ายังอยู่ไกลเวกา ปุ่มจะเป็น "เดินไปหา" ไม่ใช่ปุ่มเข้า กดแล้วเกมพาเดินไปและเปิดหน้าต่างให้เอง
    if (enter.textContent.includes('🧭')) { if (ready(enter) && due('enter', CFG.enterRetryMs)) enter.click(); return 'ให้เกมพาเดินไปหาดร.เวกา'; }
    // มีกี่คนก็เข้าได้ เกมปิดปุ่มไว้เองจนกว่าทุกคนในตี้จะมาครบ
    // เข้าไม่ได้เพราะอะไร ใช้ข้อความของเกมเอง เช่น บัตรหมด หรือเพื่อนยังมาไม่ครบ
    if (!ready(enter)) {
      const note = document.getElementById('dungeon-note');
      const why = shown(note) ? note.textContent.trim() : '';
      return why ? `ยังเข้าไม่ได้: ${why}` : 'รอเพื่อนในตี้มาครบ';
    }
    if (due('enter', CFG.enterRetryMs)) enter.click();
    return `กดพาปาร์ตี้เข้าชั้น ${go} แล้ว${go === opt.floor ? '' : ` (ชั้น ${opt.floor} ครบแล้ว)`}`;
  };

  // ---- ขั้นตอนในดัน ----
  const newRun = () => ({ fought: false, ended: false, leavingAt: 0, phaseAt: 0, chestSeenAt: 0, openClickedAt: 0, openedAt: 0, claimedAt: 0, claims: 0, rewardSeenAt: 0, allDeadAt: 0, deadSeen: {}, reviving: null, stuck: { ms: 0, at: Date.now(), killAt: 0, mobs: new Map(), dueled: false, out: false } });
  let run = newRun();

  // ทั้งสองชั้นมีหีบใบเดียวในห้องสุดท้าย ทุกคนเปิดหีบของตัวเอง
  const bossChest = () => (self.depths?.chests || []).find((c) => c.tier === 'boss');
  // เคลียร์แล้วเกมอาจเปิดหีบให้เอง หน้าต่างรับของขึ้นโดยเราไม่ได้กดเปิด ก็นับเป็นของจากหีบ
  const isChestReward = () => !!(run.openClickedAt || bossChest()?.opened || self.depths?.phase === 'cleared');
  // จำการกดรับของ ไม่ว่า extension หรือคนเป็นคนกด นับเฉพาะของจากหีบท้ายห้อง
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('#chest-reward-claim')) return;
    if (area() !== LAB) return;
    if (!isChestReward()) return;
    run.claimedAt = Date.now(); run.claims += 1;
  }, true);

  // จบดันจริงหรือยัง ค่า phase ใช้ไม่ได้ เพราะอาจเป็น cleared ตั้งแต่เคลียร์ห้องแรก
  // หลักฐานที่ใช้: ห้องบอสเคลียร์แล้ว หรือหีบท้ายห้องเพิ่งโผล่มาหลังจากที่ยังไม่มี (เกมสร้างหีบเมื่อล้มบอสครบ)
  const bossRoom = () => (self.depths?.rooms || []).find((room) => room.kind === 'boss');
  const labEnded = () => {
    const chest = bossChest();
    return !!bossRoom()?.clear || !!(chest && !chest.locked && !chest.short && run.fought);
  };

  // บอกในแผงว่าบอทออกเพราะอะไร เผื่อออกผิดจังหวะจะได้รู้สาเหตุ
  let lastLeave = '';
  // ยังอยู่ในห้องก็กดซ้ำเรื่อยๆ
  const leave = (why) => {
    const rooms = self.depths?.rooms || [];
    lastLeave = `บอทออกล่าสุด ${new Date().toTimeString().slice(0, 5)}: ${why} · เคลียร์ ${rooms.filter((room) => room.clear).length}/${rooms.length} ห้อง`;
    const ask = document.getElementById('dungeon-leave-ask');
    if (shown(ask)) { if (due('leaveYes', 1500)) ask.querySelector('.pw-btn.blue')?.click(); return; }
    const door = [...document.querySelectorAll('.dbar-leave')].find(ready);
    if (door && due('leave', 3000)) door.click();
  };

  const reviveStep = (depths) => {
    const now = Date.now();
    const buttons = [...document.querySelectorAll('.dbar-member button[data-revive]')].filter(shown);
    const ids = new Set(buttons.map((b) => b.dataset.revive));
    for (const id of Object.keys(run.deadSeen)) if (!ids.has(id)) delete run.deadSeen[id];
    for (const id of ids) run.deadSeen[id] ??= now;
    if (run.reviving && (!ids.has(run.reviving.id) || now - run.reviving.at > CFG.reviveTryMs)) run.reviving = null;

    const alive = (depths?.members || []).filter((m) => !m.dead && m.revives !== 0 && (m.here || m.id === self.id)).map((m) => m.id).sort();
    // คิวชุบนับเฉพาะคนที่ยังมีสิทธิ์ (คนละ 1 ครั้งต่อรอบ)
    const turn = Math.max(0, alive.indexOf(self.id));
    const wait = CFG.reviveDelayMs + turn * CFG.reviveTurnMs;
    const target = run.reviving
      ? buttons.find((b) => b.dataset.revive === run.reviving.id)
      : buttons.find((b) => !b.disabled && now - run.deadSeen[b.dataset.revive] >= wait
        && now - (last[`revive:${b.dataset.revive}`] ?? -Infinity) > CFG.reviveTryMs * 2);
    if (!target || target.disabled) { run.reviving = null; return ''; }
    const id = target.dataset.revive;
    if (!run.reviving) { run.reviving = { id, at: now }; last[`revive:${id}`] = now; walk = null; }
    if (due('reviveClick', 2000)) target.click(); // เกมจำไว้ พอเข้าใกล้พอแล้วจะชุบให้เอง
    // Auto เปิดอยู่จะแย่งเดินไปหามอน จึงแตะพื้นพาเดินไปเอง
    const me = position();
    const there = partyAt.get(id);
    if (me && Number.isFinite(there?.x) && Number.isFinite(there?.y) && dist(me, there) > 80) walkTo(LAB, { x: there.x + (me.x < there.x ? -60 : 60), y: there.y }, id);
    return 'กำลังชุบเพื่อน';
  };

  // ทุกคนที่อยู่ในห้องเลือดหมดแล้ว
  const partyWiped = () => {
    if (!self.deadUntil) return false;
    if (self.depths?.members) return !self.depths.members.some((m) => m.id !== self.id && m.here && !m.dead && m.hp !== 0);
    return ![...document.querySelectorAll('#party-panel .party-member:not(.self):not(.away)')].some((row) => !row.classList.contains('dead'));
  };

  // กดเกิดจุดเดิม เสีย Silver ของตัวเองทุกครั้ง เปิด toggle เกิดจุดเดิมไว้กดทุกครั้งที่ตาย ไม่ได้เปิดกดเมื่อตายหมดทั้งตี้
  let selfRevives = 0;
  let wipedAt = 0;
  const selfReviveStep = (opt) => {
    // ตายครบแล้วจำไว้จนกว่าจะลุก ไม่งั้นพอมีคนลุกก่อน ตัวที่เหลือจะไม่กดตาม
    wipedAt = self.deadUntil && (wipedAt || partyWiped()) ? wipedAt || Date.now() : 0;
    const wiped = opt.payRevive && wipedAt && Date.now() - wipedAt >= CFG.allDeadReviveMs;
    if (self.deadUntil && !opt.priest && !wiped) return opt.payRevive && wipedAt ? 'ตายหมดทั้งตี้ รอกดเกิดพร้อมกัน' : '';
    const box = document.getElementById('death-window');
    const button = document.getElementById('revive-here-button');
    // หน้าต่างอาจถูกพับอยู่ จึงดูแค่ว่าเกมเปิดหน้าต่างและปุ่มไว้หรือไม่
    if (!shown(box) || !button || button.hidden || button.disabled) { if (!shown(box)) selfRevives = 0; return ''; }
    if (due('selfRevive', CFG.selfReviveRetryMs)) { selfRevives += 1; button.click(); }
    return selfRevives > 3 ? '⚠️ กดเกิดจุดเดิมแล้วไม่ฟื้น Silver อาจไม่พอ' : (opt.priest ? 'ตาย กดเกิดจุดเดิม' : 'ตายหมดทั้งตี้ กดเกิดด้วยเงินตัวเอง');
  };

  // toggle เช็ค Auto: ที่เดียวที่ extension กดปุ่ม Auto ในดัน ช่วงตีดับอยู่ก็เปิดคืน กดห่างกันอย่างน้อย 3 วินาที
  // บอสตายแล้วปิด Auto และไม่เปิดอีกจนกว่าจะเข้าแล็บรอบใหม่: เดินไปหีบ เปิดหีบ รับของ กดออก และอยู่ข้างนอก
  // เกมปิดเองเมื่อเปิดหน้าต่างหีบ กดเกิดจุดเดิม หรือแตะโดนของที่ไม่ใช่พื้น
  // ยกเว้นช่วงเปิดหีบที่เกมบังคับให้ยืนนิ่ง ถ้าเปิดตอนนั้นบอทอาจเดินแล้วหีบไม่เปิด
  const checkAuto = () => {
    // รีเฟรชหน้าตอนหีบโผล่แล้วจะไม่เคยเห็นช่วงตี จึงดูด้วยว่ากำลังเดินไปหีบหรือหีบเปิดแล้ว
    const chest = bossChest();
    const atChest = chest && !chest.locked && !chest.short && (chest.opened || run.openClickedAt || walk?.key.startsWith(`${LAB}:`));
    // ตอนกำลังย้ายแมพออก ข้อมูลดันหายไปก่อนที่ชื่อแมพบนจอจะเปลี่ยน ถ้าไม่จำว่าจบแล้วจะนึกว่ายังตีอยู่แล้วเปิด Auto ติดออกไป
    // จำเฉพาะรอบที่เห็นช่วงตีแล้ว และยกเลิกเมื่อเกมบอกว่าห้องบอสยังไม่เคลียร์ (ข้อมูลที่ค้างมาจากรอบก่อน)
    if (run.fought && (labEnded() || atChest)) run.ended = true;
    else if (bossRoom() && !bossRoom().clear && !chest) run.ended = false;
    const gone = self.area && self.area !== LAB;
    if (gone || run.ended || labEnded() || atChest || Date.now() - run.leavingAt < CFG.leavingMs) {
      if (isAuto()) setAuto(false);
      return;
    }
    if (followOn()) return; // ตามหัวตี้อยู่ ให้ส่วนนั้นเปิดปิด Auto เอง
    if (isAuto() || self.deadUntil || self.depths?.opening || Date.now() - (last.open ?? -Infinity) < CFG.openHoldMs) return;
    if (shown(document.getElementById('depths-chest'))) return;
    if (due('auto', CFG.autoCheckMs)) setAuto(true);
  };

  // กดยืนยันออก ไม่ว่า extension หรือคนเป็นคนกด ปิด Auto ก่อนออก จะได้ไม่ติดไปตีมอนข้างนอก
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('#dungeon-leave-ask .pw-btn.blue')) return;
    if (area() !== LAB || !settings().checkAuto) return;
    run.leavingAt = Date.now();
    if (isAuto()) setAuto(false);
  }, true);

  // ออกจากแล็บแล้วปิด Auto ไว้ตลอดจนกว่าจะเข้าแล็บรอบใหม่ อยากใช้ Auto ที่แมพอื่นให้ปิด toggle เช็ค Auto ก่อน
  let autoFromLab = false;
  const stopAutoOutside = (here, opt) => {
    if (here === LAB) { autoFromLab = true; return; }
    if (autoFromLab && here && opt.checkAuto && busy() && isAuto()) setAuto(false);
  };

  // ---- ตามหัวตี้แบบทิ้งระยะ ----
  // ไกลกว่าที่ตั้ง: เปิด Auto ให้เดินตามทาง ถึงระยะแล้ว: ปิด Auto ยืนรอ หัวตี้เข้ามาใกล้กว่านั้น: ถอยออกทางด้านที่เรายืนอยู่
  // ช่วงนี้ส่วนนี้คุม Auto คนเดียว ใช้จนบอสตายหรือหีบขึ้น แล้วปล่อยให้เดินไปเปิดหีบตามปกติ
  const newFollow = () => ({ active: false, goal: null, clickAt: 0, tries: 0, gaveUp: null, best: Infinity, lost: false, movedAt: 0, x: NaN, y: NaN, crumbs: [], text: '' });
  let follow = newFollow();
  const followOn = (opt = settings()) => opt.follow && opt.role === 'member' && area() === LAB && self.area === LAB
    && !run.ended && !labEnded() && !run.openClickedAt && !self.depths?.opening && Date.now() - run.leavingAt >= CFG.leavingMs;
  // จุดที่จะถอยไป: ทางที่เราเพิ่งเดินผ่านมา (เดินได้แน่นอน) ด้านเดียวกับที่ยืนอยู่ ไม่มีก็ถอยตรงออกจากหัวตี้
  const backOff = (me, lead, keep) => {
    const away = dist(me, lead) || 1;
    const side = away > 8 ? { x: (me.x - lead.x) / away, y: (me.y - lead.y) / away } : { x: -1, y: 0 };
    const goal = keep + 48;
    if (!follow.tries) {
      for (let i = follow.crumbs.length - 1; i >= 0; i -= 1) {
        const at = follow.crumbs[i];
        const far = dist(at, lead);
        if (far >= goal && far <= goal + 160 && (at.x - lead.x) * side.x + (at.y - lead.y) * side.y > 0) return at;
      }
    }
    const turn = TURNS[follow.tries % TURNS.length] * Math.PI / 180;
    return { x: lead.x + (side.x * Math.cos(turn) - side.y * Math.sin(turn)) * goal, y: lead.y + (side.x * Math.sin(turn) + side.y * Math.cos(turn)) * goal };
  };
  const followStep = () => {
    if (!self.id) return;
    const now = Date.now();
    const opt = settings();
    if (!followOn(opt)) {
      // เพิ่งจบดัน ปิด Auto ก่อนเดินไปหีบ แม้ไม่ได้เปิด toggle เช็ค Auto
      if (follow.active && area() === LAB && (run.ended || labEnded())) setAuto(false);
      if (follow.active || follow.text) { if (walk?.key === 'tap:follow') walk = null; follow = newFollow(); }
      return;
    }
    follow.active = true;
    const me = position();
    if (!me || self.deadUntil) { follow.goal = null; follow.text = ''; return; }
    if (me.x !== follow.x || me.y !== follow.y) { follow.x = me.x; follow.y = me.y; follow.movedAt = now; }
    const crumb = follow.crumbs.at(-1);
    if (!crumb || dist(crumb, me) >= 48) { follow.crumbs.push(me); if (follow.crumbs.length > 300) follow.crumbs.shift(); }
    if (run.reviving) { follow.goal = null; follow.text = 'ชุบเพื่อนก่อน'; return; }
    const wait = (text) => { setAuto(false); follow.goal = null; follow.lost = false; follow.best = Infinity; if (walk?.key === 'tap:follow') walk = null; follow.text = text; };
    if (!partyLead) { wait('⚠️ ยังไม่รู้ว่าใครเป็นหัวตี้ ยืนรอ'); return; }
    if (partyLead === self.id) { wait('⚠️ ตัวนี้เป็นหัวตี้เอง ตามใครไม่ได้'); return; }
    const member = (self.depths?.members || []).find((m) => m.id === partyLead);
    if (member && !member.here) { wait('หัวตี้ไม่อยู่ในห้อง ยืนรอ'); return; }
    if (member && (member.dead || member.hp === 0)) { wait('หัวตี้ตายอยู่ ยืนรอ'); return; }
    const lead = memberAt(partyLead);
    if (!lead) { wait('ยังไม่เห็นพิกัดหัวตี้ ยืนรอ'); return; }
    const keep = opt.followDist * 32;
    const away = dist(me, lead);
    const say = (text) => { follow.text = `${text} · ห่าง ${Math.round(away / 32)} (ตั้งไว้ ${opt.followDist})`; };
    if (away > keep + (isAuto() ? 24 : CFG.followGap * 32)) {
      follow.goal = null; follow.tries = 0; follow.gaveUp = null;
      if (!isAuto()) {
        if (due('followAuto', CFG.followAutoMs)) { setAuto(true); follow.movedAt = now; follow.best = away; }
        say('เปิด Auto เดินตาม');
        return;
      }
      follow.best = Math.min(follow.best, away);
      // Auto หยุดตีอยู่กับที่หรือพาไปคนละทาง พาเดินไปหาหัวตี้เองจนถึงระยะ
      if (now - follow.movedAt > CFG.followStuckMs || away > follow.best + CFG.followLostGap * 32) follow.lost = true;
      if (follow.lost) {
        const stop = keep / away;
        tapWalk({ x: lead.x + (me.x - lead.x) * stop, y: lead.y + (me.y - lead.y) * stop }, 'follow');
      }
      say('เดินตาม');
      return;
    }
    if (isAuto()) wait('');
    if (away >= keep - 32) { follow.goal = null; follow.tries = 0; follow.gaveUp = null; say('ถึงระยะแล้ว ยืนรอ'); return; }
    // หัวตี้ใกล้เกินไป ถอยออก ถอยไม่ได้แล้วก็ยืนรอจนหัวตี้ขยับ
    if (follow.gaveUp) {
      if (dist(follow.gaveUp, lead) < 64) { say('ใกล้เกินไปแต่ถอยไม่ได้ ยืนรอ'); return; }
      follow.gaveUp = null; follow.tries = 0; follow.goal = null;
    }
    say('หัวตี้ใกล้เกินไป ถอยออก');
    const still = now - Math.max(follow.movedAt, follow.clickAt) >= CFG.followStepMs;
    if (follow.goal && still) { follow.tries += 1; follow.goal = null; if (follow.tries >= TURNS.length) { follow.gaveUp = { x: lead.x, y: lead.y }; return; } }
    if (follow.goal && dist(follow.goal, lead) >= keep && dist(follow.goal, me) > 40) return;
    if (now - follow.clickAt < 600) return;
    if ($('#mm-btn-mount')?.classList.contains('active')) press('sit', 'KeyR'); // นั่งอยู่ เกมไม่ยอมให้เดิน
    const goal = backOff(me, lead, keep);
    if (clickMinimap(LAB, goal)) { follow.goal = goal; follow.clickAt = now; }
  };

  // ---- ลำดับตีมอน ----
  // Auto เลือกเป้าให้ก่อนหนึ่งตัว ถ้าในจอมีตัวที่ลำดับสูงกว่า ให้กดปุ่มเปลี่ยนเป้าของเกม (Ctrl) วนไปจนเจอ
  // เกมจะล็อกเป้าที่เลือกไว้จนล้มโดย Auto ไม่ดับ ตัวที่ตกลงใจแล้วจะตีจนล้มก่อน ค่อยเลือกตัวต่อไป
  const hunt = { settled: null, presses: 0, pressAt: 0, before: null, pausedUntil: 0, skip: new Map(), autoLost: 0, blindAt: 0, saw: false, grind: new Map(), tired: new Map(), text: '' };
  const targetNow = () => {
    const frame = document.getElementById('target-frame');
    if (!shown(frame)) return null; // ระหว่างห้องยังไม่มีเป้า
    const art = frame.querySelector('.tf-portrait')?.getAttribute('style') || '';
    const name = (frame.querySelector('.tf-name')?.textContent || '').trim();
    const job = /clone-([a-z]+)/.exec(art)?.[1] || JOBS.find(([, label]) => name === `${label} Clone`)?.[0] || '';
    const [hp, max] = (frame.querySelector('.tf-hp')?.textContent || '').split('/').map((part) => parseInt(part.replace(/[^0-9]/g, ''), 10));
    const tag = frame.querySelector('.tf-tag');
    const leader = shown(tag) && tag.classList.contains('boss'); // เกมตัดคำว่า Leader ออกจากชื่อแล้วมาแสดงเป็น tag
    return { job, name, leader, hp: hp || 0, max: max || 0 };
  };
  // เลือดลดลงไม่มากคือตัวเดิมที่กำลังโดนตี ยังไม่นับว่าเปลี่ยนเป้า
  const sameTarget = (a, b) => !!a && !!b && a.job === b.job && !!a.leader === !!b.leader && a.name === b.name && a.max === b.max && a.hp <= b.hp && a.hp > b.hp - b.max * 0.1;
  const mobsOnScreen = () => {
    const me = position();
    const rect = gameCanvas()?.getBoundingClientRect();
    if (!me || !rect) return [];
    const scale = cameraScale();
    const seen = [];
    for (const [id, mob] of mobsAt) {
      if (!mob.alive || !mobJobs.has(id)) continue;
      if (Math.abs(mob.x - me.x) <= rect.width / scale / 2 && Math.abs(mob.y - me.y) <= rect.height / scale / 2) seen.push({ id, job: mobJobs.get(id), leader: mobLeads.has(id), ...mob });
    }
    return seen;
  };
  // เป้าตอนนี้คือมอนเลขไหน เชื่อเลขที่เกมส่งเมื่ออาชีพและเลือดตรงกับแถบเป้าหมาย ไม่ตรงก็หาตัวที่เลือดใกล้ที่สุด
  const targetId = (target, seen) => {
    const alike = seen.filter((mob) => mob.job === target.job && mob.leader === !!target.leader);
    const known = alike.find((mob) => mob.id === self.target) || alike.find((mob) => mob.id === sent.mob);
    if (known && Math.abs(known.hp - target.hp) <= target.max * 0.1) return known.id;
    // แยกไม่ออกว่าตัวไหน (อาชีพเดียวกัน เลือดใกล้กัน) ถือว่าเป็นตัวที่ยังไม่ได้พัก จะได้ไม่กดวนไม่หยุด
    const off = (mob) => Math.abs(mob.hp - target.hp);
    alike.sort((a, b) => off(a) - off(b));
    return (alike.find((mob) => !hunt.tired.has(mob.id) && off(mob) <= off(alike[0]) + target.max * 0.02) || alike[0])?.id;
  };
  // จับเวลาที่ตีแต่ละตัว ครบแล้วยังไม่ล้ม (มีตัวฮีล หรือดาเมจไม่พอ) พักตัวนั้นไว้ คืน true เมื่อควรเปลี่ยนไปตัวอื่น
  const grindStep = (target, seen, now, opt) => {
    for (const [id, until] of hunt.tired) if (until <= now) hunt.tired.delete(id);
    const id = target ? targetId(target, seen) : undefined;
    if (id === undefined) return false;
    const time = hunt.grind.get(id);
    if (!time || now - time.last > CFG.grindGapMs) hunt.grind.set(id, { ms: 0, last: now });
    else { time.ms += now - time.last; time.last = now; }
    if (hunt.grind.get(id).ms >= CFG.grindMs) {
      if (startDuel(opt, id)) return false; // เปลี่ยนอาชีพไปสู้ตัวนี้แทนก่อน
      hunt.grind.delete(id);
      if (opt.longSwap) hunt.tired.set(id, now + CFG.grindRestMs);
    }
    return hunt.tired.has(id) && seen.some((mob) => !hunt.tired.has(mob.id));
  };
  const LATE = 1000;
  const huntStep = () => {
    const now = Date.now();
    if (!self.id) return;
    const opt = settings();
    let list = opt.hunt;
    // ใช้ Templar ยืนตีอยู่ (หรือสลับอาชีพมาเก็บที่เหลือ) หรือเพิ่งมีตัวที่ตีไม่ลง และมีตัวฮีล ตีตัวฮีลก่อนเสมอ ไม่แตะรายการที่ตั้งไว้
    const healFirst = (tank.phase === 'stand' || (opt.tank && !!opt.swapJob && self.classId === opt.swapJob) || !!tank.duel || (opt.longSwap && hunt.tired.size > 0)) && mobsOnScreen().some((mob) => HEALERS.includes(mob.job));
    if (healFirst) list = [...new Set([...list.filter((job) => HEALERS.includes(job)), ...HEALERS, ...list])];
    // เปลี่ยนอาชีพมาสู้ตัวที่ค้าง ตีอาชีพของตัวนั้นต่อจากตัวฮีล
    const foe = tank.duel && mobsAt.get(tank.duel.id)?.alive ? mobJobs.get(tank.duel.id) : '';
    if (foe) list = [...new Set([...list.filter((job) => HEALERS.includes(job)), foe, ...list])];
    // ไม่ได้เลือกลำดับไว้ ทำแค่เปลี่ยนเป้าที่ตีไม่ลง
    const plain = !list.length && !opt.lateLead;
    const longSwap = (opt.longSwap && (!!opt.role || opt.tank)) || (opt.tank && !!opt.stuckJob);
    const idle = (text) => { hunt.settled = null; hunt.presses = 0; hunt.text = plain && !text.startsWith('⚠️') ? '' : text; };
    if (plain && !longSwap) { hunt.text = ''; return; }
    if (area() !== LAB || (self.area && self.area !== LAB)) { hunt.autoLost = 0; hunt.skip.clear(); hunt.grind.clear(); hunt.tired.clear(); hunt.pausedUntil = 0; idle('ใช้ตอนตีในห้องแล็บ'); return; }
    if (followOn()) { idle('ตัวนี้เดินตามหัวตี้ ไม่เลือกมอน'); return; }
    if (hunt.autoLost >= 2) { idle('⚠️ กดเปลี่ยนเป้าแล้ว Auto ดับ รอบนี้จึงไม่เลือกเป้าให้ (ตั้งบอทเป็นบัฟอย่างเดียวอยู่หรือไม่)'); return; }
    if (run.ended || labEnded() || now - run.leavingAt < CFG.leavingMs || self.deadUntil) { idle(''); return; }
    if (!isAuto()) {
      // ส่วนนี้ไม่ยุ่งกับปุ่ม Auto เลย บอทโหมดบัฟอย่างเดียวเกมจะปิด Auto เองเมื่อเลือกเป้า จึงเลิกกดในรอบนี้
      if (hunt.pressAt && now - hunt.pressAt < 600) { hunt.pressAt = 0; hunt.autoLost += 1; }
      idle('รอ Auto เปิด');
      return;
    }
    if (run.reviving) { idle('ชุบเพื่อนก่อน'); return; } // ชุบมาก่อนทุกอย่าง
    if (tank.phase && tank.phase !== 'stand') { idle('Templar กำลังเดินซ้ายขวา ไม่เลือกมอน'); return; }
    if (now - hunt.pressAt < CFG.huntPressMs) return;
    const target = targetNow();
    const seen = mobsOnScreen();
    const tired = longSwap && grindStep(target, seen, now, opt);
    if (plain && !tired) { idle(''); return; }
    if (tired && now - hunt.pressAt < CFG.grindPressMs) return;
    // แถบเป้าหมายอาจเปลี่ยนช้ากว่าที่กด อ่านตอนนั้นจะได้ชื่อตัวเก่า รอให้เปลี่ยนก่อนค่อยตัดสินใจ
    if (hunt.presses && now - hunt.pressAt < CFG.huntSlowMs && sameTarget(target, hunt.before)) return;
    const rank = (job) => { const at = list.indexOf(job); return at < 0 ? list.length : at; };
    // ตี Leader ทีหลัง: Leader ทุกตัวอยู่หลังตัวธรรมดาทุกตัว แล้วจึงเรียงตามรายการ
    const order = (mob) => rank(mob.job) + (opt.lateLead && mob.leader ? LATE : 0);
    const old = hunt.settled;
    if (old && (!target || target.job !== old.job || !!target.leader !== !!old.leader || target.max !== old.max || target.hp > old.hp + old.max * 0.2)) {
      // เปลี่ยนเป้าทั้งที่ตัวที่เราเลือกยังไม่ล้ม แปลว่าบอทเดินไปไม่ถึง ข้ามตัวนั้นไปก่อน
      if (old.chosen && now - old.at > CFG.huntHoldMs && mobsAt.get(old.id)?.alive) hunt.skip.set(old.id, now + CFG.huntSkipMs);
      hunt.settled = null; hunt.presses = 0;
    }
    if (!target) {
      hunt.presses = 0;
      // มีมอนในจอแต่ไม่เห็นแถบเป้าหมายนาน ผู้ใช้อาจปิดแถบนี้ไว้ในตั้งค่าเกม
      hunt.blindAt = seen.length && !hunt.saw ? hunt.blindAt || now : 0;
      hunt.text = hunt.blindAt && now - hunt.blindAt > 10000 ? '⚠️ ไม่เห็นแถบเป้าหมาย เปิด "แสดงเลือดเป้าหมายที่กำลังตี (Focus)" ในตั้งค่าเกม' : 'รอเจอมอน';
      return;
    }
    hunt.saw = true;
    const label = `${target.leader ? 'Leader ' : ''}${target.job ? jobName(target.job) : target.name}${rank(target.job) < list.length ? ` (ลำดับ ${rank(target.job) + 1})` : list.length ? ' (นอกรายการ)' : ''}`;
    const best = Math.min(Infinity, ...seen.filter((mob) => (hunt.skip.get(mob.id) ?? 0) <= now && !hunt.tired.has(mob.id)).map(order)); // ไม่มีตัวไหนให้เลือกเลย ก็ตีตัวนี้ต่อ
    // ตัวที่เลือกแล้วตีจนล้มเสมอ ยกเว้นตี Leader อยู่แล้วมีตัวธรรมดาเข้ามาในจอ
    if (hunt.settled && opt.lateLead && target.leader && best < LATE && now >= hunt.pausedUntil) { hunt.settled = null; hunt.presses = 0; }
    if (tired && now >= hunt.pausedUntil && hunt.settled) { hunt.settled = null; hunt.presses = 0; }
    // กำลังตีตัวอื่นอยู่แล้วตัวฮีลเข้ามาในจอ ไปตีตัวฮีลก่อน ไม่อย่างนั้นฮีลกลับจนไม่ตาย
    if (healFirst && hunt.settled && !HEALERS.includes(target.job) && HEALERS.includes(list[best % LATE]) && best < order(target) && now >= hunt.pausedUntil) { hunt.settled = null; hunt.presses = 0; }
    if (hunt.settled) { hunt.settled.hp = target.hp; hunt.text = `กำลังตี ${label}`; return; }
    const settle = () => {
      const same = seen.filter((mob) => mob.job === target.job && mob.leader === !!target.leader).sort((a, b) => Math.abs(a.hp - target.hp) - Math.abs(b.hp - target.hp))[0];
      hunt.settled = { ...target, at: now, id: same?.id, chosen: hunt.presses > 0 };
      hunt.presses = 0;
      hunt.text = `กำลังตี ${label}`;
    };
    if ((!tired && best >= order(target)) || now < hunt.pausedUntil) { settle(); return; }
    // เกมวนทีละตัวจากใกล้ไปไกล ให้วนได้ไม่เกินสองรอบของที่เห็น
    if (hunt.presses >= Math.min(40, seen.length * 2 + 2)) { hunt.pausedUntil = now + CFG.huntPauseMs; settle(); return; }
    hunt.presses += 1; hunt.pressAt = now; hunt.before = target;
    const want = list[best % LATE];
    hunt.text = tired ? `ตี ${label} นานเกิน ${CFG.grindMs / 60000} นาที เปลี่ยนตัว` : want ? `หา ${jobName(want)} (ลำดับ ${(best % LATE) + 1})` : 'หาตัวที่ไม่ใช่ Leader';
    press('cycleTarget', 'ControlLeft', 30);
  };

  // ---- Templar ----
  // เดินมาถึงมอนแล้ว (เป้าเลือดลดและอยู่ใกล้) เดินซ้ายขวาข้างละ 1.5 วินาทีพร้อม dash จนมอนในจอหมด
  // กดปุ่มเดินของเกม Auto ไม่ดับ แต่เกมไม่ให้ Auto ตีหรือใช้สกิลระหว่างกดเดิน จะตีได้ช่วงที่หยุด
  // เหลือ 6 ตัวหรือน้อยกว่า (10 ตัวถ้ามีตัวฮีล) เลิกเดินและ dash ให้ Auto ตี
  // เปิด toggle หยุดยืนไว้: มอนไม่ลดเลย 21 วินาที หยุดราว 8 วินาทีให้ใช้ Grand Light 2 รอบ แล้วเดินต่อ
  // เลือกอาชีพไว้: เหลือเท่าที่ตั้ง (1-6 ตัว) หรือน้อยกว่าสลับไปอาชีพนั้น มอนหมดแล้วกลับเป็น Templar และเดินขึ้นเล็กน้อย
  const TANK = 'templar';
  const tank = { phase: '', side: 'left', home: null, until: 0, startedAt: 0, legAt: 0, dashed: false, held: '', at: null, movedAt: 0, fewAt: 0, low: 0, lowAt: 0, stallAt: 0, stallCasts: 0, standAt: 0, manyAt: 0, clearAt: 0, targetAt: 0, swapAt: 0, stay: false, up: false, upUntil: 0, stuckFrom: 0, hold: false, duel: null, duelRest: 0, text: '' };
  const WALK_KEYS = { left: 'KeyA', right: 'KeyD', up: 'KeyW', down: 'KeyS' };
  const SIDE_NAMES = { left: 'ซ้าย', right: 'ขวา', up: 'ขึ้น', down: 'ลง' };
  // เกมปล่อยปุ่มเองเมื่อหน้าต่างเสียโฟกัสหรือคลิกช่องพิมพ์ กดซ้ำทุกครั้งได้ ปุ่มที่ค้างอยู่แล้วเกมไม่นับซ้ำ
  const holdKey = (side) => {
    const code = keyCode(side, WALK_KEYS[side]);
    if (tank.held && tank.held !== code) releaseKey();
    tank.held = code;
    fireKey('keydown', code);
  };
  const releaseKey = () => { if (tank.held) fireKey('keyup', tank.held); tank.held = ''; };
  const stopTank = (text) => { releaseKey(); tank.phase = ''; tank.fewAt = tank.standAt = tank.manyAt = 0; tank.upUntil = 0; tank.text = text; };
  // ส่งคำสั่งเปลี่ยนอาชีพแบบเดียวกับที่ปุ่มในหน้าต่างเกมส่ง คำสั่งนี้ซื้ออาชีพไม่ได้ (การปลดล็อกเป็นอีกคำสั่ง) และส่งเฉพาะอาชีพที่ปลดล็อกแล้ว
  // เปลี่ยนสำเร็จหรือไม่ดูจากอาชีพในข้อมูลตัวละคร ยังไม่เปลี่ยนก็ส่งใหม่
  const changeJob = (job) => {
    if (self.deadUntil || self.classId === job || Date.now() - jobAt < CFG.swapCooldownMs) return;
    if (job !== TANK && !swapJobs().some(([id]) => id === job)) return;
    if (!socket || socket.readyState !== NativeWebSocket.OPEN || !due('swap', CFG.swapRetryMs)) return;
    socket.send(JSON.stringify({ type: 'changeClass', classId: job }));
  };
  // ตีตัวเดิมค้างนาน เปลี่ยนไปอาชีพที่เลือกไว้สู้ตัวนั้นแทน id: ตัวที่ค้าง (ไม่รู้ว่าตัวไหนก็ได้) คืน true เมื่อเริ่มได้
  const startDuel = (opt, id) => {
    if (!opt.tank || !opt.stuckJob || tank.duel || Date.now() < tank.duelRest || self.deadUntil || followOn(opt)) return false;
    if (self.classId !== TANK && !(opt.swapJob && self.classId === opt.swapJob)) return false;
    if (self.classId === opt.stuckJob || !swapJobs().some(([job]) => job === opt.stuckJob)) return false;
    tank.duel = { id, at: Date.now(), waitAt: 0, done: false };
    hunt.grind.clear(); hunt.tired.clear();
    run.stuck.ms = 0; run.stuck.dueled = true; // ให้อาชีพใหม่มีเวลาสู้ก่อนออกไปเริ่มใหม่
    return true;
  };
  // อาชีพที่ตัวนี้เปลี่ยนไปได้
  const swapJobs = () => {
    const open = self.classUnlocks || [];
    const extra = open.filter((job) => !JOBS.some(([id]) => id === job)).map((job) => [job, $(`#job-menu .job-opt[data-id="${job}"]`)?.getAttribute('aria-label') || job]);
    return [...JOBS.filter(([id], i) => i < BASE_JOBS || open.includes(id)), ...extra].filter(([id]) => id !== TANK);
  };
  const hpRate = () => {
    const [hp, max] = (document.getElementById('hp-text')?.textContent || '').split(/[/+]/).map((part) => parseInt(part.replace(/[^0-9]/g, ''), 10));
    return max > 0 ? hp / max : 1;
  };
  // ใช้ Grand Light ทันทีที่คูลดาวน์หมด ส่งคำสั่งแบบเดียวกับปุ่มสกิลของเกม เป็นสกิลรอบตัว ไม่มีเวลาร่าย ไม่ต้องมีเป้า จึงใช้ระหว่างเดินได้
  let castAt = 0; // เวลาที่ส่งคำสั่งสกิลล่าสุด
  const cast = (skill) => {
    if (socket?.readyState !== NativeWebSocket.OPEN || Date.now() - castAt < CFG.skillGapMs || !due(skill, CFG.grandRetryMs)) return;
    castAt = Date.now();
    socket.send(JSON.stringify({ type: 'skill', skill }));
  };
  const useGrand = (seen) => {
    if (self.skillLevels && !(self.skillLevels[GRAND] > 0)) return 'ยังไม่ได้เรียน Grand Light';
    const wait = grandWait();
    if (wait > 0) return `Grand Light อีก ${Math.ceil(wait / 1000)} วิ`;
    if (hpRate() < CFG.grandMinHp) return 'เลือดน้อย ไม่ใช้ Grand Light';
    const me = position();
    if (!seen.some((mob) => dist(mob, me) <= CFG.grandReach)) return 'Grand Light พร้อม รอมอนในวง';
    cast(GRAND);
    return 'ใช้ Grand Light';
  };
  // Grand Light กำลังจะพร้อม ให้สกิลอื่นรอก่อน
  const grandFirst = () => { const wait = grand.readyAt - Date.now() - grand.clock; return wait < CFG.strikeHoldMs && wait > -CFG.strikeYieldMs; };
  // Light-Reflect Barrier เป็นบัฟตัวเอง สะท้อนดาเมจ 6 วินาที ใช้ทุกครั้งที่คูลดาวน์หมดเมื่อมีมอนใกล้ตัว
  const useBarrier = (seen) => {
    if (self.skillLevels && !(self.skillLevels[BARRIER] > 0)) return '';
    if (barrierAt > Date.now() + grand.clock || hpRate() < CFG.barrierMinHp || self.sp < CFG.barrierMinSp || grandFirst()) return '';
    const me = position();
    if (!seen.some((mob) => dist(mob, me) <= CFG.tankNear)) return '';
    cast(BARRIER);
    return ' · ใช้ Light-Reflect';
  };
  // Shield Sacrificial Strike เป็นสกิลรอบตัวเหมือนกัน ใช้ทุกครั้งที่คูลดาวน์หมด แต่ไม่แย่งจังหวะ เลือด และ SP ของ Grand Light
  const useStrike = (seen) => {
    if (self.skillLevels && !(self.skillLevels[STRIKE] > 0)) return '';
    if (hpRate() < CFG.strikeMinHp) return ' · เลือดน้อย ไม่ใช้ Strike';
    if (strikeAt > Date.now() + grand.clock || self.sp < CFG.strikeMinSp || grandFirst()) return '';
    const me = position();
    if (!seen.some((mob) => dist(mob, me) <= CFG.strikeReach)) return '';
    cast(STRIKE);
    return ' · ใช้ Strike';
  };
  // เดินสี่เหลี่ยม: ซ้าย ขึ้น ขวา ลง ขาไปเดินตามเวลา ขากลับเดินจนถึงแนวจุดเริ่ม
  // dash ออกไม่เท่ากันทุกด้าน ถ้าจับเวลาอย่างเดียววงจะค่อยๆ เลื่อนออกจากที่เดิม
  // ห้องในแล็บเป็นตาราง 4x4 ช่องละ 1536 พิกเซล มีประตูได้ทั้งสี่ด้าน
  const ROOM = 1536;
  const roomMid = (value) => Math.floor(value / ROOM) * ROOM + ROOM / 2;
  const squareHome = (me) => {
    const fit = (value) => Math.min(roomMid(value) + CFG.tankSquareRoom, Math.max(roomMid(value) - CFG.tankSquareRoom + CFG.tankSquareSpan, value));
    return { x: fit(me.x), y: fit(me.y), midX: roomMid(me.x), midY: roomMid(me.y) };
  };
  // เหลือทางในด้านนี้อีกกี่พิกเซล
  const squareRoom = (side, me) => ({
    left: me.x - (tank.home.midX - CFG.tankSquareRoom), up: me.y - (tank.home.midY - CFG.tankSquareRoom),
    right: tank.home.x - me.x, down: tank.home.y - me.y,
  })[side];
  const nextSide = (side, square) => (square ? { left: 'up', up: 'right', right: 'down' }[side] || 'left' : side === 'left' ? 'right' : 'left');
  const tankStep = () => {
    if (!self.id) return;
    const now = Date.now();
    const opt = settings();
    if (!opt.tank) { if (tank.phase || tank.held || tank.text) stopTank(''); return; }
    const inLab = area() === LAB && self.area === LAB;
    if (!inLab || run.ended || labEnded() || now - run.leavingAt < CFG.leavingMs) {
      // มอนตัวสุดท้ายตายแล้วเกมนับว่าจบดันทันที กลับเป็น Templar ก่อนไปหีบ แต่ห้ามแตะอะไรตอนกำลังเปิดหีบ
      const back = inLab && !!self.classId && (self.classId === opt.swapJob || self.classId === opt.stuckJob) && !self.deadUntil && !run.openClickedAt && !self.depths?.opening;
      stopTank(back ? 'จบดันแล้ว กลับเป็น Templar' : 'ใช้ตอนตีในห้องแล็บ');
      tank.stay = tank.up = tank.hold = false; tank.clearAt = tank.swapAt = tank.stuckFrom = 0;
      tank.duel = null; tank.duelRest = 0;
      if (back) changeJob(TANK);
      return;
    }
    if (self.deadUntil) { stopTank('ตายอยู่ รอเกิด'); return; }
    if (followOn(opt)) { stopTank('ตัวนี้เดินตามหัวตี้ จึงไม่เดินซ้ายขวา'); return; }
    if (run.reviving) { stopTank('ชุบเพื่อนก่อน'); return; }
    // นับจากข้อมูลมอนที่เกมส่งมา (เลขประจำตัว ตำแหน่ง ตายหรือยัง) ได้ครบทุกตัวในจอโดยไม่ต้องไล่เปลี่ยนเป้า
    const seen = mobsOnScreen();
    if (seen.length) tank.clearAt = 0; else tank.clearAt ||= now;
    const clear = !!tank.clearAt && now - tank.clearAt >= CFG.tankClearMs;

    // สู้ตัวที่ค้างด้วยอาชีพที่เลือก ตัวนั้นตายและไม่เหลือตัวฮีลในจอ (หรือมอนหมด) จึงกลับเป็น Templar
    if (!tank.duel && opt.stuckJob && self.classId === opt.stuckJob && opt.stuckJob !== opt.swapJob) tank.duel = { id: undefined, at: now, waitAt: 0, done: false }; // รีเฟรชหน้ากลางคัน
    if (tank.duel) {
      const duel = tank.duel;
      const won = duel.id === undefined ? killAt > duel.at : !mobsAt.get(duel.id)?.alive;
      if (!opt.stuckJob || clear || (won && !seen.some((mob) => HEALERS.includes(mob.job)))) duel.done = true;
      if (clear) tank.up = true;
      const goal = duel.done ? TANK : opt.stuckJob;
      if (self.classId === goal || (duel.done && !clear && opt.swapJob && self.classId === opt.swapJob)) {
        duel.waitAt = 0;
        if (duel.done) { tank.duel = null; tank.hold &&= !!duel.failed; tank.stuckFrom = tank.swapAt = 0; stopTank(''); hunt.grind.clear(); }
        else stopTank(`ตีค้างนาน สู้ด้วย ${jobName(opt.stuckJob)} ก่อน · มอนในจอ ${seen.length} ตัว`);
        return;
      }
      duel.waitAt ||= now;
      if (!duel.done && now - duel.waitAt >= CFG.swapGiveUpMs) { duel.done = duel.failed = true; duel.waitAt = now; tank.duelRest = now + CFG.duelRestMs; }
      stopTank(duel.failed ? `⚠️ เปลี่ยนเป็น ${jobName(opt.stuckJob)} ไม่ได้` : duel.done ? 'จบแล้ว กลับเป็น Templar' : `ตีค้างนาน เปลี่ยนเป็น ${jobName(opt.stuckJob)}`);
      changeJob(goal);
      return;
    }

    if (opt.swapJob && self.classId === opt.swapJob) {
      tank.swapAt = 0;
      if (targetNow() || !isAuto() || !tank.targetAt) tank.targetAt = now;
      if (clear || (hunt.saw && now - tank.targetAt >= CFG.tankNoTargetMs)) tank.up = true;
      // หมดแล้วครั้งหนึ่งต้องกลับเป็น Templar แม้มอนห้องถัดไปโผล่มาก่อนหมดคูลดาวน์
      stopTank(tank.up ? 'มอนหมดแล้ว กลับเป็น Templar' : `เก็บที่เหลือ ${seen.length} ตัวด้วย ${jobName(opt.swapJob)}`);
      if (tank.up) changeJob(TANK);
      return;
    }
    tank.targetAt = 0;
    if (self.classId !== TANK) { stopTank(self.classId ? 'ใช้ตอนเล่นอาชีพ Templar' : 'รอข้อมูลอาชีพ'); return; }

    if (clear) {
      if (tank.phase) { stopTank(''); if (opt.swapJob) tank.up = true; }
      tank.duelRest = 0;
      tank.stay = tank.hold = false; tank.swapAt = tank.stuckFrom = 0;
    }
    if (tank.up && !tank.upUntil) { tank.up = false; if (clear) tank.upUntil = now + CFG.tankUpMs; } // เจอมอนแล้วไม่ต้องเดินขึ้น
    if (tank.upUntil) {
      if (now < tank.upUntil) { holdKey('up'); tank.text = 'มอนหมดแล้ว เดินขึ้น'; return; }
      tank.upUntil = 0; releaseKey();
    }
    if (clear) { tank.text = 'รอเจอมอน'; return; }
    if (!isAuto()) { stopTank('รอ Auto เปิด'); return; }

    if (!tank.phase) {
      const target = targetNow();
      const me = position();
      if (target) hunt.saw = true;
      const near = !!target && seen.some((mob) => (!target.job || mob.job === target.job) && dist(mob, me) <= CFG.tankNear);
      if (!near || !(target.hp < target.max)) {
        tank.text = !target && seen.length && !hunt.saw ? 'รอเป้าหมาย (ต้องเปิดแถบเลือดเป้าหมาย Focus ในตั้งค่าเกม)' : 'รอเดินถึงมอน';
        return;
      }
      tank.phase = 'delay'; tank.low = seen.length; tank.lowAt = now; tank.stallAt = 0; tank.side = 'left'; tank.home = null; tank.until = now + CFG.tankDelayMs; tank.startedAt = now;
    }

    if (opt.swapJob && !tank.stay && now - tank.startedAt >= CFG.tankCountAfterMs) {
      if (seen.length && seen.length <= opt.swapFew) tank.fewAt ||= now; else { tank.fewAt = 0; tank.swapAt = 0; }
      if (tank.fewAt && now - tank.fewAt >= CFG.tankFewMs) {
        tank.swapAt ||= now;
        if (now - tank.swapAt < CFG.swapGiveUpMs) {
          releaseKey(); tank.phase = 'swap';
          tank.text = `เหลือ ${seen.length} ตัว เปลี่ยนเป็น ${jobName(opt.swapJob)}`;
          changeJob(opt.swapJob);
          return;
        }
        tank.stay = true; // เปลี่ยนไม่ได้ อย่ายืนรอ เดินซ้ายขวาต่อจนหมดห้อง
      }
    }
    if (tank.phase === 'swap') { tank.home = null; tank.phase = 'rest'; tank.until = now; } // มอนเพิ่มมาใหม่หรือเปลี่ยนไม่สำเร็จ

    const count = `${tank.stay ? `⚠️ เปลี่ยนเป็น ${jobName(opt.swapJob)} ไม่ได้ · ` : ''}มอนในจอ ${seen.length} ตัว`;
    // เหลือน้อยแล้วไม่ต้องเดินและ dash ให้ Auto ตีเต็มที่ มีตัวฮีลอยู่ให้เลิกเดินเร็วขึ้น ไม่อย่างนั้นฮีลกลับจนไม่ตาย
    const heal = seen.some((mob) => HEALERS.includes(mob.job));
    // มอนลดหรือยัง: มีตัวตาย หรือจำนวนในจอต่ำกว่าที่เคยเห็น
    if (seen.length < tank.low) { tank.low = seen.length; tank.lowAt = now; }
    if (killAt > tank.lowAt) { tank.low = seen.length; tank.lowAt = killAt; }
    if (!opt.stallStand) { tank.stallAt = 0; tank.lowAt = now; } // ปิดไว้ไม่หยุด เปิดเมื่อไรค่อยเริ่มนับ
    const noDrop = now - tank.lowAt;
    if (!tank.stallAt && tank.phase === 'walk' && noDrop >= CFG.tankStallMs && (grandWait() <= 0 || noDrop >= CFG.tankStallWaitMs)) { tank.stallAt = now; tank.stallCasts = grand.casts; }
    const stall = !!tank.stallAt && now - tank.stallAt < (grand.casts - tank.stallCasts < 2 ? CFG.tankStallMaxMs : CFG.tankStallStandMs);
    if (tank.stallAt && !stall) { tank.stallAt = 0; tank.low = seen.length; tank.lowAt = now; } // ครบแล้วเดินต่อ เริ่มนับใหม่แม้ยังไม่มีตัวตาย
    // เดินวนแต่ไม่มีมอนตายเลย (ตัวฮีลเติมทันดาเมจ) ห้องนี้หยุดเดินให้ Auto ตีจนหมด ตัวฮีลก่อน
    tank.stuckFrom ||= now;
    if (opt.longSwap && now - Math.max(tank.stuckFrom, killAt) >= CFG.grindMs) tank.hold = true;
    const few = tank.hold || now - tank.startedAt >= CFG.tankCountAfterMs && seen.length <= (heal ? opt.tankStand + CFG.tankHealExtra : opt.tankStand);
    if (few) { tank.standAt ||= now; tank.manyAt = 0; } else { tank.standAt = 0; tank.manyAt ||= now; }
    if (stall) {
      releaseKey(); tank.phase = 'stand'; tank.manyAt = now - CFG.tankManyMs;
      tank.text = `มอนไม่ลด หยุดใช้สกิล · ${useGrand(seen)}${useBarrier(seen)}${useStrike(seen)} · ${count}`;
      return;
    }
    if (tank.phase === 'stand' ? few || now - tank.manyAt < CFG.tankManyMs : few && now - tank.standAt >= CFG.tankFewMs) {
      releaseKey(); tank.phase = 'stand';
      tank.text = `${tank.hold ? `ไม่มีมอนตายนาน ห้องนี้ยืนตี${heal ? 'ตัวฮีลก่อน' : ''}` : heal ? 'ยืนตีตัวฮีลก่อน' : 'เหลือน้อย ไม่เดินแล้ว ให้ Auto ตี'}${useBarrier(seen)}${useStrike(seen)} · ${count}`;
      return;
    }
    if (tank.phase === 'stand') { tank.home = null; tank.phase = 'rest'; tank.until = now; tank.low = seen.length; tank.lowAt = now; }
    const skill = useGrand(seen) + useBarrier(seen) + useStrike(seen);
    if (tank.phase === 'walk') {
      const me = position();
      if (!tank.at || me.x !== tank.at.x || me.y !== tank.at.y) { tank.at = me; tank.movedAt = now; }
      const room = opt.square && tank.home ? squareRoom(tank.side, me) : Infinity;
      if (now < tank.until && room > 0 && now - tank.movedAt < CFG.tankStuckMs) {
        holdKey(tank.side);
        if (!tank.dashed && room >= CFG.tankDashPx && now - tank.legAt >= CFG.tankDashAt && now - sent.dashAt >= CFG.tankDashEveryMs) { tank.dashed = true; press('dash', 'ShiftLeft'); }
        tank.text = `เดิน${SIDE_NAMES[tank.side]} · ${skill} · ${count}`;
        return;
      }
      tank.side = nextSide(tank.side, opt.square); // จบด้านแล้วไปด้านต่อไปเลย ไม่หยุด
      tank.until = now;
    }
    tank.text = `ถึงมอนแล้ว · ${skill} · ${count}`;
    if (now < tank.until) return;
    // เริ่มวงใหม่ (เพิ่งถึงมอน หรือยืนตีมาแล้วขยับที่) ใช้ที่ยืนอยู่เป็นมุมเริ่ม
    if (!opt.square) { tank.home = null; if (tank.side !== 'right') tank.side = 'left'; }
    else if (!tank.home) { tank.side = 'left'; tank.home = squareHome(position()); }
    const back = opt.square && (tank.side === 'right' || tank.side === 'down');
    tank.phase = 'walk'; tank.legAt = now; tank.until = now + (back ? CFG.tankSquareMs : opt.square ? opt.squareMs : CFG.tankWalkMs); tank.dashed = false; tank.at = null; tank.movedAt = now;
    holdKey(tank.side);
  };
  // ---- เตรียมของก่อนลงดัน (Templar) ----
  // ก่อนเข้าดันเป็น Templar, ให้บอทของเกมใช้ Divine Scroll ใบเคลือบธาตุมืด และยา, ของชิ้นไหนหมดถอนจากคลังมาเติม
  // คลังหมดจึงซื้อที่ร้าน Silver เฉพาะเมื่อเปิด toggle ซื้อเพิ่ม ทั้ง 5 อย่างสำคัญเท่ากัน ชิ้นไหนหมดและเติมไม่ได้: ไม่ลงดัน ถ้าอยู่ในดันและในคลังก็หมด (ซื้อไม่ได้ด้วย): ออก
  // direct: เปิดซื้อเพิ่มไว้แล้วซื้อได้เลย ไม่ต้องดูคลังก่อน ซื้อไม่ได้จึงถอนจากคลัง
  // low, amount: ค่าเริ่มต้นของช่องที่ผู้ใช้ตั้ง (เหลือเท่าไรเริ่มเติม เติมครั้งละเท่าไร) max: ใส่ได้สูงสุด ร้านขายครั้งละไม่เกิน 9,999
  // cap: ราคาต่อชิ้นสูงสุดที่ยอมซื้อ (1.5 เท่าของราคาวันที่ 30 ธ.ค. 2026)
  const PREP = [
    { id: 'yellow_potion', name: 'Yellow', weight: 0.1, low: 200, amount: 5000, max: 9999, cap: 90, direct: true },
    { id: 'blue_potion', name: 'Blue', weight: 0.1, low: 0, amount: 200, max: 9999, cap: 150 },
    { id: 'berserk_potion', name: 'Berserk', weight: 1, level: 85, buff: 'haste', low: 0, amount: 5, max: 100, cap: 3750 },
    { id: 'divine_scroll', name: 'Divine', weight: 1, buff: 'divinescroll', low: 0, amount: 1, max: 100, cap: 57000 },
    { id: 'weapon_coat_dark', name: 'เคลือบมืด', weight: 1, buff: 'wcoat_dark', low: 0, amount: 5, max: 100, cap: 1200 },
  ];
  const prep = { place: '', at: 0, setAt: 0, classAt: 0, tries: {}, sentAt: 0, waiting: '', askedAt: 0, had: 0, text: '', stop: '', out: '', outAt: 0 };
  // ช่องตั้งค่าบอทของเกมอยู่ในหน้าตลอดแม้หน้าต่างบอทปิด กดแล้วเกมบันทึกเอง เรียงตามลำดับที่ต้องกดตอนเปิด
  const checkbox = (find) => ({ get: () => find()?.checked, set: (on) => { const el = find(); if (el && !el.disabled && el.checked !== on) el.click(); } });
  const BOT = {
    element: {
      want: 'dark',
      get: () => $('#bot-coat-weapon-element [aria-checked="true"]')?.dataset.element,
      set: (value) => $(`#bot-coat-weapon-element [data-element="${value}"]`)?.click(),
    },
    coat: { want: true, ...checkbox(() => document.getElementById('bot-coat-weapon')) },
    hp: { want: true, ...checkbox(() => document.getElementById('bot-potion-enabled')) },
    yellow: { want: true, ...checkbox(() => [...document.querySelectorAll('.bot-potion-tiers label')].find((label) => label.querySelector('img')?.getAttribute('src')?.includes('yellow_potion'))?.querySelector('input')) },
    sp: { want: true, ...checkbox(() => document.getElementById('bot-sp-enabled')) },
    aspd: { want: true, ...checkbox(() => document.getElementById('bot-aspd-potion-enabled')) },
  };
  // เกมวาดช่องด้วยค่าที่จำในเครื่องก่อน (อาจเป็นของตัวละครอื่น) แล้วค่าของตัวนี้จากเซิร์ฟเวอร์ตามมา
  // กดเร็วไปค่าของตัวอื่นจะถูกบันทึกทับ จึงรอให้ช่องขึ้นครบเวลาก่อน นับใหม่เมื่อเปลี่ยนตัว
  const bot = { id: '', seenAt: 0 };
  const botReady = () => {
    if (bot.id !== self.id) Object.assign(bot, { id: self.id, seenAt: 0 });
    if (!document.getElementById('bot-divine')) return false;
    bot.seenAt ||= Date.now();
    return Date.now() - bot.seenAt >= CFG.botReadyMs;
  };
  // จำค่าเดิมของผู้ใช้ไว้ในเครื่อง รีเฟรชหน้ากลางคันก็ยังคืนได้
  const BOT_STORE = 'labLoop.bot.v1';
  const readBot = () => { try { return JSON.parse(localStorage.getItem(BOT_STORE)) || {}; } catch { return {}; } };
  const writeBot = (all) => { try { localStorage.setItem(BOT_STORE, JSON.stringify(all)); return true; } catch { return false; } };
  const useBot = () => {
    if (!botReady()) return false;
    const names = Object.keys(BOT);
    if (names.some((name) => BOT[name].get() === undefined)) return false;
    if (names.every((name) => BOT[name].get() === BOT[name].want)) return true;
    const all = readBot();
    if (!all[self.id]) {
      all[self.id] = Object.fromEntries(names.map((name) => [name, BOT[name].get()]));
      if (!writeBot(all)) return false; // จำค่าเดิมไม่ได้ อย่าเปลี่ยน
    }
    for (const name of names) if (BOT[name].get() !== BOT[name].want) { BOT[name].set(BOT[name].want); prep.setAt = Date.now(); }
    return names.every((name) => BOT[name].get() === BOT[name].want);
  };
  // คืนค่าเดิม เฉพาะช่องที่ยังเป็นค่าที่เราตั้ง ถ้าผู้ใช้เปลี่ยนเองระหว่างนั้นไม่ไปทับ
  const restoreBot = () => {
    const all = readBot();
    const old = all[self.id];
    if (!old || !botReady()) return;
    const names = Object.keys(BOT).reverse();
    if (names.some((name) => BOT[name].get() === undefined)) return;
    for (const name of names) if (name in old && BOT[name].get() === BOT[name].want && old[name] !== BOT[name].want) BOT[name].set(old[name]);
    delete all[self.id]; writeBot(all);
  };
  // Divine: เปิดหัวหน้าหรือลูกทีมอยู่ให้บอทของเกมใช้เอง ทุกอาชีพ ปิดแล้วปิดให้ กันลืม
  // ช่องหลุดเป็นปิดระหว่างใช้ (เช่นเกมวาดช่องใหม่) เปิดคืนให้ จำว่าเราเปิดไว้ รีเฟรชหน้ากลางคันก็ยังปิดให้ได้
  const DIVINE_STORE = 'labLoop.divine.v1';
  const divineBox = checkbox(() => document.getElementById('bot-divine'));
  const divine = { setAt: 0, text: '' };
  const divineStep = (use) => {
    const now = Date.now();
    divine.text = '';
    if (!self.id) return '';
    let all;
    try { all = JSON.parse(localStorage.getItem(DIVINE_STORE)) || {}; } catch { all = {}; }
    const keep = () => { try { localStorage.setItem(DIVINE_STORE, JSON.stringify(all)); } catch {} };
    if (!use) {
      if (all[self.id] && botReady()) { divineBox.set(false); if (divineBox.get() === false) { delete all[self.id]; keep(); } }
      return '';
    }
    if (!botReady()) { divine.text = '📜 Divine: รอช่องตั้งค่าบอทของเกม'; return bot.seenAt ? 'ตั้งบอทให้ใช้ Divine' : ''; }
    if (!all[self.id]) { all[self.id] = true; keep(); }
    if (!divineBox.get() && now - divine.setAt > CFG.divineRetryMs) { divineBox.set(true); divine.setAt = now; }
    divine.text = !divineBox.get() ? '⚠️ เปิด Divine ในบอทของเกมไม่ได้'
      : `📜 Divine อัตโนมัติเปิดอยู่${stock.known && !(stock.bag.divine_scroll > 0) ? ' · ⚠️ ไม่มีใบในกระเป๋า' : ''}`;
    return now - divine.setAt < CFG.prepSaveMs ? 'ตั้งบอทให้ใช้ Divine' : ''; // รอเกมบันทึกก่อนย้ายแมพ
  };
  // Focus (แสดงเลือดเป้าหมายที่กำลังตี): เปิดหัวหน้า/ลูกทีมอยู่ ให้ติ๊ก #show-target-frame ในตั้งค่าเกมให้ (ลำดับตีมอนต้องใช้กรอบนี้อ่านเป้าหมาย) ปิดหัวหน้า/ลูกทีมแล้วไม่ต้องติ๊กออก
  // ช่องนี้เกมสร้างเมื่อเปิดหน้าตั้งค่าเท่านั้น และจำค่าไว้ใน localStorage (เปิดเป็นค่าเริ่มต้น) จึงตั้ง localStorage ไว้ด้วย ให้รีเฟรชแล้วติดแน่ ๆ และถ้าหน้าตั้งค่าเปิดอยู่ก็กดติ๊กให้ทันที
  const FOCUS_KEY = 'pixelrpg.target-frame';
  const focusBox = checkbox(() => document.getElementById('show-target-frame'));
  const focus = { setAt: 0 };
  const focusStep = (use) => {
    if (!use || !self.id) return;
    try { if (localStorage.getItem(FOCUS_KEY) === '0') localStorage.setItem(FOCUS_KEY, '1'); } catch {}
    const now = Date.now();
    if (focusBox.get() === false && now - focus.setAt > CFG.focusRetryMs) { focusBox.set(true); focus.setAt = now; }
  };
  const say = (data) => { if (socket?.readyState !== NativeWebSocket.OPEN) return false; socket.send(JSON.stringify(data)); return true; };
  // ---- ซื้อที่ร้าน Silver เมื่อคลังหมด ----
  // ใช้หน้าต่างร้านของเกม: เปิดร้าน แท็บซื้อของ รอราคาตลาดกลาง เลือกของ ตรวจตะกร้ากับราคา กดยืนยันครั้งเดียว รอของเข้ากระเป๋า
  // กดแล้วของไม่เข้า ห้ามกดซ้ำ จนกว่าของจะเข้าหรือผู้ใช้ปิดเปิด toggle ใหม่
  const shop = { item: '', at: 0, pricedAt: 0, pressedAt: 0, opened: false, had: 0, want: 0, shrunk: false, fails: {}, bought: {} };
  const shopEl = (id) => document.getElementById(`merchant-${id}`);
  const basket = () => [...document.querySelectorAll('#merchant-buy-basket-items .sale-row')];
  const number = (text) => Number(text.replace(/,/g, ''));
  const closeShop = () => {
    if (shop.opened) {
      // ล้างเฉพาะของที่เราใส่ มีของผู้ใช้ปนอยู่ไม่แตะ
      const rows = basket();
      if (rows.length && rows.every((row) => row.dataset.buyEntry === shop.item)) shopEl('buy-clear')?.click();
      else rows.find((row) => row.dataset.buyEntry === shop.item)?.querySelector('.buy-remove')?.click();
      if (shown(shopEl('window'))) $('[data-close="merchant-window"]')?.click();
    }
    Object.assign(shop, { item: '', at: 0, pricedAt: 0, pressedAt: 0, opened: false });
  };
  // เลิกซื้อกลางคัน กดยืนยันไปแล้วแต่ยังไม่เห็นของ ต้องจำไว้ไม่ให้กดซ้ำ
  const stopShop = () => {
    if (!shop.item) return;
    if (shop.pressedAt) shop.fails[shop.item] = { why: 'ซื้อแล้วยังไม่เห็นของเข้ากระเป๋า ไม่กดซ้ำ', until: Infinity, had: shop.had };
    closeShop();
  };
  const failShop = (item, why, until = Date.now() + CFG.shopRetryMs) => { shop.fails[item.id] = { why, until, had: shop.item ? shop.had : stock.bag[item.id] || 0 }; closeShop(); };
  // คืนข้อความเมื่อกำลังซื้อ คืน '' เมื่อซื้อไม่ได้ (เหตุผลอยู่ใน warn) หรือกำลังซื้อชิ้นอื่นอยู่
  const buyStep = (item, amount, room, warn) => {
    const now = Date.now();
    if (shop.item && shop.item !== item.id) return `รอซื้อ ${item.name}`;
    const empty = item.direct ? '' : 'คลังหมด ';
    const count = stock.bag[item.id] || 0;
    const failed = shop.fails[item.id];
    if (failed && now < failed.until) { warn(`${empty}${failed.why}`); return ''; }
    const fail = (why, until) => { failShop(item, why, until); warn(`${empty}${why}`); return ''; };
    if (self.deadUntil && !shop.pressedAt) { shop.at = now; return `รอเกิดก่อนซื้อ ${item.name}`; }
    const windowEl = shopEl('window');
    if (!shop.item) {
      const menu = $('[data-toggle="merchant-window"]');
      if (!menu || menu.hidden || !windowEl) return fail('ซื้อที่นี่ได้เฉพาะ Premium');
      if (!count && self.maxSlots && self.slots >= self.maxSlots) return fail('กระเป๋าเต็ม ซื้อไม่ได้');
      if (room < Math.min(amount, 50)) return fail('กระเป๋าหนัก ซื้อไม่ได้');
      if ((shop.bought[item.id] || []).filter((at) => now - at < CFG.shopWindowMs).length >= CFG.shopMaxTimes) return fail(`ซื้อไป ${CFG.shopMaxTimes} ครั้งใน 10 นาทีแล้ว`);
      if (shown(windowEl) || basket().length) return 'รอปิดหน้าต่างร้านค้าและล้างตะกร้า'; // ผู้ใช้กำลังใช้ร้านอยู่
      menu.click();
      Object.assign(shop, { item: item.id, at: now, pricedAt: 0, pressedAt: 0, opened: true, had: count, want: Math.min(amount, room), shrunk: false }); // กระเป๋ารับไม่ครบ ซื้อเท่าที่รับได้
      return `เปิดร้าน Silver ซื้อ ${item.name}`;
    }
    if (shop.pressedAt) {
      if (now - shop.pressedAt < CFG.shopArriveMs) return `ซื้อ ${item.name} แล้ว รอของเข้ากระเป๋า`;
      const said = shopEl('result')?.textContent.trim();
      return fail(`กดซื้อแล้วของไม่เข้ากระเป๋า ไม่กดซ้ำ${said ? `: ${said.slice(0, 60)}` : ''}`, Infinity);
    }
    if (!shown(windowEl)) return fail('หน้าต่างร้านค้าถูกปิด');
    const tab = $('[data-merchant-tab="buy"]');
    if (tab?.getAttribute('aria-pressed') !== 'true') { tab?.click(); return `เปิดแท็บซื้อของ (${item.name})`; }
    // ของที่มาจากตลาดกลางอย่างเดียวกดได้เมื่อราคาตลาดมาแล้ว เกมถามราคาทุกอย่างพร้อมกัน จึงใช้บอกว่าราคาตลาดมาหรือยัง
    const row = $(`[data-item-detail="merchant-buy-item:${item.id}"]`);
    const market = [...document.querySelectorAll('#merchant-stock-items .merchant-shelf-item')].some((el) => !el.disabled);
    // ยังมีรายการที่ขึ้น "กำลังถามราคา…" แปลว่าราคาตลาดมายังไม่ครบ รอต่อจนครบเวลา
    const asking = [...document.querySelectorAll('#merchant-stock-items .merchant-shelf-item:disabled small')].some((el) => el.textContent.trim().endsWith('…'));
    if (asking && now - shop.at < CFG.shopPriceMs) { shop.pricedAt = 0; return `รอราคาตลาด ${item.name}`; }
    if (!market || !row || row.disabled) {
      shop.pricedAt = 0;
      if (now - shop.at < CFG.shopPriceMs) return `รอราคาตลาด ${item.name}`;
      return fail(market && row ? 'ตลาดไม่มีขาย' : market ? 'ไม่เจอในร้าน' : 'ราคาตลาดไม่ขึ้น จึงไม่ซื้อ');
    }
    shop.pricedAt ||= now;
    if (now - shop.pricedAt < CFG.shopSettleMs) return `รอราคาตลาด ${item.name}`;
    if (basket().some((el) => el.dataset.buyEntry !== item.id)) return fail('มีของอื่นในตะกร้า จึงไม่ซื้อ');
    if (!basket().length) row.click();
    const input = basket()[0]?.querySelector('input');
    if (!input) return fail('ใส่ตะกร้าไม่ได้');
    const want = Math.min(shop.want, Number(input.max) || shop.want);
    if (Number(input.value) !== want) { input.value = String(want); input.dispatchEvent(new Event('change', { bubbles: true })); }
    // ตรวจครั้งสุดท้ายแล้วกดในจังหวะเดียวกัน ราคาเปลี่ยนระหว่างนั้นไม่ได้
    const rows = basket();
    const total = /^([\d,.]+) Silver(?: · ([\d,]+))?/.exec(shopEl('buy-total')?.textContent.trim() || '');
    const line = /^([\d,.]+) S/.exec(rows[0]?.querySelector('.buy-label small')?.textContent.trim() || '');
    const pieces = total?.[2] ? number(total[2]) : 0;
    if (rows.length !== 1 || rows[0].dataset.buyEntry !== item.id || Number(rows[0].querySelector('input')?.value) !== want
      || !total || !line || number(line[1]) !== number(total[1]) || !(pieces >= 1 && pieces <= want)) return fail('ตะกร้าหรือราคารวมไม่ตรง จึงไม่ซื้อ');
    const price = number(total[1]) / pieces;
    if (!(price > 0 && price <= item.cap)) return fail(`ราคาชิ้นละ ${Math.ceil(price).toLocaleString('en-US')} เกิน ${item.cap.toLocaleString('en-US')} จึงไม่ซื้อ`);
    const confirm = shopEl('buy-confirm');
    // Silver ไม่พอซื้อเต็มจำนวน ลดเหลือเท่าที่ซื้อไหวหนึ่งครั้ง
    const can = Math.floor((self.silver || 0) / price);
    if (confirm?.disabled && !shop.shrunk && can >= 1 && can < want) { shop.shrunk = true; shop.want = can; return `Silver พอซื้อ ${item.name} ${can}`; }
    if (!confirm || confirm.disabled) return fail(`Silver ไม่พอ (ต้องใช้ ${total[1]})`);
    shop.pressedAt = now;
    (shop.bought[item.id] ||= []).push(now);
    confirm.click();
    return `ซื้อ ${item.name} ${pieces} ชิ้น รวม ${total[1]} Silver`;
  };
  // เติมของที่หมดทีละชิ้น คืนข้อความเมื่อยังรออยู่ หรือเหตุผลที่เติมไม่ได้ใน warn
  const refill = (item, opt, warn) => {
    const now = Date.now();
    if (item.level && self.level < item.level) { warn(`ต้องเลเวล ${item.level}`); return ''; }
    if (prep.waiting && prep.waiting !== item.id) return '';
    if (prep.waiting && now - prep.sentAt < CFG.prepWaitMs) return `ถอน ${item.name} จากคลัง`;
    prep.waiting = '';
    const room = self.maxWeight ? Math.floor((self.maxWeight * CFG.prepMaxWeight - self.weight) / item.weight) : Infinity;
    const amount = opt.refill[item.id].amount;
    if (item.direct && opt.prepBuy) {
      let no = '';
      const buying = buyStep(item, amount, room, (text) => { no = text; });
      if (buying) return buying;
      const tell = warn;
      warn = (text) => tell(`${no}, ${text}`); // ซื้อไม่ได้ ลองถอนจากคลังแทน
    }
    if ((prep.tries[item.id] || 0) >= CFG.prepTries) { warn('ถอนจากคลังไม่สำเร็จ'); return ''; }
    // เกมให้เปิดคลังนอกเมือง Aurelia ได้เฉพาะ Premium ปุ่มคลังของเกมจะซ่อนไว้ถ้าใช้ไม่ได้
    const menu = $('[data-toggle="storage-window"]');
    if (!menu || menu.hidden) { warn('ถอนที่ Neon ได้เฉพาะ Premium'); return ''; }
    if (!stock.vault) {
      // เปิดคลังเสีย Silver จึงขอดูครั้งเดียวต่อการเปิดหน้าเกม
      if (!prep.askedAt) { if (say({ type: 'storageOpen' })) prep.askedAt = now; return 'เปิดดูคลัง'; }
      if (now - prep.askedAt < CFG.prepWaitMs) return 'เปิดดูคลัง';
      warn('อ่านของในคลังไม่ได้'); return '';
    }
    const have = stock.vault[item.id] || 0;
    if (have <= 0) {
      if (opt.prepBuy && !item.direct) return buyStep(item, amount, room, warn);
      warn('ในคลังก็หมด'); return '';
    }
    if (!stock.bag[item.id] && self.maxSlots && self.slots >= self.maxSlots) { warn('กระเป๋าเต็ม ถอนไม่ได้'); return ''; }
    const quantity = Math.min(amount, have, room);
    if (!(quantity >= 1)) { warn('กระเป๋าหนัก ถอนไม่ได้'); return ''; }
    if (say({ type: 'withdraw', item: item.id, quantity })) {
      prep.waiting = item.id; prep.had = stock.bag[item.id] || 0; prep.sentAt = now; prep.tries[item.id] = (prep.tries[item.id] || 0) + 1;
    }
    return `ถอน ${item.name} ${quantity} จากคลัง`;
  };
  // คืนข้อความเมื่อยังเตรียมไม่เสร็จ คืน '' เมื่อลงดันได้
  const prepStep = (here, opt) => {
    if (!here || !self.id) return '';
    const now = Date.now();
    if (prep.place !== `${self.id}|${here}|${opt.prep}`) Object.assign(prep, { place: `${self.id}|${here}|${opt.prep}`, at: now, setAt: 0, classAt: 0, tries: {}, waiting: '', text: '', stop: '', out: '', outAt: 0 });
    const on = opt.tank && opt.prep && (here === LAB || (here === TOWN && !!opt.role));
    if (!on || !opt.prepBuy) stopShop();
    if (!on) { restoreBot(); prep.text = prep.stop = prep.out = ''; prep.outAt = 0; return ''; }
    let busy = '';
    const warns = [];
    // ในแล็บสลับไปอาชีพเก็บมอนเองได้ จึงดูเฉพาะตอนเพิ่งเข้า
    const settling = now - prep.at < CFG.prepSettleMs;
    if (self.classId && self.classId !== TANK && (here === TOWN || (settling && self.classId !== opt.swapJob && self.classId !== opt.stuckJob))) {
      prep.classAt ||= now;
      if (self.classUnlocks && !self.classUnlocks.includes(TANK)) warns.push('ยังไม่ปลดล็อก Templar');
      else if (now - prep.classAt < CFG.prepClassMs) { changeJob(TANK); busy = 'เปลี่ยนเป็น Templar ก่อนลงดัน'; }
      else { changeJob(TANK); warns.push('เปลี่ยนเป็น Templar ไม่ได้'); }
    } else prep.classAt = 0;
    // ตั้งเฉพาะช่วงแรกของแต่ละแมพ หลังจากนั้นผู้ใช้ปรับเองได้
    if (settling && !useBot()) { if (now - prep.at > CFG.botReadyMs + CFG.prepWaitMs) warns.push('ตั้งค่าบอทของเกมไม่ได้'); else busy ||= 'ตั้งค่าบอทก่อนลงดัน'; }
    if (now - prep.setAt < CFG.prepSaveMs) busy ||= 'ตั้งค่าบอทก่อนลงดัน'; // รอเกมบันทึกก่อนย้ายแมพ
    const counts = [];
    const stops = [];
    const outs = [];
    if (!stock.known) { if (settling && here === TOWN) busy ||= 'รอข้อมูลกระเป๋า'; if (busy !== 'รอข้อมูลกระเป๋า') counts.push('รอข้อมูลกระเป๋า'); }
    else for (const item of PREP) {
      const count = stock.bag[item.id] || 0;
      if (prep.waiting === item.id && count > prep.had) prep.waiting = '';
      if (shop.item === item.id && count > shop.had) closeShop(); // ของเข้าแล้ว
      if (count > shop.fails[item.id]?.had) delete shop.fails[item.id];
      // เหลือน้อยเริ่มเติมเลยโดยยังเล่นต่อได้ จบดันแล้วไม่เปิดร้านทับตอนเปิดหีบ ไปเติมก่อนเข้ารอบใหม่
      const low = count > 0 && (shop.item === item.id || (count <= opt.refill[item.id].low && !(here === LAB && (run.ended || labEnded()))));
      let why = '';
      // บัฟยังมีเวลาเหลือ (ครั้งละ 30 นาที) ระหว่างอยู่ในดันยังไม่นับว่าขาด แต่ก่อนเข้ารอบใหม่ต้องมีในกระเป๋าครบ
      const active = here === LAB && !!item.buff && !!(self.statuses || []).some?.((status) => status?.id === item.buff && status.until > now + grand.clock);
      if (count <= 0 && active && shop.item !== item.id) why = 'บัฟยังอยู่';
      else if (count <= 0 || low) {
        const wait = refill(item, opt, (text) => { why = text; });
        busy ||= wait;
        if (count <= 0 && !(item.level && self.level < item.level)) { // เลเวลไม่ถึงใช้ไม่ได้อยู่แล้ว ไม่นับ
          if (!wait && why) stops.push(`${item.name} หมด (${why})`);
          // รู้แน่ทั้งกระเป๋าและคลังเท่านั้น เปิดซื้อเพิ่มไว้ต้องซื้อไม่ได้ด้วย
          if (stock.vault && !(stock.vault[item.id] > 0) && (!opt.prepBuy || (!wait && why))) outs.push(item.name);
        }
      }
      counts.push(count > 0 ? `${why ? '⚠️ ' : ''}${item.name} ${count.toLocaleString('en-US')}${why ? ` (เติมไม่ได้: ${why})` : ''}` : `${why === 'บัฟยังอยู่' ? '' : '⚠️ '}${item.name} หมด${why ? ` (${why})` : ''}`);
    }
    prep.stop = stops.join(', ');
    prep.out = outs.join(', ');
    if (prep.out) prep.outAt ||= now; else prep.outAt = 0;
    prep.text = [...warns.map((text) => `⚠️ ${text}`), busy, ...counts].filter(Boolean).join(' · ');
    return busy;
  };
  // ของหมดทั้งกระเป๋าและคลังตอนอยู่ในดัน: ออกเลย ยกเว้นบอสตายแล้ว ให้เปิดหีบรับของก่อน
  const outOfPotion = () => {
    if (!prep.outAt || Date.now() - prep.outAt < CFG.prepOutMs) return '';
    const chest = bossChest();
    if (chest ? !(chest.locked || chest.spent || run.claimedAt) : labEnded()) return '';
    const why = `${prep.out} หมด ในคลังก็หมด${settings().prepBuy ? ' ซื้อไม่ได้' : ''}`;
    leave(why);
    return `⚠️ ${why} ออกจากห้อง`;
  };

  // ปิดหรือรีเฟรชหน้ากลางคัน อย่าทิ้งปุ่มเดินค้างไว้
  window.addEventListener('pagehide', releaseKey);

  // ---- Auto Dash ----
  // เดินในห้องแล็บโดยไม่มีเป้าขึ้น ให้ dash ไปทางที่กำลังเดิน ส่งคำสั่งแบบเดียวกับที่ปุ่ม Dash ของเกมส่ง
  // ไม่กดปุ่ม Dash เพราะปุ่มนั้นล้างจุดหมายและทางเดินของบอท
  let targetAt = 0;
  const heading = () => {
    const now = Date.now();
    const recent = steps.filter((step) => now - step.t <= 900);
    const end = recent.at(-1);
    if (recent.length < 3 || now - end.t > 400) return null; // ยืนนิ่งอยู่ เกมไม่ส่งตำแหน่งใหม่
    const start = recent[0];
    const mid = recent[Math.floor(recent.length / 2)];
    const far = dist(start, end);
    if (far < 40 || far > 300) return null;
    const angle = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
    const turn = Math.abs(angle(start, mid) - angle(mid, end));
    if (Math.min(turn, Math.PI * 2 - turn) > 0.35) return null; // กำลังเลี้ยว รอให้เดินตรงก่อน
    return { x: (end.x - start.x) / far, y: (end.y - start.y) / far };
  };
  const dashStep = () => {
    const now = Date.now();
    if (!self.id || area() !== LAB || self.area !== LAB || !settings().dash || tank.phase || tank.held) { targetAt = now; return; } // Templar dash เองระหว่างเดินซ้ายขวา
    if (targetNow()) { targetAt = now; hunt.saw = true; return; }
    if (now - targetAt < CFG.dashClearMs || now - sent.dashAt < CFG.dashEveryMs) return;
    if (run.openClickedAt || bossChest()?.opened) return; // อยู่ที่หีบแล้ว ไม่ต้องไปไหนต่อ
    if (self.deadUntil || self.sitting || self.casting?.endsAt > now || self.depths?.opening || now - (last.open ?? -Infinity) < CFG.openHoldMs || now - run.leavingAt < CFG.leavingMs) return;
    if ((self.statuses || []).some?.((status) => status?.noDash && status.until > now)) return;
    // ผู้ใช้อาจปิดแถบเป้าหมายไว้ในตั้งค่าเกม มีมอนในจอแต่ไม่เคยเห็นแถบเลย จึงบอกไม่ได้ว่ากำลังตีอยู่ไหม
    if (!hunt.saw && mobsOnScreen().length) return;
    const ws = socket;
    if (!ws || ws !== sent.ws || ws.readyState !== NativeWebSocket.OPEN || !sent.move) return;
    if (dist(self, sent.move) < CFG.dashRoom) return;
    // ตามหัวตี้อยู่ dash เฉพาะตอนยังไกล จะได้ไม่พุ่งเข้าไปใกล้เกินที่ตั้ง
    if (followOn()) {
      const lead = memberAt(partyLead);
      if (!isAuto() || !lead || dist(self, lead) < settings().followDist * 32 + 200) return;
    }
    const way = heading();
    if (!way) return;
    const { move, serial } = sent;
    ws.send(JSON.stringify({ type: 'dash', x: way.x, y: way.y }));
    steps.length = 0;
    // เกมไม่รู้ว่าเรา dash จึงไม่ส่งคำสั่งเดินซ้ำให้ ถ้ายังไม่มีคำสั่งใหม่ ให้เดินไปจุดเดิมต่อ
    setTimeout(() => {
      if (sent.serial === serial && ws === socket && ws.readyState === NativeWebSocket.OPEN && !self.deadUntil) ws.send(JSON.stringify(move));
    }, CFG.dashResumeMs);
  };

  // ทั้งห้องไม่คืบหน้า (ไม่มีมอนตาย และไม่มีตัวไหนเลือดต่ำกว่าที่เคย) นับเฉพาะเวลาที่มีชีวิต Auto เปิด และมีมอนในจอ คืนเวลาที่ค้างมา
  let stuckOuts = 0; // ออกเพราะค้างกี่ครั้งแล้วตั้งแต่เปิดหน้าเกม
  const stuckMs = () => {
    const now = Date.now();
    const stuck = run.stuck;
    const past = now - stuck.at;
    stuck.at = now;
    if (killAt > stuck.killAt) { stuck.killAt = killAt; stuck.ms = 0; stuck.dueled = false; }
    const seen = mobsOnScreen();
    for (const mob of seen) {
      const old = stuck.mobs.get(mob.id);
      if (!old) { stuck.mobs.set(mob.id, { low: mob.hp, top: mob.hp }); stuck.ms = 0; continue; } // เพิ่งเจอตัวนี้
      old.top = Math.max(old.top, mob.hp);
      if (mob.hp < old.low - old.top * CFG.stuckStep) { old.low = mob.hp; stuck.ms = 0; }
    }
    if (seen.length && isAuto() && past < CFG.grindGapMs) stuck.ms += past;
    return stuck.ms;
  };
  const labStep = (opt) => {
    const now = Date.now();
    const depths = self.depths;
    const claim = document.getElementById('chest-reward-claim');

    if (ready(claim)) {
      if (isChestReward()) {
        run.rewardSeenAt ||= now;
        const wait = CFG.claimDelayMs - (now - run.rewardSeenAt);
        if (wait > 0) return `หีบเปิดแล้ว กดรับใน ${Math.ceil(wait / 1000)} วิ`;
      }
      const stuck = run.claims >= 3; // กดแล้วหน้าต่างเด้งกลับมาเรื่อยๆ
      if (due('claim', stuck ? CFG.claimSlowMs : 1500)) claim.click();
      return stuck ? '⚠️ รับของไม่หมด กระเป๋าอาจเต็ม ทำที่ว่างก่อน (ยังไม่ออกจากห้อง)' : 'กดรับทั้งหมด';
    }
    // เพิ่งกดเปิดหีบ ข้อมูลอาจยังมาไม่ถึง ห้ามขยับหรือกดอะไรต่อ
    if (depths?.opening || now - (last.open ?? -Infinity) < CFG.openHoldMs) return 'กำลังเปิดหีบ ยืนนิ่ง';

    // ตายหมดตี้ครบจำนวน ออกเลยโดยไม่จ่ายเงินเกิด ยกเว้นบอสตายแล้วแต่ยังไม่ได้รับของจากหีบ
    if (opt.wipeLeave && wipes.count >= opt.wipeLimit) {
      const chest = bossChest();
      if (!chest || chest.locked || chest.spent || run.claimedAt) {
        leave(`ตายหมดตี้ครบ ${opt.wipeLimit} ครั้ง`);
        return `ตายหมดตี้ครบ ${opt.wipeLimit} ครั้ง ออกจากห้อง`;
      }
    }

    const out = outOfPotion();
    if (out) return out;

    const rising = selfReviveStep(opt);
    // กดหลายครั้งแล้วไม่ฟื้น ให้ทำตามขั้นตอนของคนตายปกติต่อ (ยังกดซ้ำเรื่อยๆ)
    if (rising && selfRevives <= 3) return rising;

    if (self.deadUntil) {
      const accept = document.getElementById('revive-accept'); // เพื่อนชุบมา แต่ตั้งเกมให้ถามก่อน
      if (ready(accept)) { if (due('accept', 1500)) accept.click(); return 'เพื่อนชุบมา กดฟื้น'; }
      if (!depths || !partyWiped()) { run.allDeadAt = 0; return rising || 'ตายอยู่ รอเพื่อนชุบ'; }
      const chest = bossChest();
      if (chest && !chest.locked && !chest.spent && !run.claimedAt) return '⚠️ ตายอยู่ ยังไม่ได้รับของจากหีบ (ยังไม่ออกจากห้อง)';
      run.allDeadAt ||= now;
      if (now - run.allDeadAt < CFG.allDeadLeaveMs) return 'ไม่เหลือใครชุบแล้ว กำลังจะออก';
      leave('ไม่เหลือใครชุบแล้ว');
      return 'ไม่เหลือใครชุบแล้ว ออกจากห้อง';
    }
    run.allDeadAt = 0;

    // ชุบมาก่อนทุกอย่าง
    const reviving = reviveStep(depths);
    if (reviving) return reviving;

    const boss = bossChest();
    // ทั้งสองชั้นทำเหมือนกัน: เดินไปเปิดหีบ รับของ แล้วจึงออก ยังไม่เห็นหีบก็ยังไม่ออก
    const ended = labEnded();
    if (boss && !boss.locked && !boss.short) {
      if (boss.opened || (boss.spent && run.openClickedAt)) {
        run.openedAt ||= now;
        // ออกได้ทางเดียว: กดรับของหีบนี้แล้ว หน้าต่างปิดและไม่เด้งกลับ และเกมยังตอบอยู่หลังกด
        if (!run.claimedAt) {
          return now - run.openedAt < CFG.rewardWaitMs
            ? 'หีบเปิดแล้ว รอรับของ'
            : '⚠️ ยังยืนยันไม่ได้ว่ารับของแล้ว จึงไม่ออกเอง ถ้ารับแล้วให้กดออกเอง';
        }
        if (now - run.claimedAt < CFG.claimConfirmMs || heardAt <= run.claimedAt) return 'กดรับแล้ว กำลังยืนยัน';
        leave('รับของแล้ว');
        return 'รับของแล้ว ออกจากห้อง';
      }
      if (boss.spent) {
        if (!ended) return '⚠️ หีบครบโควตาแล้ว แต่ยังยืนยันไม่ได้ว่าจบดัน จึงไม่ออกเอง';
        leave('หีบครบโควตา');
        return 'หีบครบโควตาแล้ว ไม่มีของให้รับ ออกจากห้อง';
      }
      run.chestSeenAt ||= now;
      if (now - run.chestSeenAt >= CFG.afterBossMs) {
        const open = document.getElementById('depths-chest-open');
        if (ready(open)) { last.open = run.openClickedAt = now; run.claimedAt = 0; run.claims = 0; run.rewardSeenAt = 0; open.click(); return 'กดเปิดหีบ'; }
        const me = position();
        if (!me) return 'รอพิกัดตัวละคร';
        const away = dist(me, boss);
        if (away <= CFG.chestReach && due('space', 1500)) { press('action', 'Space'); return 'กด Space ที่หีบ'; }
        // กด Space แล้วยังไม่ขึ้นหน้าต่าง ก็ขยับเข้าใกล้ต่อ
        walkTo(LAB, { x: boss.x, y: boss.y + 44 }, 'chest'); // หน้าหีบ แตะโดนตัวหีบเกมจะไม่เดิน
        return `เดินไปหีบ (อีก ${Math.round(away / 32)} ช่อง)`;
      }
    }

    // เปลี่ยนตัวตีแล้วทั้งห้องยังไม่คืบหน้า ออกไปเริ่มชั้นเดิมใหม่ มอนสุ่มใหม่ทุกรอบ เฉพาะตอนที่ยังไม่จบดันและหีบยังเปิดไม่ได้
    if (opt.stuckLeave && !ended && (!boss || boss.locked)) {
      let still = stuckMs();
      if (still >= opt.stuckMin * 60000 && !run.stuck.out && !run.stuck.dueled && startDuel(opt, undefined)) still = 0; // ยังไม่ได้ลองเปลี่ยนอาชีพ ลองก่อนออก
      if (still >= opt.stuckMin * 60000 && !run.stuck.out) { run.stuck.out = true; stuckOuts += 1; }
      if (run.stuck.out) {
        leave(`ห้องไม่คืบหน้า ${opt.stuckMin} นาที (ครั้งที่ ${stuckOuts})`);
        return `ห้องไม่คืบหน้า ${opt.stuckMin} นาที ออกไปเริ่มใหม่`;
      }
      if (still >= 60000) return `กำลังตีชั้น ${depths?.floor === 2 ? 2 : 1} · ห้องไม่คืบหน้า ${Math.floor(still / 60000)}/${opt.stuckMin} นาที`;
    }

    // เกมบอกว่าเคลียร์แล้วแต่ยังไม่มีหีบ ปกติคือเพิ่งเคลียร์ห้องหนึ่ง กำลังไปห้องต่อไป หรือหีบกำลังจะโผล่
    if (depths?.phase !== 'cleared' && !ended) run.phaseAt = 0;
    else run.phaseAt ||= now;
    if (run.phaseAt && now - run.phaseAt > CFG.noChestWarnMs) return '⚠️ ยังไม่เห็นหีบท้ายห้อง จึงไม่ออกเอง ถ้าจบแล้วให้กดออกเอง';
    return `กำลังตีชั้น ${depths?.floor === 2 ? 2 : 1}`;
  };

  // ---- แผงของแอป (drawer) ----
  let panel = null;
  const buildPanel = () => ({ host: { isConnected: true } });
  let panelStatus = '';
  const render = (status) => { if (status !== undefined) panelStatus = status; };
  const inGame = () => !!self.id && !!document.getElementById('hud');
  // กำลังคุมตัวละครอยู่ แอปจะหยุดคุม Auto, Save Mode, กลับจุดฟาร์ม, PK, World Boss ของบัญชีนี้ระหว่างนี้
  const busy = () => {
    if (!inGame()) return false;
    const opt = settings();
    const here = area();
    if (here === TOWN) return !!opt.role && !allFull();
    return here === LAB && (!!opt.role || opt.tank || opt.priest || opt.checkAuto || opt.dash || opt.lateLead || opt.hunt.length > 0);
  };
  const LIMITS = {
    wipeLimit: [1, 99, CFG.wipeLimit], stuckMin: [CFG.stuckMinLow, CFG.stuckMinHigh, CFG.stuckMin],
    followDist: [3, 60, CFG.followDist], swapFew: [1, CFG.tankFewerMax, CFG.tankFewer],
    tankStand: [1, CFG.tankStandMax, CFG.tankStand],
  };
  const APP_SWITCHES = ['checkAuto', 'longSwap', 'stuckLeave', ...SWITCHES];
  const snapshot = () => {
    if (!inGame()) return { ready: false };
    const opt = settings();
    return {
      ready: true, id: self.id, name: self.name || '', busy: busy(), opt, status: panelStatus, lastLeave, wipes: wipes.count,
      runs: [runsLeft(1), runsLeft(2)], runsMax: RUNS_MAX, floorNow: floorNow(opt),
      texts: { divine: divine.text, hunt: hunt.text, tank: tank.text, prep: prep.text, follow: opt.role === 'member' && opt.follow ? follow.text : '' },
      jobs: JOBS, baseJobs: BASE_JOBS, swapJobs: swapJobs(), jobNames: Object.fromEntries([...opt.hunt, opt.swapJob, opt.stuckJob].filter(Boolean).map((job) => [job, jobName(job)])),
      limits: LIMITS, squareMs: CFG.tankSquareGoMs, items: PREP.map(({ id, name, max }) => ({ id, name, max })),
    };
  };
  const change = (id, patch) => {
    if (!inGame() || id !== self.id || !patch || typeof patch !== 'object') return false; // เปลี่ยนตัวละครไปแล้ว
    const next = {};
    const has = (name) => Object.hasOwn(patch, name);
    for (const name of APP_SWITCHES) if (typeof patch[name] === 'boolean') next[name] = patch[name];
    for (const [name, [low, high, normal]] of Object.entries(LIMITS)) {
      if (!has(name)) continue;
      const value = patch[name] === '' || patch[name] === null ? NaN : Math.round(Number(patch[name]));
      next[name] = Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : normal;
    }
    if (['', 'leader', 'member'].includes(patch.role)) next.role = patch.role;
    if ([1, 2].includes(patch.floor)) next.floor = patch.floor;
    if (CFG.tankSquareGoMs.includes(patch.squareMs)) next.squareMs = patch.squareMs;
    for (const name of ['swapJob', 'stuckJob']) if (typeof patch[name] === 'string') next[name] = patch[name];
    if (Array.isArray(patch.hunt)) next.hunt = [...new Set(patch.hunt)].filter((job) => JOBS.some(([known]) => known === job));
    if (PREP.some((item) => item.id === patch.refill?.item) && ['low', 'amount'].includes(patch.refill.key) && Number.isFinite(patch.refill.value)) {
      next.refill = settings().refill;
      next.refill[patch.refill.item][patch.refill.key] = patch.refill.value;
    }
    if (!Object.keys(next).length) return false;
    save(next);
    if ('role' in next) { walk = null; if (!next.role) run = newRun(); }
    if ('prepBuy' in next) shop.fails = {}; // ปิดเปิดใหม่ = ให้ลองซื้อใหม่ได้
    if ('hunt' in next) hunt.settled = null;
    if ('swapJob' in next || 'swapFew' in next) { tank.stay = false; tank.swapAt = 0; }
    if ('stuckJob' in next) tank.duelRest = 0;
    return true;
  };

  const step = () => {
    if (!self.id) return 'รอข้อมูลจากเกม (ถ้าอยู่ในเกมแล้ว ให้รีเฟรชหน้า)';
    const opt = settings();
    const here = area();
    if (here === LAB || here === TOWN) {
      if (here === TOWN && lastPlace === LAB) leftLabAt = Date.now();
      if (here === LAB && lastPlace !== LAB) { run = newRun(); atNpc = false; wipes.count = 0; wipes.down = false; }
      lastPlace = here;
    } else if (here && lastPlace === LAB) lastPlace = here; // ออกไปแมพอื่น เข้าแล็บครั้งหน้าต้องนับเป็นรอบใหม่
    if (here === LAB && self.depths && (!bossChest() || bossChest().locked)) run.fought = true;
    stopAutoOutside(here, opt);
    // ครบทั้งสองชั้นแล้วไม่ต้องเตรียมหรือซื้อของ และคืนค่าบอทเดิมก่อนออก
    const finished = here === TOWN && !!opt.role && allFull();
    const settingDivine = divineStep(!!opt.role && !finished);
    focusStep(!!opt.role);
    const preparing = prepStep(here, finished ? { ...opt, prep: false } : opt) || settingDivine;
    if (here === LAB && opt.checkAuto) checkAuto();
    // ไม่ได้เลือกหัวหน้าหรือลูกทีม จะเกิดเองหรือชุบเพื่อนให้อย่างเดียว ไม่ทำขั้นตอนอื่น
    if (here === LAB) { const me = position(); if (me) track(self.id, me.x, me.y); }
    if (!opt.role && here === LAB) { const out = outOfPotion(); if (out) return out; }
    if (!opt.role && opt.priest) {
      if (here !== LAB) return 'รอเข้าห้องแล็บ (ยังไม่เลือกหัวหน้าหรือลูกทีม)';
      const status = selfReviveStep(opt);
      if (status) return status;
      return `เฝ้าดูอยู่ในห้องแล็บ (ยังไม่เลือกหัวหน้าหรือลูกทีม)`;
    }
    if (!opt.role && opt.checkAuto) return here === LAB ? 'เช็ค Auto อยู่ในห้องแล็บ' : 'รอเข้าห้องแล็บ (เช็ค Auto อย่างเดียว)';
    if (!opt.role) return 'ปิดอยู่ เลือกหัวหน้าหรือลูกทีมเพื่อเริ่ม';
    if (here === LAB) return labStep(opt);
    if (here === TOWN) return townStep(opt, preparing);
    return 'ไปยืนที่ Neon Sprawl ข้างดร.เวกาก่อน';
  };
  const tick = () => {
    if (!document.body || !document.getElementById('hud')) return;
    if (!panel || !panel.host.isConnected) panel = buildPanel();
    let status;
    try { status = step(); } catch (error) { status = `ผิดพลาด: ${error.message}`; console.error('[Lab Loop]', error); }
    render(status);
  };
  setInterval(tick, CFG.tickMs);
  setInterval(() => { if (panel) try { huntStep(); } catch (error) { console.error('[Lab Loop]', error); } }, CFG.huntTickMs);

  setInterval(() => { if (panel) try { followStep(); } catch (error) { console.error('[Lab Loop]', error); } }, CFG.followTickMs);
  setInterval(() => { if (panel) try { tankStep(); } catch (error) { releaseKey(); console.error('[Lab Loop]', error); } }, CFG.tankTickMs);
  setInterval(() => { if (panel) try { dashStep(); } catch (error) { console.error('[Lab Loop]', error); } }, CFG.dashTickMs);

  window.__labLoop = { app: { busy, snapshot, change }, state: () => ({ self: { id: self.id, area: self.area, depths: self.depths }, run, walk, position: position() }) };
})();
}

// A mistake in Lab Loop must never keep the app's own page bridge from loading.
const labLoopPageSource = () => `try { (${labLoopPage})(); } catch (error) { console.error('[Lab Loop]', error); }\n`;

module.exports = { labLoopPageSource };
