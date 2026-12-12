/**
 * Reminders, browser notifications, 10-minute snooze, and Web Audio alarm sound.
 */

const SNOOZE_STORAGE_KEY = "sugar_log_snoozes_v1";
const FIRED_STORAGE_KEY = "sugar_log_fired_v1";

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
    // Snooze expired -> fire now!
    return true;
  }

  const [hh, mm] = scheduledHHMM.split(":").map(Number);
  const schedMins = hh * 60 + mm;
  const nowMins = nowDate.getHours() * 60 + nowDate.getMinutes();
  // Fire if within [scheduled, scheduled + 60 min]
  return nowMins >= schedMins && nowMins <= schedMins + 60;
}

export async function showBrowserNotification(title, body, reminderId) {
  if (getNotificationStatus() !== "granted") return false;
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
          data: { reminderId },
          actions: [
            { action: "snooze", title: "Snooze 10 min" },
            { action: "dismiss", title: "OK" }
          ]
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
