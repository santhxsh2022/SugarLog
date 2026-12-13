/**
 * Reminders, browser notifications with actions, 10-min snooze,
 * 15-min missed-dose escalation, smart meal timing, and Web Audio alarm.
 */

const SNOOZE_STORAGE_KEY = "sugar_log_snoozes_v1";
const FIRED_STORAGE_KEY = "sugar_log_fired_v1";
const ESCALATION_STORAGE_KEY = "sugar_log_escalation_v2";
const MILESTONE_DISMISSED_KEY = "sugar_log_milestones_dismissed_v1";
const DAILY_REPORT_REM_KEY = "sugar_log_daily_report_rem_v1";

export function triggerHaptic(pattern = 18) {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore on unsupported devices
  }
}

export function getNotificationStatus() {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  return Notification.permission; // "granted" | "denied" | "default"
}

export async function requestNotificationPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function playAlarmSound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99]; // C5, E5, G5 gentle chime
    const now = ctx.currentTime;
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = now + idx * 0.22;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.38);
    });
    return true;
  } catch {
    return false;
  }
}

function loadMap(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "{}");
  } catch {
    return {};
  }
}

function saveMap(key, map) {
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function snoozeReminder(reminderId, minutes = 10) {
  const snoozes = loadMap(SNOOZE_STORAGE_KEY);
  snoozes[reminderId] = Date.now() + minutes * 60 * 1000;
  saveMap(SNOOZE_STORAGE_KEY, snoozes);
}

export function dismissReminderForToday(reminderId, dateKey) {
  const fired = loadMap(FIRED_STORAGE_KEY);
  fired[reminderId] = dateKey;
  saveMap(FIRED_STORAGE_KEY, fired);
  const snoozes = loadMap(SNOOZE_STORAGE_KEY);
  delete snoozes[reminderId];
  saveMap(SNOOZE_STORAGE_KEY, snoozes);
  const esc = loadMap(ESCALATION_STORAGE_KEY);
  delete esc[reminderId];
  saveMap(ESCALATION_STORAGE_KEY, esc);
}

export function isReminderActiveNow(reminderId, scheduledHHMM, nowDate, dateKey) {
  if (!scheduledHHMM || !/^\d{2}:\d{2}$/.test(scheduledHHMM)) return false;

  const fired = loadMap(FIRED_STORAGE_KEY);
  if (fired[reminderId] === dateKey) return false;

  const snoozes = loadMap(SNOOZE_STORAGE_KEY);
  if (snoozes[reminderId]) {
    if (Date.now() < snoozes[reminderId]) {
      return false; // still snoozed
    }
    return true;
  }

  const [hh, mm] = scheduledHHMM.split(":").map(Number);
  const schedMins = hh * 60 + mm;
  const nowMins = nowDate.getHours() * 60 + nowDate.getMinutes();
  return nowMins >= schedMins && nowMins <= schedMins + 60;
}

/**
 * Missed-dose escalation:
 * - Phase 1 fires at scheduled time (within 60-min window)
 * - Phase 2 repeats 15 minutes after Phase 1 if still not taken/dismissed
 */
export function evaluateEscalationReminder(reminderId, scheduledHHMM, nowDate, dateKey) {
  if (!scheduledHHMM || !/^\d{2}:\d{2}$/.test(scheduledHHMM)) return null;

  const fired = loadMap(FIRED_STORAGE_KEY);
  if (fired[reminderId] === dateKey) return null;

  const snoozes = loadMap(SNOOZE_STORAGE_KEY);
  if (snoozes[reminderId]) {
    if (nowDate.getTime() < snoozes[reminderId]) return null;
    // Snooze expired -> fire
    delete snoozes[reminderId];
    saveMap(SNOOZE_STORAGE_KEY, snoozes);
    return { phase: 1, isEscalation: false };
  }

  const [hh, mm] = scheduledHHMM.split(":").map(Number);
  const schedMins = hh * 60 + mm;
  const nowMins = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (nowMins < schedMins || nowMins > schedMins + 60) return null;

  const esc = loadMap(ESCALATION_STORAGE_KEY);
  const entry = esc[reminderId];
  if (!entry || entry.dateKey !== dateKey) {
    return { phase: 1, isEscalation: false };
  }
  if (entry.phase === 1 && nowDate.getTime() >= entry.firstFiredAt + 15 * 60 * 1000) {
    return { phase: 2, isEscalation: true };
  }
  return null;
}

export function recordEscalationFired(reminderId, dateKey, phase, nowTs = Date.now()) {
  const esc = loadMap(ESCALATION_STORAGE_KEY);
  const existing = esc[reminderId];
  esc[reminderId] = {
    dateKey,
    phase,
    firstFiredAt: existing && existing.dateKey === dateKey ? existing.firstFiredAt : nowTs
  };
  saveMap(ESCALATION_STORAGE_KEY, esc);
}

export function addMinutesToHHMM(hhmm, minutesToAdd) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return "12:00";
  const [hh, mm] = hhmm.split(":").map(Number);
  const total = Math.min(23 * 60 + 59, Math.max(0, hh * 60 + mm + Number(minutesToAdd || 0)));
  const nh = String(Math.floor(total / 60)).padStart(2, "0");
  const nm = String(total % 60).padStart(2, "0");
  return `${nh}:${nm}`;
}

export function subtractMinutesFromHHMM(hhmm, minutesToSubtract = 25) {
  return addMinutesToHHMM(hhmm, -Math.abs(Number(minutesToSubtract || 0)));
}

/**
 * Computes elapsed day count since trackingStartDate (Day 1 = start date itself).
 */
export function getDayCountSinceStart(trackingStartDate = "2026-12-12", nowDate = new Date()) {
  const match = String(trackingStartDate || "2026-12-12").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return 1;
  const startMidnight = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const todayMidnight = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const diffDays = Math.floor((todayMidnight.getTime() - startMidnight.getTime()) / (24 * 60 * 60 * 1000));
  return Math.max(1, diffDays + 1);
}

const MILESTONES = [
  { days: 30, key: "30d", mode: "30d", label: "🎉 1-Month Report Ready — Tap to View" },
  { days: 15, key: "15d", mode: "15d", label: "🎉 15-Day Report Ready — Tap to View" },
  { days: 7, key: "7d", mode: "7d", label: "🎉 7-Day Report Ready — Tap to View" }
];

export function getActiveMilestone(dayCount) {
  const dismissed = loadMap(MILESTONE_DISMISSED_KEY);
  for (const m of MILESTONES) {
    if (dayCount >= m.days && !dismissed[m.key]) {
      return m;
    }
  }
  return null;
}

export function dismissMilestone(milestoneKey) {
  const dismissed = loadMap(MILESTONE_DISMISSED_KEY);
  dismissed[milestoneKey] = true;
  saveMap(MILESTONE_DISMISSED_KEY, dismissed);
}

/**
 * Ephemeral 5:00 PM Daily Report reminder (stored in localStorage only, never in DB).
 */
export function shouldShowDailyReportReminder(nowDate = new Date(), todayKey = "") {
  if (nowDate.getHours() < 17) return false;
  const state = loadMap(DAILY_REPORT_REM_KEY);
  if (state.dismissedDate === todayKey) return false;
  if (state.snoozeUntil && nowDate.getTime() < state.snoozeUntil) return false;
  return true;
}

export function dismissDailyReportReminder(todayKey) {
  saveMap(DAILY_REPORT_REM_KEY, { dismissedDate: todayKey });
}

export function snoozeDailyReportReminder(minutes = 30, nowTs = Date.now()) {
  const state = loadMap(DAILY_REPORT_REM_KEY);
  saveMap(DAILY_REPORT_REM_KEY, {
    ...state,
    snoozeUntil: nowTs + minutes * 60 * 1000
  });
}

export function getEffectiveSugarReminderTimes(settings, mealPromptsToday = []) {
  const base = settings?.sugarReminderTimes || {};
  const result = {
    fasting: base.fasting || "07:30",
    afterBreakfast: base.afterBreakfast || "10:30",
    afterLunchDinner: base.afterLunchDinner || "15:00",
    bedtime: base.bedtime || "22:00"
  };

  const bf = mealPromptsToday.find((p) => p.mealType === "Breakfast");
  if (bf) {
    if (bf.status === "skipped") result.afterBreakfast = null;
    else if (bf.status === "eaten" && bf.checkSugarAt) result.afterBreakfast = bf.checkSugarAt;
  }

  const lunch = mealPromptsToday.find((p) => p.mealType === "Lunch");
  const dinner = mealPromptsToday.find((p) => p.mealType === "Dinner");
  if (dinner && dinner.status === "eaten" && dinner.checkSugarAt) {
    result.afterLunchDinner = dinner.checkSugarAt;
  } else if (lunch && lunch.status === "eaten" && lunch.checkSugarAt) {
    result.afterLunchDinner = lunch.checkSugarAt;
  } else if (lunch?.status === "skipped" && dinner?.status === "skipped") {
    result.afterLunchDinner = null;
  }

  return result;
}

export async function showBrowserNotification(title, body, reminderId, meta = {}) {
  if (getNotificationStatus() !== "granted") return false;
  const actions =
    meta.kind === "medicine"
      ? [
          { action: "taken", title: "Taken" },
          { action: "snooze", title: "Snooze 10 min" },
          { action: "missed", title: "Missed" }
        ]
      : [
          { action: "snooze", title: "Snooze 10 min" },
          { action: "dismiss", title: "OK" }
        ];

  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(title, {
          body,
          icon: "./icons/icon-192.png",
          badge: "./icons/icon-192.png",
          tag: reminderId,
          renotify: true,
          data: { reminderId, ...meta },
          actions
        });
        return true;
      }
    }
    new Notification(title, { body, icon: "./icons/icon-192.png", tag: reminderId });
    return true;
  } catch {
    return false;
  }
}
