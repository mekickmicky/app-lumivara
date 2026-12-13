const ROTATION_PHASES = Object.freeze({
  IDLE: 'IDLE',
  CHECK_AREA: 'CHECK_AREA',
  CHECK_CHANNEL: 'CHECK_CHANNEL',
  RECOVER_SP: 'RECOVER_SP',
  WAIT_IMMUNITY_WINDOW: 'WAIT_IMMUNITY_WINDOW',
  STAND_BEFORE_BUFF: 'STAND_BEFORE_BUFF',
  CAST_FIRST_BUFF: 'CAST_FIRST_BUFF',
  SWITCH_CLASS: 'SWITCH_CLASS',
  WAIT_TARGET_CLASS: 'WAIT_TARGET_CLASS',
  CAST_SECOND_BUFF: 'CAST_SECOND_BUFF',
  OPEN_SELECTOR: 'OPEN_SELECTOR',
  WAIT_SELECTOR_COOLDOWN: 'WAIT_SELECTOR_COOLDOWN',
  LOGIN_SLOT: 'LOGIN_SLOT',
  WAIT_GAME_READY: 'WAIT_GAME_READY',
  WAIT_POST_LOGIN_IMMUNITY: 'WAIT_POST_LOGIN_IMMUNITY',
  ERROR: 'ERROR',
});

const ROTATION_CLASS_IDS = Object.freeze({ priest: 'acolyte', merchant: 'merchant' });
const ROTATION_SKILL_IDS = Object.freeze({ priest: 'blessing', merchant: 'overthrust' });
const ROTATION_SP_COSTS = Object.freeze({ priest: 68, merchant: 75 });
const ROTATION_SP_PER_CYCLE = 143;
const ROTATION_SELECTOR_WAIT_MS = 25_000;
const ROTATION_POST_LOGIN_IMMUNITY_WAIT_MS = 25_000;
const ROTATION_CYCLE_INTERVAL_MS = 50_000;
const ROTATION_CLASS_ACTION_DELAY_MS = 50;
const ROTATION_PRIEST_SKILL_DELAY_MS = 700;
const ROTATION_STAND_SETTLE_MS = 2_000;

const ROTATION_COOLDOWN_WAIT_MS = 3_000;
const ROTATION_COOLDOWN_CLEAR_WAIT_MS = 30_000;
const ROTATION_CLASS_WAIT_MS = 5_000;
const ROTATION_GAME_READY_WAIT_MS = 30_000;
const ROTATION_SURFACE_WAIT_MS = 30_000;
const ROTATION_SELECTOR_SURFACE_WAIT_MS = 15_000;
const ROTATION_RECOVERY_DELAY_MS = 2_000;

function assertFunction(deps, name) {
  if (typeof deps[name] !== 'function') throw new TypeError(`Missing rotation dependency: ${name}`);
}

function defaultNow() {
  return Date.now();
}

function permanentError(message) {
  const error = new Error(message);
  error.retryable = false;
  return error;
}

/** Coordinates one buff/class/character cycle and owns its retry state. */
function createBuffCharacterRotationController(deps) {
  [
    'readCurrentClass',
    'readSkillCooldown',
    'sendSkillPacket',
    'sendClassPacket',
    'openCharacterSelector',
    'hasCharacterSlots',
    'doubleClickCharacterSlot',
    'isGameReady',
    'setAutomationControlsState',
  ].forEach((name) => assertFunction(deps, name));

  const sleep = deps.sleep || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const now = deps.now || defaultNow;
  const waitFor = deps.waitFor || (async (predicate, timeoutMilliseconds = 15_000, intervalMilliseconds = 50) => {
    const deadline = now() + timeoutMilliseconds;
    while (now() < deadline) {
      if (await predicate()) return true;
      await sleep(intervalMilliseconds);
    }
    return Boolean(await predicate());
  });
  const persist = deps.persist || (async () => {});
  const report = deps.report || (() => {});
  const logAction = deps.logAction || (async () => {});
  const recoverOnError = deps.recoverOnError !== false;
  const getClassId = deps.getClassId || ((className) => /cleric|priest|พระ/i.test(String(className || ''))
    ? 'priest'
    : 'merchant');
  const isTargetClass = deps.isTargetClass || ((className, target) => getClassId(className) === target);

  let config = { enabled: false, characterIndex: 0, sitAfterLogin: false };
  let phase = ROTATION_PHASES.IDLE;
  let generation = 0;
  let nextActionAt = null;
  let lastError = null;
  let sessionPostLogin = false;
  let sessionImmunityDeadline = null;
  let sessionCycleDeadline = null;

  function active(token) {
    return token === generation && config.enabled === true;
  }

  async function savePhase(nextPhase, actionAt = null, error = null) {
    phase = nextPhase;
    nextActionAt = actionAt;
    lastError = error;
    await persist({
      enabled: config.enabled === true,
      characterRotationEnabled: true,
      characterIndex: config.characterIndex,
      phase,
      nextActionAt,
      postLogin: sessionPostLogin,
      immunityDeadline: sessionImmunityDeadline,
      cycleDeadlineAt: sessionCycleDeadline,
      error: lastError,
    });
    report({ phase, nextActionAt, error: lastError });
  }

  async function waitUntil(token, deadline, nextPhase) {
    const endAt = Number.isFinite(Number(deadline)) ? Number(deadline) : now();
    await savePhase(nextPhase, endAt);
    while (active(token) && now() < endAt) {
      await sleep(Math.min(250, endAt - now()));
    }
    return active(token);
  }

  async function setControlsAndVerify(token, desired) {
    await deps.setAutomationControlsState(desired);
    if (typeof deps.readAutomationControlsState !== 'function') return;
    const verified = await waitFor(
      async () => {
        const state = await deps.readAutomationControlsState();
        return state?.auto === desired.auto && state?.lock === desired.lock;
      },
      3_000,
      50,
    );
    if (!active(token) || !verified) throw new Error('Auto/Lock state verification failed');
  }

  async function castBuffPacket(token, skill, className) {
    let attempts = 0;
    let sent = false;
    for (let attempt = 1; attempt <= 3 && active(token); attempt += 1) {
      attempts = attempt;
      if (await deps.sendSkillPacket({ type: 'skill', skill }) === true) {
        sent = true;
        break;
      }
      await sleep(250);
    }
    await logAction(`ส่งสกิล ${skill}`, sent ? 'ส่งแล้ว' : 'ไม่สำเร็จ', attempts);
    if (!sent) throw new Error(`Buff packet rejected after ${attempts} attempt(s): ${skill}`);

    const confirmed = await waitFor(
      async () => Boolean(await deps.readSkillCooldown()),
      ROTATION_COOLDOWN_WAIT_MS,
      50,
    );
    if (!active(token) || !confirmed) throw new Error(`Buff cooldown not observed: ${skill}`);

    if (className === 'priest' && skill === ROTATION_SKILL_IDS.priest) {
      await sleep(ROTATION_PRIEST_SKILL_DELAY_MS);
      if (!active(token)) return;
      let holyguardAttempts = 0;
      let holyguardSent = false;
      for (let attempt = 1; attempt <= 3 && active(token); attempt += 1) {
        holyguardAttempts = attempt;
        if (await deps.sendSkillPacket({ type: 'skill', skill: 'holyguard' }) === true) {
          holyguardSent = true;
          break;
        }
        await sleep(250);
      }
      await logAction('ส่งสกิล HolyGuard', holyguardSent ? 'ส่งแล้ว' : 'ไม่สำเร็จ', holyguardAttempts);
      if (!holyguardSent) throw new Error('Buff packet rejected after retry: holyguard');
    }
  }

  async function castBuffAndConfirm(token, className, buffPhase) {
    const skill = ROTATION_SKILL_IDS[className];
    if (!skill) throw permanentError(`Unsupported buff class: ${className}`);
    if (buffPhase === ROTATION_PHASES.CAST_FIRST_BUFF) {
      await setControlsAndVerify(token, { auto: true, lock: false });
    }
    await savePhase(buffPhase);
    await logAction(`บัพอาชีพ ${className}`, 'เริ่ม');
    const cooldownCleared = await waitFor(
      async () => {
        const cooldown = String(await deps.readSkillCooldown() || '').replace(/\s+/g, '').toLowerCase();
        return !cooldown || /^(?:0+(?:\.0+)?s?|00:00)$/.test(cooldown);
      },
      ROTATION_COOLDOWN_CLEAR_WAIT_MS,
      50,
    );
    if (!active(token) || !cooldownCleared) throw new Error(`Buff cooldown did not clear: ${skill}`);
    await castBuffPacket(token, skill, className);
    await logAction(`บัพอาชีพ ${className}`, 'ยืนยัน cooldown แล้ว');
  }

  async function sendClassWithRetry(token, classId) {
    let attempts = 0;
    for (let attempt = 1; attempt <= 3 && active(token); attempt += 1) {
      attempts = attempt;
      if (await deps.sendClassPacket({ type: 'changeClass', classId }) === true) {
        await logAction(`สลับอาชีพเป็น ${classId}`, 'ส่ง packet แล้ว', attempts);
        return true;
      }
      await sleep(250);
    }
    await logAction(`สลับอาชีพเป็น ${classId}`, 'ไม่สำเร็จ', attempts);
    return false;
  }

  async function prepareCharacter(token, { postLogin, immunityDeadline }) {
    if (typeof deps.waitForBuffArea === 'function') {
      await savePhase(ROTATION_PHASES.CHECK_AREA);
      await logAction('ตรวจพื้นที่', 'เริ่ม');
      const atArea = await deps.waitForBuffArea(token);
      if (!active(token)) return false;
      if (atArea !== true) throw new Error('ตรวจพื้นที่ฟาร์มไม่ผ่าน');
      await logAction('ตรวจพื้นที่', 'พร้อม');
    }

    if (typeof deps.ensureBuffChannel === 'function') {
      await savePhase(ROTATION_PHASES.CHECK_CHANNEL);
      await logAction('ตรวจ Channel', 'เริ่ม');
      const onChannel = await deps.ensureBuffChannel(token);
      if (!active(token)) return false;
      if (onChannel !== true) throw new Error('ตรวจ/ย้าย Channel ไม่สำเร็จ');
      await logAction('ตรวจ Channel', 'พร้อม');
    }

    if (postLogin && config.sitAfterLogin && typeof deps.recoverSpForRotation === 'function') {
      await savePhase(ROTATION_PHASES.RECOVER_SP);
      await logAction('นั่งพักฟื้น SP', 'เริ่ม');
      if (!await deps.recoverSpForRotation(ROTATION_SP_PER_CYCLE, true)) {
        throw new Error('นั่งพักแล้ว SP ยังไม่พอสำหรับบัพครบหนึ่งรอบ');
      }
      await logAction('นั่งพักฟื้น SP', 'ครบแล้ว');
    } else if (typeof deps.checkSpForRotation === 'function'
      && !await deps.checkSpForRotation(ROTATION_SP_PER_CYCLE)) {
      throw new Error('SP ไม่พอสำหรับบัพครบหนึ่งรอบ');
    }

    if (postLogin && config.sitAfterLogin) {
      const standAt = Math.max(now(), Number(immunityDeadline || now()) - ROTATION_STAND_SETTLE_MS);
      if (!await waitUntil(token, standAt, ROTATION_PHASES.WAIT_IMMUNITY_WINDOW)) return false;
    } else if (postLogin && Number.isFinite(Number(immunityDeadline))) {
      if (!await waitUntil(token, Number(immunityDeadline), ROTATION_PHASES.WAIT_IMMUNITY_WINDOW)) return false;
    }

    if (typeof deps.standAfterSpRecovery === 'function') {
      await savePhase(ROTATION_PHASES.STAND_BEFORE_BUFF);
      const stood = await deps.standAfterSpRecovery();
      if (stood !== true) throw new Error('ลุกจากนั่งไม่สำเร็จ');
      if (postLogin && config.sitAfterLogin) {
        await logAction('ลุกก่อนบัพ', 'รอ 2 วินาที');
        await sleep(ROTATION_STAND_SETTLE_MS);
      }
    } else if (postLogin && Number.isFinite(Number(immunityDeadline))) {
      if (!await waitUntil(token, Number(immunityDeadline), ROTATION_PHASES.WAIT_IMMUNITY_WINDOW)) return false;
    }

    if (!active(token)) return false;
    await setControlsAndVerify(token, { auto: true, lock: false });
    return true;
  }

  async function runFromCurrentClass(token, options = {}) {
    if (!active(token)) return null;
    if (!await prepareCharacter(token, options)) return null;
    const currentClass = await deps.readCurrentClass();
    if (!currentClass) throw new Error('Current class unavailable');
    const current = getClassId(currentClass);
    if (!ROTATION_SKILL_IDS[current]) throw permanentError(`Unsupported current class: ${currentClass}`);
    const target = current === 'priest' ? 'merchant' : 'priest';

    sessionCycleDeadline = now() + ROTATION_CYCLE_INTERVAL_MS;
    sessionImmunityDeadline = sessionCycleDeadline;
    await castBuffAndConfirm(token, current, ROTATION_PHASES.CAST_FIRST_BUFF);
    await sleep(ROTATION_CLASS_ACTION_DELAY_MS);
    if (!active(token)) return null;
    await savePhase(ROTATION_PHASES.SWITCH_CLASS);
    if (!await sendClassWithRetry(token, ROTATION_CLASS_IDS[target])) {
      throw new Error(`Class packet rejected: ${ROTATION_CLASS_IDS[target]}`);
    }
    await savePhase(ROTATION_PHASES.WAIT_TARGET_CLASS);
    const changed = await waitFor(
      async () => isTargetClass(await deps.readCurrentClass(), target),
      ROTATION_CLASS_WAIT_MS,
      50,
    );
    if (!active(token) || !changed) throw new Error(`Target class did not converge: ${target}`);
    await sleep(ROTATION_CLASS_ACTION_DELAY_MS);
    if (!active(token)) return null;
    await castBuffAndConfirm(token, target, ROTATION_PHASES.CAST_SECOND_BUFF);

    await savePhase(ROTATION_PHASES.OPEN_SELECTOR);
    if (await deps.openCharacterSelector() !== true) throw new Error('Character selector did not open');
    await logAction('เปิดหน้าเลือกตัวละคร', 'สำเร็จ');
    const slotsReady = await waitFor(() => deps.hasCharacterSlots(config.characterIndex), ROTATION_SELECTOR_SURFACE_WAIT_MS, 50);
    if (!active(token) || !slotsReady) throw new Error('Character slots unavailable');
    // Start the explicit 25-second selector gate once the selected character
    // surface is actually available, matching finishCharacterRotationCycle.
    const selectorDeadline = now() + ROTATION_SELECTOR_WAIT_MS;
    await savePhase(ROTATION_PHASES.WAIT_SELECTOR_COOLDOWN, selectorDeadline);
    return selectorDeadline;
  }

  async function runSession(token) {
    let resumePhase = config.resumePhase;
    let resumeNextActionAt = config.resumeNextActionAt;
    let postLogin = config.resumePostLogin === true;
    let immunityDeadline = Number.isFinite(Number(config.resumeImmunityDeadline))
      ? Number(config.resumeImmunityDeadline) : null;
    sessionCycleDeadline = Number.isFinite(Number(config.resumeCycleDeadlineAt))
      ? Number(config.resumeCycleDeadlineAt) : null;
    if (sessionCycleDeadline !== null) immunityDeadline = sessionCycleDeadline;
    sessionPostLogin = postLogin;
    sessionImmunityDeadline = immunityDeadline;
    let selectorDeadline = null;

    while (active(token)) {
      try {
        const selectorResume = [ROTATION_PHASES.OPEN_SELECTOR, ROTATION_PHASES.WAIT_SELECTOR_COOLDOWN, ROTATION_PHASES.LOGIN_SLOT].includes(resumePhase);
        const surfaceReady = await waitFor(
          async () => (await deps.hasCharacterSlots(config.characterIndex)) || (await deps.isGameReady()),
          selectorResume ? ROTATION_SELECTOR_SURFACE_WAIT_MS : ROTATION_SURFACE_WAIT_MS,
          50,
        );
        if (!active(token)) return;
        if (!surfaceReady) {
          if (selectorResume) throw new Error(`character-slot-${config.characterIndex + 1}-unavailable-or-selector-not-ready`);
          throw new Error('Selector/game UI did not become ready');
        }

        if (!(await deps.hasCharacterSlots(config.characterIndex)) && resumePhase === ROTATION_PHASES.OPEN_SELECTOR) {
          if (await deps.openCharacterSelector() !== true) throw new Error('Character selector did not open after page reload');
          const slotsReady = await waitFor(() => deps.hasCharacterSlots(config.characterIndex), ROTATION_SELECTOR_SURFACE_WAIT_MS, 50);
          if (!active(token) || !slotsReady) throw new Error('Character slots unavailable after page reload');
          selectorDeadline = now() + ROTATION_SELECTOR_WAIT_MS;
          await savePhase(ROTATION_PHASES.WAIT_SELECTOR_COOLDOWN, selectorDeadline);
          resumePhase = ROTATION_PHASES.WAIT_SELECTOR_COOLDOWN;
          resumeNextActionAt = selectorDeadline;
        }

        if (await deps.hasCharacterSlots(config.characterIndex)) {
          if (selectorDeadline === null) {
            selectorDeadline = resumePhase === ROTATION_PHASES.WAIT_SELECTOR_COOLDOWN
              || resumePhase === ROTATION_PHASES.LOGIN_SLOT
              ? Number(resumeNextActionAt || now())
              : now() + ROTATION_SELECTOR_WAIT_MS;
            resumePhase = null;
            resumeNextActionAt = null;
          }
          if (!await waitUntil(token, selectorDeadline, ROTATION_PHASES.WAIT_SELECTOR_COOLDOWN)) return;
          await savePhase(ROTATION_PHASES.LOGIN_SLOT, selectorDeadline);
          const clicked = await deps.doubleClickCharacterSlot(config.characterIndex);
          if (clicked === false) throw new Error(`ไม่สามารถเลือกตัวละครช่อง ${config.characterIndex + 1}`);
          await logAction(`เข้า Character Slot ${config.characterIndex + 1}`, 'คลิกแล้ว');
          await savePhase(ROTATION_PHASES.WAIT_GAME_READY);
          const ready = await waitFor(() => deps.isGameReady(), ROTATION_GAME_READY_WAIT_MS, 50);
          if (!active(token)) return;
          if (!ready) throw new Error('Game did not become ready after character login');
          postLogin = true;
          immunityDeadline = sessionCycleDeadline ?? now();
          sessionPostLogin = postLogin;
          sessionImmunityDeadline = immunityDeadline;
          selectorDeadline = null;
          resumePhase = null;
          await savePhase(ROTATION_PHASES.WAIT_POST_LOGIN_IMMUNITY, immunityDeadline);
          await logAction('เข้าเกมพร้อม', 'รอถึงกำหนดรอบบัพ 50 วินาที');
        } else {
          if (resumePhase === ROTATION_PHASES.WAIT_POST_LOGIN_IMMUNITY
            || resumePhase === ROTATION_PHASES.WAIT_GAME_READY
            || config.resumePostLogin === true) {
            postLogin = true;
            immunityDeadline = resumePhase === ROTATION_PHASES.WAIT_POST_LOGIN_IMMUNITY
              ? Number(resumeNextActionAt || config.resumeImmunityDeadline || (now() + ROTATION_POST_LOGIN_IMMUNITY_WAIT_MS))
              : (Number(config.resumeImmunityDeadline) || now() + ROTATION_POST_LOGIN_IMMUNITY_WAIT_MS);
            sessionPostLogin = postLogin;
            sessionImmunityDeadline = immunityDeadline;
          } else if (resumePhase === ROTATION_PHASES.WAIT_SELECTOR_COOLDOWN) {
            // The game UI returned without selector slots; treat this as a new in-game session.
            postLogin = true;
            immunityDeadline = sessionCycleDeadline
              ?? (Number.isFinite(Number(config.resumeImmunityDeadline))
                ? Number(config.resumeImmunityDeadline) : now());
            sessionPostLogin = postLogin;
            sessionImmunityDeadline = immunityDeadline;
          }
          resumePhase = null;
          resumeNextActionAt = null;
        }

        const nextSelectorDeadline = await runFromCurrentClass(token, { postLogin, immunityDeadline });
        if (!active(token)) return;
        if (!nextSelectorDeadline) throw new Error('Buff cycle stopped before opening the character selector');
        selectorDeadline = nextSelectorDeadline;
        postLogin = false;
        immunityDeadline = null;
        sessionPostLogin = false;
        sessionImmunityDeadline = null;
        resumePhase = null;
        resumeNextActionAt = null;
      } catch (error) {
        if (!active(token)) return;
        const message = String(error?.message || error);
        if (typeof deps.logError === 'function') {
          await deps.logError({ phase, message, stack: error?.stack || '' });
        }
        await logAction(`รอบบัพ · ${phase}`, message);
        await savePhase(error?.retryable === false ? ROTATION_PHASES.ERROR : phase, null, message);
        if (!recoverOnError || error?.retryable === false) throw error;
        if ([ROTATION_PHASES.OPEN_SELECTOR, ROTATION_PHASES.WAIT_SELECTOR_COOLDOWN, ROTATION_PHASES.LOGIN_SLOT].includes(phase)) {
          resumePhase = phase;
          resumeNextActionAt = selectorDeadline;
        }
        await sleep(ROTATION_RECOVERY_DELAY_MS);
        // Preserve the remaining selector/immunity deadline and retry from the live surface.
      }
    }
  }

  return {
    async start(nextConfig = {}) {
      generation += 1;
      config = {
        ...config,
        ...nextConfig,
        enabled: nextConfig.enabled === true,
        characterIndex: Number(nextConfig.characterIndex || 0),
        sitAfterLogin: nextConfig.sitAfterLogin === true,
        resumeCycleDeadlineAt: nextConfig.resumeCycleDeadlineAt,
      };
      if (!config.enabled) {
        await savePhase(ROTATION_PHASES.IDLE, null);
        return;
      }
      const token = generation;
      await runSession(token);
    },
    async stop() {
      generation += 1;
      config = { ...config, enabled: false };
      await savePhase(ROTATION_PHASES.IDLE, null);
    },
    snapshot() {
      return { phase, generation, nextActionAt, lastError, config: { ...config } };
    },
  };
}

module.exports = { createBuffCharacterRotationController, ROTATION_PHASES, ROTATION_CLASS_IDS, ROTATION_SKILL_IDS, ROTATION_SP_PER_CYCLE, ROTATION_CYCLE_INTERVAL_MS, ROTATION_SELECTOR_WAIT_MS };
