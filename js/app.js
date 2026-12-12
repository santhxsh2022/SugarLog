import {
  getAll,
  getByDate,
  putItem,
  deleteItem,
  replaceStoreItems,
  putLocalSettings,
  registerCloudHooks,
  getSettings,
  saveSettings,
  exportAllData,
  importAllData,
  evaluateSugarStatus,
  requestPersistentStorage,
  uid
} from "./db.js";
import { isAdminUnlocked, setAdminUnlocked, verifyAdminPin } from "./adminLock.js";
import {
  initCloudSync,
  signInFamily,
  signOutFamily,
  pushItemToCloud,
  deleteItemFromCloud,
  pushSettingsToCloud,
  uploadLocalDataToCloud,
  saveDevicePrefs
} from "./cloudSync.js";
import { AVAILABLE_LANGUAGES, setLanguage, t } from "./i18n.js";
import {
  buildDailyReportText,
  buildWeeklyReportText,
  buildWhatsAppUrl,
  buildMailtoUrl,
  formatReadableDate
} from "./reportTemplate.js";
import { generateReportPdfBlob } from "./pdf.js";
import { renderSugarChartSvg, renderSugarGaugeSvg } from "./chart.js";
import {
  getNotificationStatus,
  requestNotificationPermission,
  playAlarmSound,
  snoozeReminder,
  dismissReminderForToday,
  evaluateEscalationReminder,
  recordEscalationFired,
  addMinutesToHHMM,
  getEffectiveSugarReminderTimes,
  showBrowserNotification,
  triggerHaptic
} from "./reminders.js";
import { createSwUpdateController } from "./swUpdate.js";
import {
  MEAL_CATEGORIES,
  EXAMPLE_MEDICINES_JSON,
  normalizeMedicine,
  groupDosesByMeal,
  getActiveMealPeriod,
  getDefaultTimeForMeal,
  parseMedicinesJson
} from "./medicines.js";

const SUGAR_SLOTS = [
  { key: "fasting", labelKey: "slotFasting" },
  { key: "afterBreakfast", labelKey: "slotAfterBreakfast" },
  { key: "afterLunchDinner", labelKey: "slotAfterLunchDinner" },
  { key: "bedtime", labelKey: "slotBedtime" }
];

const MEAL_CHECK_LIST = ["Breakfast", "Lunch", "Dinner"];

let appSettings = null;
let editingSugarId = null;
let pendingFoodPhotoDataUrl = "";
let historyDaysRange = 7;
let reportMode = "daily"; // "daily" | "weekly"
let activeReminder = null; // { id, kind, title, body, dateKey, medicineId, doseIndex, scheduledTime }
let activeMealPrompt = null; // { mealType, dateKey, remId }
let activeMealMedsContext = null; // { mealKey, dateKey }
let swUpdater = null;
let currentScreen = "home";
let pendingPinCallback = null;

// ---- Date / Time Helpers ----
export function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getLocalDateTimeInputValue(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getLocalTimeInputValue(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function autoSelectSugarSlot(date = new Date()) {
  const mins = date.getHours() * 60 + date.getMinutes();
  if (mins >= 240 && mins < 570) return "fasting";
  if (mins >= 570 && mins < 780) return "afterBreakfast";
  if (mins >= 780 && mins < 1260) return "afterLunchDinner";
  return "bedtime";
}

function getGreetingText(patientName) {
  const hr = new Date().getHours();
  const base = hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening";
  const name = (patientName || "").trim();
  return name ? `${base}, ${name}` : base;
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2600);
}

function showSuccessAnimation(label = "Saved") {
  triggerHaptic([15, 30, 15]);
  const overlay = document.getElementById("success-overlay");
  document.getElementById("success-overlay-text").textContent = label;
  overlay.classList.add("show");
  setTimeout(() => overlay.classList.remove("show"), 950);
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ---- Full-Screen Mode Helper ----
function updateFullscreenButtons() {
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  const headerBtn = document.getElementById("btn-fullscreen");
  if (headerBtn) {
    headerBtn.textContent = isFs ? "⤢ Exit" : "⛶ Full";
  }
  const settingsBtn = document.getElementById("btn-settings-fullscreen");
  if (settingsBtn) {
    settingsBtn.textContent = isFs ? "Exit Full Screen" : "Full Screen Mode";
  }
}

async function toggleFullscreen() {
  triggerHaptic(12);
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  try {
    if (isFs) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
    } else {
      const el = document.documentElement;
      if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
      else {
        showToast("On iPhone/iPad: tap Share → Add to Home Screen for full screen.");
        return;
      }
    }
  } catch {
    showToast("Full screen not allowed here. Add to Home Screen for full screen.");
  }
  updateFullscreenButtons();
}

// ---- Navigation ----
function showScreen(screenName) {
  currentScreen = screenName;
  triggerHaptic(10);
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  const target = document.getElementById(`screen-${screenName}`);
  if (target) target.classList.add("active");

  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.screen === screenName);
  });

  const vp = document.getElementById("app-viewport");
  if (vp) vp.scrollTop = 0;

  if (screenName === "home") renderHome();
  if (screenName === "food") renderFoodScreen();
  if (screenName === "medicines") renderMedicinesScreen();
  if (screenName === "history") renderHistoryScreen();
  if (screenName === "report") renderReportScreen();
  if (screenName === "settings") renderSettingsScreen();
}

// ---- Persistent Due-Now Banner ----
async function refreshDueNowBanner() {
  const todayKey = getLocalDateKey();
  const [medicines, medLogs] = await Promise.all([
    getAll("medicines"),
    getByDate("medicineLogs", todayKey)
  ]);
  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();

  const dueNames = [];
  for (const med of medicines) {
    (med.times || []).forEach((timeStr, idx) => {
      const log = medLogs.find((l) => l.medicineId === med.id && l.doseIndex === idx);
      if (log) return;
      const [hh, mm] = (timeStr || "00:00").split(":").map(Number);
      const schedMins = hh * 60 + mm;
      if (nowMins >= schedMins - 15 && nowMins <= schedMins + 60) {
        dueNames.push(`${med.name} (${med.dose})`);
      }
    });
  }

  const banner = document.getElementById("due-now-banner");
  if (dueNames.length > 0) {
    document.getElementById("due-now-text").textContent = `Due now: ${dueNames.join(", ")}`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

// ---- Weekly Backup Banner ----
async function refreshWeeklyBackupBanner() {
  const banner = document.getElementById("backup-weekly-banner");
  const last = appSettings.lastBackupAt ? new Date(appSettings.lastBackupAt).getTime() : 0;
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  let shouldShow = false;

  if (last && Date.now() - last > sevenDaysMs) {
    shouldShow = true;
  } else if (!last) {
    const sugarLogs = await getAll("sugarLogs");
    if (sugarLogs.length > 0) {
      const oldest = sugarLogs
        .map((s) => new Date(s.createdAt || s.dateKey).getTime())
        .filter((n) => !Number.isNaN(n))
        .sort((a, b) => a - b)[0];
      if (oldest && Date.now() - oldest > sevenDaysMs) {
        shouldShow = true;
      }
    }
  }
  banner.classList.toggle("hidden", !shouldShow);
}

// ---- Screen 1: Home (Today) ----
async function renderHome() {
  const todayKey = getLocalDateKey();
  const [sugarLogs, medicines, medLogs] = await Promise.all([
    getByDate("sugarLogs", todayKey),
    getAll("medicines"),
    getByDate("medicineLogs", todayKey)
  ]);

  document.getElementById("home-greeting").textContent = getGreetingText(appSettings.patientName);

  const ranges = appSettings.ranges;
  const hasAnyRange =
    ranges.redLow !== null || ranges.greenMin !== null || ranges.greenMax !== null || ranges.redHigh !== null;
  const rangesBanner = document.getElementById("home-ranges-banner");
  rangesBanner.textContent = t("rangesNotSetBanner");
  rangesBanner.classList.toggle("hidden", hasAnyRange);

  let hasRedToday = false;
  let readingsDone = 0;
  const slotsContainer = document.getElementById("home-sugar-slots");
  slotsContainer.innerHTML = "";

  for (const slot of SUGAR_SLOTS) {
    const entries = sugarLogs
      .filter((l) => l.slot === slot.key)
      .sort((a, b) => (b.dateTime || "").localeCompare(a.dateTime || ""));
    const latest = entries[0];

    const card = document.createElement("div");
    card.className = "slot-card card-interactive";

    if (latest) {
      readingsDone += 1;
      const status = evaluateSugarStatus(Number(latest.value), ranges);
      if (status !== "neutral") card.classList.add(`status-${status}`);
      if (status === "red") hasRedToday = true;
      const timePart = latest.dateTime ? latest.dateTime.slice(11, 16) : "";
      card.innerHTML = `
        <div class="slot-info">
          <div class="slot-name">${escapeHtml(t(slot.labelKey))}</div>
          <div class="slot-reading">${escapeHtml(latest.value)} <span style="font-size:17px;font-weight:700;">mg/dL</span></div>
          <div class="slot-time">${escapeHtml(timePart)}${latest.note ? ` · ${escapeHtml(latest.note)}` : ""}</div>
        </div>
        <button class="btn btn-secondary btn-sm" type="button">${escapeHtml(t("editBtn"))}</button>
      `;
      card.querySelector("button").addEventListener("click", () => openAddSugarScreen(slot.key, latest));
    } else {
      card.innerHTML = `
        <div class="slot-info">
          <div class="slot-name">${escapeHtml(t(slot.labelKey))}</div>
          <div class="muted">-- mg/dL</div>
        </div>
        <button class="btn btn-primary btn-sm" type="button">${escapeHtml(t("addBtn"))}</button>
      `;
      card.querySelector("button").addEventListener("click", () => openAddSugarScreen(slot.key, null));
    }
    slotsContainer.appendChild(card);
  }

  const redAlert = document.getElementById("home-red-alert");
  redAlert.textContent = t("contactDoctorAlert");
  redAlert.classList.toggle("hidden", !hasRedToday);

  // Meal-categorized medicines checklist (Breakfast, Lunch, Dinner, Bedtime)
  const medsListEl = document.getElementById("home-meds-list");
  medsListEl.innerHTML = "";

  const now = new Date();
  const mealGroups = groupDosesByMeal(medicines, medLogs, now, appSettings.mealTimes);
  const activePeriod = getActiveMealPeriod(now);

  let totalDoses = 0;
  let takenDoses = 0;
  for (const cat of MEAL_CATEGORIES) {
    for (const item of mealGroups[cat.key]) {
      totalDoses += 1;
      if (item.state === "taken") takenDoses += 1;
    }
  }

  // Update Progress Ring
  const totalTasks = 4 + totalDoses;
  const doneTasks = readingsDone + takenDoses;
  const pct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
  const circumference = 251.33;
  const offset = circumference - (pct / 100) * circumference;
  document.getElementById("progress-ring-fg").style.strokeDashoffset = String(offset);
  document.getElementById("progress-ring-pct").textContent = `${pct}%`;
  document.getElementById("home-progress-sub").textContent = `${readingsDone}/4 readings · ${takenDoses}/${totalDoses} medicines`;

  // Update Latest Blood Sugar Hero + Mini Sparkline
  const heroBox = document.getElementById("home-sugar-hero");
  const sortedTodaySugar = [...sugarLogs].sort((a, b) => (b.dateTime || "").localeCompare(a.dateTime || ""));
  if (sortedTodaySugar.length > 0) {
    const latestReading = sortedTodaySugar[0];
    const latestVal = Number(latestReading.value);
    const latestStatus = evaluateSugarStatus(latestVal, ranges);
    document.getElementById("sugar-hero-val").textContent = String(latestReading.value);
    const pill = document.getElementById("sugar-hero-pill");
    if (latestStatus === "green") {
      pill.textContent = "In Range";
      pill.className = "badge badge-taken";
    } else if (latestStatus === "yellow") {
      pill.textContent = "Watch";
      pill.className = "badge badge-upcoming";
    } else if (latestStatus === "red") {
      pill.textContent = "Alert";
      pill.className = "badge badge-missed";
    } else {
      pill.className = "badge hidden";
    }
    const slotObj = SUGAR_SLOTS.find((s) => s.key === latestReading.slot);
    const tStr = latestReading.dateTime ? latestReading.dateTime.slice(11, 16) : "";
    document.getElementById("sugar-hero-sub").textContent = `${slotObj ? t(slotObj.labelKey) : ""} ${tStr ? "· " + tStr : ""}`.trim();

    const barsEl = document.getElementById("sugar-hero-bars");
    barsEl.innerHTML = SUGAR_SLOTS.map((s) => {
      const entry = sugarLogs.find((l) => l.slot === s.key);
      const val = entry ? Number(entry.value) : 0;
      const h = entry ? Math.max(10, Math.min(44, Math.round((val / 300) * 44))) : 8;
      const st = entry ? evaluateSugarStatus(val, ranges) : "neutral";
      const color = st === "red" ? "#ef4444" : st === "yellow" ? "#f59e0b" : st === "green" ? "#10b981" : "#94a3b8";
      return `<div class="mini-bar" style="height:${h}px; background:${color}; opacity:${entry ? 1 : 0.35};"></div>`;
    }).join("");
    heroBox.classList.remove("hidden");
  } else {
    heroBox.classList.add("hidden");
  }

  // Update Bento Tile: Today in Range
  const tirValEl = document.getElementById("bento-tir-val");
  const tirSubEl = document.getElementById("bento-tir-sub");
  if (sugarLogs.length > 0 && hasAnyRange) {
    const inRangeCount = sugarLogs.filter((l) => evaluateSugarStatus(Number(l.value), ranges) === "green").length;
    const tirPct = Math.round((inRangeCount / sugarLogs.length) * 100);
    tirValEl.textContent = `${tirPct}%`;
    tirSubEl.textContent = `${inRangeCount}/${sugarLogs.length} in range`;
  } else if (sugarLogs.length > 0) {
    tirValEl.textContent = `${sugarLogs.length}`;
    tirSubEl.textContent = "readings today";
  } else {
    tirValEl.textContent = "--";
    tirSubEl.textContent = "Add readings";
  }

  // Update Bento Tile: Next Dose
  const nextDoseValEl = document.getElementById("bento-next-dose-val");
  const nextDoseSubEl = document.getElementById("bento-next-dose-sub");
  const pendingDoses = [];
  for (const cat of MEAL_CATEGORIES) {
    for (const item of mealGroups[cat.key]) {
      if (!item.log) pendingDoses.push(item);
    }
  }
  pendingDoses.sort((a, b) => (a.scheduledTime || "23:59").localeCompare(b.scheduledTime || "23:59"));
  if (pendingDoses.length > 0) {
    const nextItem = pendingDoses[0];
    nextDoseValEl.textContent = nextItem.scheduledTime || "--:--";
    nextDoseSubEl.textContent = nextItem.med?.name || "Medicine";
  } else {
    nextDoseValEl.textContent = totalDoses > 0 ? "Done" : "--";
    nextDoseSubEl.textContent = totalDoses > 0 ? "All doses logged" : "No medicines yet";
  }

  if (!medicines.length) {
    medsListEl.innerHTML = `<div class="card muted">${escapeHtml(t("noMedsYet"))}</div>`;
    refreshDueNowBanner();
    return;
  }

  for (const cat of MEAL_CATEGORIES) {
    const items = mealGroups[cat.key];
    if (!items.length) continue;

    const unmarked = items.filter((it) => !it.log);
    const allDone = unmarked.length === 0;
    const isNow = cat.key === activePeriod && !allDone;

    const groupCard = document.createElement("div");
    groupCard.className = `meal-med-group ${isNow ? "meal-now" : ""} ${allDone ? "meal-complete" : ""}`;

    const pillHtml = isNow
      ? `<span class="badge badge-due">Right now</span>`
      : allDone
      ? `<span class="badge badge-taken">All done ✓</span>`
      : `<span class="muted">${unmarked.length} left</span>`;

    groupCard.innerHTML = `
      <div class="meal-med-header">
        <div class="meal-med-title"><span>${cat.icon}</span><span>${escapeHtml(cat.label)} Medicines</span></div>
        ${pillHtml}
      </div>
      ${
        !allDone
          ? `<p class="meal-med-question">Did you take your ${escapeHtml(cat.label)} medicines?</p>`
          : ""
      }
      ${
        unmarked.length >= 2
          ? `<button class="btn btn-success btn-block btn-all-meal" type="button" style="margin-bottom:12px;">✓ All ${escapeHtml(cat.label)} Taken</button>`
          : ""
      }
      <div class="meal-med-rows"></div>
    `;

    const allBtn = groupCard.querySelector(".btn-all-meal");
    if (allBtn) {
      allBtn.addEventListener("click", async () => {
        for (const it of unmarked) {
          await markMedicineTaken(todayKey, it.med, it.doseIndex, it.timeStr, false);
        }
        showSuccessAnimation(`All ${cat.label} Taken`);
        renderHome();
      });
    }

    const rowsEl = groupCard.querySelector(".meal-med-rows");
    for (const item of items) {
      const row = document.createElement("div");
      const rowCls = item.state === "taken" ? "is-taken" : item.state === "missed" ? "is-missed" : "";
      row.className = `meal-med-row ${rowCls}`;

      if (item.log) {
        const badge =
          item.state === "taken"
            ? `<span class="badge badge-taken">✓ Taken at ${escapeHtml(item.log.takenAt)}</span>`
            : `<span class="badge badge-missed">✕ Missed</span>`;
        row.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
            <div style="min-width:0; flex:1;">
              <div class="card-title">${escapeHtml(item.med.name)}</div>
              <div class="muted">${escapeHtml(item.med.dose)} · ${escapeHtml(item.med.type)}</div>
              <div style="margin-top:6px;">${badge}</div>
            </div>
            <button class="btn btn-secondary btn-sm btn-undo" type="button">Undo</button>
          </div>
        `;
        row.querySelector(".btn-undo").addEventListener("click", async () => {
          await undoMedicineLog(item.log.id);
          renderHome();
        });
      } else {
        row.innerHTML = `
          <div class="card-title">${escapeHtml(item.med.name)}</div>
          <div class="muted">${escapeHtml(item.med.dose)} · ${escapeHtml(item.med.type)} · ${escapeHtml(item.timeStr)}</div>
          <div class="meal-med-actions">
            <button class="btn btn-success btn-taken" type="button">✓ Taken</button>
            <button class="btn btn-missed-outline btn-missed" type="button">✕ Missed</button>
          </div>
        `;
        row.querySelector(".btn-taken").addEventListener("click", async () => {
          await markMedicineTaken(todayKey, item.med, item.doseIndex, item.timeStr);
          renderHome();
        });
        row.querySelector(".btn-missed").addEventListener("click", async () => {
          await markMedicineMissed(todayKey, item.med, item.doseIndex, item.timeStr);
          renderHome();
        });
      }

      rowsEl.appendChild(row);
    }

    medsListEl.appendChild(groupCard);
  }

  refreshDueNowBanner();
}

async function markMedicineTaken(dateKey, med, doseIndex, scheduledTime, showAnim = true) {
  const takenAt = getLocalTimeInputValue(new Date());
  await putItem("medicineLogs", {
    id: `${dateKey}_${med.id}_${doseIndex}`,
    dateKey,
    medicineId: med.id,
    doseIndex,
    scheduledTime,
    takenAt,
    status: "taken"
  });
  dismissReminderForToday(`med_${med.id}_${doseIndex}_${dateKey}`, dateKey);
  if (showAnim) showSuccessAnimation(`${med.name} Taken`);
}

async function markMedicineMissed(dateKey, med, doseIndex, scheduledTime) {
  triggerHaptic(15);
  await putItem("medicineLogs", {
    id: `${dateKey}_${med.id}_${doseIndex}`,
    dateKey,
    medicineId: med.id,
    doseIndex,
    scheduledTime,
    takenAt: "",
    status: "missed"
  });
  dismissReminderForToday(`med_${med.id}_${doseIndex}_${dateKey}`, dateKey);
  showToast(`${med.name} marked missed`);
}

async function undoMedicineLog(logId) {
  triggerHaptic(10);
  await deleteItem("medicineLogs", logId);
  showToast("Cleared. Tap Taken or Missed.");
}

async function markMedicineSkipped(dateKey, med, doseIndex, scheduledTime) {
  return markMedicineMissed(dateKey, med, doseIndex, scheduledTime);
}

// ---- Screen 2: Add Sugar Reading ----
function openAddSugarScreen(slotKey = null, existing = null) {
  editingSugarId = existing ? existing.id : null;
  const feedback = document.getElementById("sugar-save-feedback");
  feedback.className = "alert hidden";
  feedback.textContent = "";

  const valInput = document.getElementById("sugar-value");
  const slotSelect = document.getElementById("sugar-slot");
  const dtInput = document.getElementById("sugar-datetime");
  const noteInput = document.getElementById("sugar-note");

  if (existing) {
    valInput.value = existing.value;
    slotSelect.value = existing.slot;
    dtInput.value = existing.dateTime;
    noteInput.value = existing.note || "";
  } else {
    valInput.value = "";
    slotSelect.value = slotKey || autoSelectSugarSlot(new Date());
    dtInput.value = getLocalDateTimeInputValue(new Date());
    noteInput.value = "";
  }

  showScreen("sugar");
  valInput.focus();
}

async function handleSugarSubmit(e) {
  e.preventDefault();
  const value = Number(document.getElementById("sugar-value").value);
  const slot = document.getElementById("sugar-slot").value;
  const dateTime = document.getElementById("sugar-datetime").value;
  const note = document.getElementById("sugar-note").value.trim();

  if (!value || Number.isNaN(value)) return;
  const dateKey = dateTime.slice(0, 10) || getLocalDateKey();

  await putItem("sugarLogs", {
    id: editingSugarId || uid(),
    dateKey,
    slot,
    value,
    dateTime,
    note,
    createdAt: new Date().toISOString()
  });

  dismissReminderForToday(`sugar_${slot}_${dateKey}`, dateKey);

  const status = evaluateSugarStatus(value, appSettings.ranges);
  const feedback = document.getElementById("sugar-save-feedback");
  feedback.classList.remove("hidden", "alert-green", "alert-yellow", "alert-red", "alert-info");

  if (status === "red") {
    feedback.classList.add("alert-red");
    feedback.innerHTML = `${escapeHtml(t("statusRed"))} (${value} mg/dL). <strong>${escapeHtml(t("contactDoctorAlert"))}</strong>`;
  } else if (status === "yellow") {
    feedback.classList.add("alert-yellow");
    feedback.textContent = `${t("statusYellow")} (${value} mg/dL).`;
  } else if (status === "green") {
    feedback.classList.add("alert-green");
    feedback.textContent = `${t("statusGreen")} (${value} mg/dL).`;
  } else {
    feedback.classList.add("alert-info");
    feedback.textContent = `${t("statusNeutral")} (${value} mg/dL).`;
  }

  editingSugarId = null;
  showSuccessAnimation(`${value} mg/dL`);
}

// ---- Screen 3: Food Log ----
function compressImageFile(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 800;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      };
      img.onerror = () => resolve("");
      img.src = reader.result;
    };
    reader.onerror = () => resolve("");
    reader.readAsDataURL(file);
  });
}

async function renderFoodScreen() {
  document.getElementById("food-time").value = getLocalTimeInputValue(new Date());
  const todayKey = getLocalDateKey();
  const meals = await getByDate("foodLogs", todayKey);
  meals.sort((a, b) => (b.time || "").localeCompare(a.time || ""));

  const list = document.getElementById("today-meals-list");
  list.innerHTML = "";
  if (!meals.length) {
    list.innerHTML = `<div class="card muted">${escapeHtml(t("noMealsToday"))}</div>`;
    return;
  }

  for (const m of meals) {
    const card = document.createElement("div");
    card.className = "card";
    const desc = m.status === "skipped" ? "Skipped" : m.description;
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:start; gap:8px;">
        <div>
          <div class="card-title">${escapeHtml(m.mealType)} · ${escapeHtml(m.time || "")}</div>
          <div>${escapeHtml(desc)}</div>
        </div>
        <button class="btn btn-danger btn-sm" type="button">${escapeHtml(t("deleteBtn"))}</button>
      </div>
      ${m.photoDataUrl ? `<img class="food-thumb" src="${m.photoDataUrl}" alt="Meal photo" />` : ""}
    `;
    card.querySelector("button").addEventListener("click", async () => {
      await deleteItem("foodLogs", m.id);
      renderFoodScreen();
    });
    list.appendChild(card);
  }
}

async function handleFoodSubmit(e) {
  e.preventDefault();
  const mealType = document.getElementById("food-meal-type").value;
  const time = document.getElementById("food-time").value;
  const description = document.getElementById("food-desc").value.trim();
  if (!description) return;

  const dateKey = getLocalDateKey();
  await putItem("foodLogs", {
    id: uid(),
    dateKey,
    mealType,
    time,
    description,
    status: "eaten",
    photoDataUrl: pendingFoodPhotoDataUrl,
    createdAt: new Date().toISOString()
  });

  // Also record mealPrompt & schedule post-meal sugar check if Breakfast/Lunch/Dinner
  if (MEAL_CHECK_LIST.includes(mealType)) {
    const checkSugarAt = addMinutesToHHMM(time, appSettings.postMealGapMinutes || 120);
    await putItem("mealPrompts", {
      id: `${dateKey}_${mealType}`,
      dateKey,
      mealType,
      status: "eaten",
      mealTime: time,
      checkSugarAt
    });
  }

  document.getElementById("food-desc").value = "";
  document.getElementById("food-photo").value = "";
  document.getElementById("food-photo-preview").classList.add("hidden");
  pendingFoodPhotoDataUrl = "";
  showSuccessAnimation("Meal Saved");
  renderFoodScreen();
}

// ---- Screen 4: Medicines ----
function getSelectedMealCheckboxes() {
  return Array.from(document.querySelectorAll(".med-meal-cb:checked")).map((cb) => cb.value);
}

function renderMedTimeInputs() {
  const selectedMeals = getSelectedMealCheckboxes();
  const container = document.getElementById("med-time-inputs");
  const prevValues = {};
  container.querySelectorAll("input[data-meal]").forEach((inp) => {
    prevValues[inp.dataset.meal] = inp.value;
  });

  container.innerHTML = "";
  if (!selectedMeals.length) {
    container.innerHTML = `<p class="muted" style="margin-top:0;">Select at least one meal above.</p>`;
    return;
  }

  for (const mealKey of selectedMeals) {
    const cat = MEAL_CATEGORIES.find((c) => c.key === mealKey) || { label: mealKey, icon: "💊" };
    const defaultVal = prevValues[mealKey] || getDefaultTimeForMeal(mealKey, appSettings?.mealTimes);
    const div = document.createElement("div");
    div.className = "form-group";
    div.innerHTML = `
      <label for="med-time-${mealKey}">${cat.icon} ${escapeHtml(cat.label)} Reminder Time</label>
      <input id="med-time-${mealKey}" data-meal="${mealKey}" type="time" value="${escapeHtml(defaultVal)}" required />
    `;
    container.appendChild(div);
  }
}

async function renderMedicinesScreen() {
  const isCaregiver = isAdminUnlocked();
  document.getElementById("meds-caregiver-lock").classList.toggle("hidden", isCaregiver);
  document.getElementById("med-form").classList.toggle("hidden", !isCaregiver);
  document.getElementById("med-json-card").classList.toggle("hidden", !isCaregiver);
  if (isCaregiver && !document.getElementById("med-time-inputs").children.length) {
    renderMedTimeInputs();
  }

  const medicines = await getAll("medicines");
  const list = document.getElementById("meds-prescribed-list");
  list.innerHTML = "";
  if (!medicines.length) {
    list.innerHTML = `<div class="card muted">${escapeHtml(t("noMedsYet"))}</div>`;
    return;
  }

  const normalized = medicines.map((m) => normalizeMedicine(m, appSettings?.mealTimes));
  for (const cat of MEAL_CATEGORIES) {
    const inCat = normalized.filter((m) => m.slots.some((s) => s.meal === cat.key));
    if (!inCat.length) continue;

    const group = document.createElement("div");
    group.className = "card";
    group.innerHTML = `<h3 style="margin-top:0;">${cat.icon} ${escapeHtml(cat.label)} Medicines</h3>`;

    for (const med of inCat) {
      const slotTimes = med.slots.filter((s) => s.meal === cat.key).map((s) => s.time).join(", ");
      const row = document.createElement("div");
      row.className = "meal-med-row";
      row.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:start; gap:10px; flex-wrap:wrap;">
          <div style="min-width:0; flex:1;">
            <div class="card-title">${escapeHtml(med.name)}</div>
            <div>${escapeHtml(med.type)} · <strong>${escapeHtml(med.dose)}</strong></div>
            <div class="muted">Time: ${escapeHtml(slotTimes)}</div>
          </div>
          ${isCaregiver ? `<button class="btn btn-danger btn-sm" type="button">${escapeHtml(t("deleteBtn"))}</button>` : ""}
        </div>
      `;
      const delBtn = row.querySelector("button");
      if (delBtn) {
        delBtn.addEventListener("click", async () => {
          await deleteItem("medicines", med.id);
          renderMedicinesScreen();
        });
      }
      group.appendChild(row);
    }
    list.appendChild(group);
  }
}

async function handleMedSubmit(e) {
  e.preventDefault();
  if (!isAdminUnlocked()) return;
  const name = document.getElementById("med-name").value.trim();
  const type = document.getElementById("med-type").value;
  const dose = document.getElementById("med-dose").value.trim();
  const selectedMeals = getSelectedMealCheckboxes();
  if (!name || !dose) return;
  if (!selectedMeals.length) {
    showToast("Please select at least one meal.");
    return;
  }

  const slots = selectedMeals.map((mealKey) => {
    const val =
      document.getElementById(`med-time-${mealKey}`)?.value ||
      getDefaultTimeForMeal(mealKey, appSettings?.mealTimes);
    return { meal: mealKey, time: val };
  });

  await putItem("medicines", {
    id: uid(),
    name,
    type,
    dose,
    slots,
    timesPerDay: slots.length,
    times: slots.map((s) => s.time)
  });

  document.getElementById("med-name").value = "";
  document.getElementById("med-dose").value = "";
  showSuccessAnimation("Medicine Saved");
  renderMedicinesScreen();
}

async function importMedicinesFromJson(replaceAll = false) {
  if (!isAdminUnlocked()) return;
  const statusEl = document.getElementById("meds-json-status");
  const jsonText = document.getElementById("meds-json-textarea").value;
  statusEl.className = "alert hidden";

  try {
    const { medicines: parsedMeds, errors } = parseMedicinesJson(jsonText, appSettings?.mealTimes, uid);

    if (replaceAll) {
      const existing = await getAll("medicines");
      if (existing.length > 0 && !confirm(`Replace all ${existing.length} existing medicines with ${parsedMeds.length} medicines from JSON?`)) {
        return;
      }
      await replaceStoreItems("medicines", parsedMeds);
      for (const oldMed of existing) {
        deleteItemFromCloud("medicines", oldMed.id).catch(() => {});
      }
      for (const m of parsedMeds) {
        pushItemToCloud("medicines", m).catch(() => {});
      }
    } else {
      for (const m of parsedMeds) {
        await putItem("medicines", m);
      }
    }

    statusEl.className = errors.length ? "alert alert-yellow" : "alert alert-green";
    statusEl.textContent = errors.length
      ? `Imported ${parsedMeds.length} medicines (${errors.length} skipped: ${errors.join("; ")})`
      : `${replaceAll ? "Replaced with" : "Added"} ${parsedMeds.length} medicines.`;
    showSuccessAnimation(`${parsedMeds.length} Meds Saved`);
    renderMedicinesScreen();
  } catch (err) {
    statusEl.className = "alert alert-red";
    statusEl.textContent = err.message || "Could not import medicines JSON.";
  }
}

// ---- Screen 5: History ----
async function renderHistoryScreen() {
  document.getElementById("btn-hist-7").classList.toggle("active", historyDaysRange === 7);
  document.getElementById("btn-hist-30").classList.toggle("active", historyDaysRange === 30);

  const [allSugar, allFood, allMeds, allMedLogs] = await Promise.all([
    getAll("sugarLogs"),
    getAll("foodLogs"),
    getAll("medicines"),
    getAll("medicineLogs")
  ]);

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - (historyDaysRange - 1));
  const cutoffKey = getLocalDateKey(cutoff);

  const recentSugar = allSugar.filter((s) => s.dateKey >= cutoffKey);
  const chartEl = document.getElementById("history-chart");
  chartEl.innerHTML = recentSugar.length
    ? renderSugarChartSvg(recentSugar, appSettings.ranges)
    : `<div class="muted" style="padding:12px;">${escapeHtml(t("noHistoryData"))}</div>`;

  const daySet = new Set([
    ...recentSugar.map((x) => x.dateKey),
    ...allFood.filter((x) => x.dateKey >= cutoffKey).map((x) => x.dateKey),
    ...allMedLogs.filter((x) => x.dateKey >= cutoffKey).map((x) => x.dateKey)
  ]);
  const days = [...daySet].sort((a, b) => b.localeCompare(a));

  const daysEl = document.getElementById("history-days-list");
  daysEl.innerHTML = "";
  if (!days.length) {
    daysEl.innerHTML = `<div class="card muted">${escapeHtml(t("noHistoryData"))}</div>`;
    return;
  }

  for (const dk of days) {
    const daySugar = recentSugar.filter((s) => s.dateKey === dk);
    const dayFood = allFood.filter((f) => f.dateKey === dk);
    const dayMeds = allMedLogs.filter((m) => m.dateKey === dk && m.status !== "skipped" && m.status !== "missed");

    const card = document.createElement("div");
    card.className = "card";
    const sugarHtml = daySugar
      .map((s) => {
        const st = evaluateSugarStatus(Number(s.value), appSettings.ranges);
        const color = st === "red" ? "#b91c1c" : st === "yellow" ? "#a16207" : st === "green" ? "#15803d" : "var(--text)";
        return `<span style="color:${color}; font-weight:800;">${escapeHtml(s.slot)}: ${escapeHtml(s.value)}</span>`;
      })
      .join(" · ");

    const foodHtml = dayFood
      .map((f) => `${escapeHtml(f.mealType)}: ${escapeHtml(f.status === "skipped" ? "Skipped" : f.description)}`)
      .join("; ");
    const medsHtml = dayMeds
      .map((ml) => {
        const m = allMeds.find((x) => x.id === ml.medicineId);
        return `${escapeHtml(m ? m.name : "Medicine")} (${escapeHtml(ml.takenAt)})`;
      })
      .join(", ");

    card.innerHTML = `
      <div class="card-title">${escapeHtml(formatReadableDate(dk))}</div>
      <div style="margin-bottom:6px;"><strong>Sugar:</strong> ${sugarHtml || "None"}</div>
      <div style="margin-bottom:6px;"><strong>Meals:</strong> ${foodHtml || "None"}</div>
      <div><strong>Medicines taken:</strong> ${medsHtml || "None"}</div>
    `;
    daysEl.appendChild(card);
  }
}

// ---- Screen 6: Reports (Daily + Weekly) ----
async function buildReportForDate(dateKey) {
  const [sugarLogs, foodLogs, medicines, medLogs] = await Promise.all([
    getByDate("sugarLogs", dateKey),
    getByDate("foodLogs", dateKey),
    getAll("medicines"),
    getByDate("medicineLogs", dateKey)
  ]);

  const sugarBySlot = {};
  const notes = [];
  for (const s of sugarLogs) {
    sugarBySlot[s.slot] = s;
    if (s.note) notes.push(`${s.slot}: ${s.note}`);
  }

  const takenMeds = [];
  const missedMeds = [];
  const todayKey = getLocalDateKey();
  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();

  for (const med of medicines) {
    (med.times || []).forEach((timeStr, idx) => {
      const log = medLogs.find((l) => l.medicineId === med.id && l.doseIndex === idx);
      if (log && log.status === "taken") {
        takenMeds.push(`${med.name} ${med.dose} (${log.takenAt})`);
      } else if (log && (log.status === "missed" || log.status === "skipped")) {
        missedMeds.push(`${med.name} ${med.dose} (${timeStr})`);
      } else if (!log) {
        const [hh, mm] = (timeStr || "00:00").split(":").map(Number);
        const schedMins = hh * 60 + mm;
        if (dateKey < todayKey || (dateKey === todayKey && nowMins > schedMins + 60)) {
          missedMeds.push(`${med.name} ${med.dose} (${timeStr})`);
        }
      }
    });
  }

  return buildDailyReportText({
    dateKey,
    patientName: appSettings.patientName,
    sugarBySlot,
    meals: foodLogs,
    takenMeds,
    missedMeds,
    notes
  });
}

async function buildWeeklySummary() {
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - 6);
  const startKey = getLocalDateKey(start);
  const endKey = getLocalDateKey(end);

  const [allSugar, allMeds, allMedLogs] = await Promise.all([
    getAll("sugarLogs"),
    getAll("medicines"),
    getAll("medicineLogs")
  ]);

  const recentSugar = allSugar.filter((s) => s.dateKey >= startKey && s.dateKey <= endKey);
  const recentMedLogs = allMedLogs.filter((m) => m.dateKey >= startKey && m.dateKey <= endKey);
  const takenCount = recentMedLogs.filter((m) => m.status === "taken").length;
  const explicitMissed = recentMedLogs.filter((m) => m.status === "missed" || m.status === "skipped").length;

  let expectedDoses = 0;
  for (const med of allMeds) {
    expectedDoses += (med.times || []).length * 7;
  }
  const missedCount = Math.max(explicitMissed, expectedDoses - takenCount);

  return {
    dateKey: endKey,
    text: buildWeeklyReportText({
      startDateKey: startKey,
      endDateKey: endKey,
      patientName: appSettings.patientName,
      sugarReadings: recentSugar,
      takenCount,
      missedCount
    })
  };
}

async function renderReportScreen() {
  document.getElementById("btn-rep-daily").classList.toggle("active", reportMode === "daily");
  document.getElementById("btn-rep-weekly").classList.toggle("active", reportMode === "weekly");
  document.getElementById("report-date-group").classList.toggle("hidden", reportMode === "weekly");

  let text = "";
  let dateKey = getLocalDateKey();
  let gaugeAvg = null;
  let gaugeLabel = "Average";

  if (reportMode === "daily") {
    const dateInput = document.getElementById("report-date");
    if (!dateInput.value) dateInput.value = dateKey;
    dateKey = dateInput.value;
    text = await buildReportForDate(dateKey);
    const daySugars = await getByDate("sugarLogs", dateKey);
    if (daySugars.length) {
      gaugeAvg = daySugars.reduce((s, x) => s + Number(x.value || 0), 0) / daySugars.length;
      gaugeLabel = "Daily Avg";
    }
  } else {
    const weekly = await buildWeeklySummary();
    dateKey = weekly.dateKey;
    text = weekly.text;
    const allSugars = await getAll("sugarLogs");
    const cutoff = getDaysAgoKey(6);
    const weekSugars = allSugars.filter((l) => l.dateKey >= cutoff);
    if (weekSugars.length) {
      gaugeAvg = weekSugars.reduce((s, x) => s + Number(x.value || 0), 0) / weekSugars.length;
      gaugeLabel = "7-Day Avg";
    }
  }

  document.getElementById("report-gauge").innerHTML = renderSugarGaugeSvg(gaugeAvg, appSettings.ranges, gaugeLabel);
  document.getElementById("report-preview").textContent = text;
  document.getElementById("btn-share-wa").href = buildWhatsAppUrl(text, appSettings.hospitalWhatsApp);
  document.getElementById("btn-share-email").href = buildMailtoUrl(
    text,
    appSettings.hospitalEmail,
    dateKey,
    appSettings.patientName
  );
}

// ---- Screen 7: Settings ----
function updateNotifStatusBox() {
  const box = document.getElementById("notif-status-box");
  const btn = document.getElementById("btn-enable-notif");
  const status = getNotificationStatus();
  box.classList.remove("alert-green", "alert-yellow", "alert-info");

  if (status === "granted") {
    box.classList.add("alert-green");
    box.textContent = t("notifGranted");
    btn.classList.add("hidden");
  } else if (status === "denied") {
    box.classList.add("alert-yellow");
    box.textContent = t("notifDenied");
    btn.classList.add("hidden");
  } else if (status === "unsupported") {
    box.classList.add("alert-yellow");
    box.textContent = t("notifUnsupported");
    btn.classList.add("hidden");
  } else {
    box.classList.add("alert-info");
    box.textContent = "Tap below to allow reminder notifications.";
    btn.classList.remove("hidden");
  }
}

function renderSettingsScreen() {
  document.getElementById("set-patient-name").value = appSettings.patientName || "";
  document.getElementById("set-whatsapp").value = appSettings.hospitalWhatsApp || "";
  document.getElementById("set-email").value = appSettings.hospitalEmail || "";
  document.getElementById("set-caregiver").checked = Boolean(appSettings.caregiverMode);
  document.getElementById("set-alarm-sound").checked = Boolean(appSettings.alarmSound);

  const langSel = document.getElementById("set-language");
  langSel.innerHTML = AVAILABLE_LANGUAGES.map(
    (l) => `<option value="${l.code}">${escapeHtml(l.label)}</option>`
  ).join("");
  langSel.value = appSettings.language || "en";

  const r = appSettings.ranges || {};
  document.getElementById("set-red-low").value = r.redLow ?? "";
  document.getElementById("set-green-min").value = r.greenMin ?? "";
  document.getElementById("set-green-max").value = r.greenMax ?? "";
  document.getElementById("set-red-high").value = r.redHigh ?? "";

  const mt = appSettings.mealTimes || {};
  document.getElementById("meal-time-breakfast").value = mt.Breakfast || "08:30";
  document.getElementById("meal-time-lunch").value = mt.Lunch || "13:00";
  document.getElementById("meal-time-dinner").value = mt.Dinner || "20:00";
  document.getElementById("post-meal-gap").value = appSettings.postMealGapMinutes ?? 120;

  const rt = appSettings.sugarReminderTimes || {};
  document.getElementById("rem-fasting").value = rt.fasting || "07:30";
  document.getElementById("rem-breakfast").value = rt.afterBreakfast || "10:30";
  document.getElementById("rem-lunch").value = rt.afterLunchDinner || "15:00";
  document.getElementById("rem-bedtime").value = rt.bedtime || "22:00";

  const backupLbl = document.getElementById("last-backup-label");
  if (appSettings.lastBackupAt) {
    backupLbl.textContent = `Last backed up: ${new Date(appSettings.lastBackupAt).toLocaleString()}`;
  } else {
    backupLbl.textContent = "Last backed up: Never";
  }

  updateNotifStatusBox();
  applyAdminSettingsLockUI();
}

function applyAdminSettingsLockUI() {
  const unlocked = isAdminUnlocked();
  document.getElementById("settings-admin-lock")?.classList.toggle("hidden", unlocked);
  document.getElementById("settings-admin-unlocked")?.classList.toggle("hidden", !unlocked);

  const form = document.getElementById("settings-form");
  if (form) {
    const localIds = new Set(["set-language", "set-alarm-sound", "btn-enable-notif", "btn-test-sound", "btn-test-reminder", "btn-test-meal-prompt"]);
    form.querySelectorAll("input, select, button[type='submit']").forEach((el) => {
      if (localIds.has(el.id)) {
        el.disabled = false;
      } else {
        el.disabled = !unlocked;
      }
    });
  }
  const importInput = document.getElementById("input-import-json");
  if (importInput) importInput.disabled = !unlocked;
}

function openPinModal(onSuccess) {
  pendingPinCallback = onSuccess || null;
  document.getElementById("pin-error").classList.add("hidden");
  const input = document.getElementById("pin-input");
  input.value = "";
  document.getElementById("pin-modal").classList.add("open");
  setTimeout(() => input.focus(), 50);
}

function updateCloudSyncUI(user) {
  const syncPill = document.getElementById("sync-pill");
  const statusEl = document.getElementById("cloud-sync-status");
  const signedOutBox = document.getElementById("cloud-signed-out-actions");
  const signedInBox = document.getElementById("cloud-signed-in-actions");

  if (user) {
    syncPill?.classList.remove("hidden");
    if (statusEl) statusEl.textContent = `Signed in as ${user.email || "Family Account"} · Real-time sync active.`;
    signedOutBox?.classList.add("hidden");
    signedInBox?.classList.remove("hidden");
  } else {
    syncPill?.classList.add("hidden");
    if (statusEl) statusEl.textContent = "Not signed in (local-only mode).";
    signedOutBox?.classList.remove("hidden");
    signedInBox?.classList.add("hidden");
  }
}

function refreshActiveScreen() {
  if (currentScreen === "home") renderHome();
  else if (currentScreen === "food") renderFoodScreen();
  else if (currentScreen === "medicines") renderMedicinesScreen();
  else if (currentScreen === "history") renderHistoryScreen();
  else if (currentScreen === "report") renderReportScreen();
  else if (currentScreen === "settings") renderSettingsScreen();
}

function parseOptionalNumber(val) {
  const trimmed = String(val || "").trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isNaN(num) ? null : num;
}

async function handleSettingsSubmit(e) {
  e.preventDefault();
  if (!isAdminUnlocked()) {
    openPinModal();
    return;
  }
  appSettings = {
    ...appSettings,
    patientName: document.getElementById("set-patient-name").value.trim(),
    hospitalWhatsApp: document.getElementById("set-whatsapp").value.trim(),
    hospitalEmail: document.getElementById("set-email").value.trim(),
    language: document.getElementById("set-language").value,
    caregiverMode: document.getElementById("set-caregiver").checked,
    alarmSound: document.getElementById("set-alarm-sound").checked,
    ranges: {
      redLow: parseOptionalNumber(document.getElementById("set-red-low").value),
      greenMin: parseOptionalNumber(document.getElementById("set-green-min").value),
      greenMax: parseOptionalNumber(document.getElementById("set-green-max").value),
      redHigh: parseOptionalNumber(document.getElementById("set-red-high").value)
    },
    mealTimes: {
      Breakfast: document.getElementById("meal-time-breakfast").value || "08:30",
      Lunch: document.getElementById("meal-time-lunch").value || "13:00",
      Dinner: document.getElementById("meal-time-dinner").value || "20:00"
    },
    postMealGapMinutes: Math.max(30, Number(document.getElementById("post-meal-gap").value) || 120),
    sugarReminderTimes: {
      fasting: document.getElementById("rem-fasting").value,
      afterBreakfast: document.getElementById("rem-breakfast").value,
      afterLunchDinner: document.getElementById("rem-lunch").value,
      bedtime: document.getElementById("rem-bedtime").value
    }
  };

  setLanguage(appSettings.language);
  await saveSettings(appSettings);
  showSuccessAnimation("Settings Saved");
}

// ---- Smart Meal Flow Modal ----
function openMealPromptModal(mealType, dateKey, remId) {
  activeMealPrompt = { mealType, dateKey, remId };
  const gap = appSettings.postMealGapMinutes || 120;
  document.getElementById("meal-modal-title").textContent = `Did you have ${mealType}?`;
  document.getElementById("meal-modal-sub").textContent =
    `If yes, we will remind you to check sugar ${Math.round(gap / 60 * 10) / 10} hours after your meal.`;
  document.getElementById("meal-diff-time-box").classList.add("hidden");
  document.getElementById("meal-diff-time-input").value = getLocalTimeInputValue(new Date());
  document.getElementById("meal-modal").classList.add("open");

  if (appSettings.alarmSound) playAlarmSound();
  showBrowserNotification("Meal Check-In", `Did you have ${mealType}?`, remId);
}

async function confirmMealEaten(mealTimeHHMM) {
  if (!activeMealPrompt) return;
  const { mealType, dateKey, remId } = activeMealPrompt;
  const gap = appSettings.postMealGapMinutes || 120;
  const checkSugarAt = addMinutesToHHMM(mealTimeHHMM, gap);

  await putItem("mealPrompts", {
    id: `${dateKey}_${mealType}`,
    dateKey,
    mealType,
    status: "eaten",
    mealTime: mealTimeHHMM,
    checkSugarAt
  });

  await putItem("foodLogs", {
    id: uid(),
    dateKey,
    mealType,
    time: mealTimeHHMM,
    description: `${mealType} logged`,
    status: "eaten",
    photoDataUrl: "",
    createdAt: new Date().toISOString()
  });

  dismissReminderForToday(remId, dateKey);
  document.getElementById("meal-modal").classList.remove("open");
  activeMealPrompt = null;
  showSuccessAnimation(`Check sugar at ${checkSugarAt}`);
  await maybeOpenMealMedsModal(mealType.toLowerCase(), dateKey);
}

// ---- Meal-Categorized Medicines Prompt Modal ----
async function maybeOpenMealMedsModal(mealKey, dateKey) {
  const [medicines, medLogs] = await Promise.all([
    getAll("medicines"),
    getByDate("medicineLogs", dateKey)
  ]);
  const groups = groupDosesByMeal(medicines, medLogs, new Date(), appSettings?.mealTimes);
  const items = groups[mealKey] || [];
  const unmarked = items.filter((it) => !it.log);
  if (!unmarked.length) return;
  await openMealMedsModal(mealKey, dateKey);
}

async function openMealMedsModal(mealKey, dateKey) {
  activeMealMedsContext = { mealKey, dateKey };
  const cat = MEAL_CATEGORIES.find((c) => c.key === mealKey) || { icon: "💊", label: mealKey };
  const [medicines, medLogs] = await Promise.all([
    getAll("medicines"),
    getByDate("medicineLogs", dateKey)
  ]);
  const groups = groupDosesByMeal(medicines, medLogs, new Date(), appSettings?.mealTimes);
  const items = groups[mealKey] || [];

  document.getElementById("meal-meds-title").textContent = `${cat.icon} ${cat.label} Medicines`;
  document.getElementById("meal-meds-sub").textContent = `Did you take your ${cat.label} medicines?`;

  const listEl = document.getElementById("meal-meds-items");
  listEl.innerHTML = "";
  const unmarked = items.filter((it) => !it.log);
  document.getElementById("btn-meal-meds-all-taken").classList.toggle("hidden", unmarked.length === 0);

  for (const item of items) {
    const row = document.createElement("div");
    const cls = item.state === "taken" ? "is-taken" : item.state === "missed" ? "is-missed" : "";
    row.className = `meal-med-row ${cls}`;
    if (item.log) {
      row.innerHTML = `
        <div class="card-title">${escapeHtml(item.med.name)} (${escapeHtml(item.med.dose)})</div>
        <div>${item.state === "taken" ? `<span class="badge badge-taken">✓ Taken at ${escapeHtml(item.log.takenAt)}</span>` : `<span class="badge badge-missed">✕ Missed</span>`}</div>
      `;
    } else {
      row.innerHTML = `
        <div class="card-title">${escapeHtml(item.med.name)}</div>
        <div class="muted">${escapeHtml(item.med.dose)} · ${escapeHtml(item.med.type)}</div>
        <div class="meal-med-actions">
          <button class="btn btn-success btn-mm-taken" type="button">✓ Taken</button>
          <button class="btn btn-missed-outline btn-mm-missed" type="button">✕ Missed</button>
        </div>
      `;
      row.querySelector(".btn-mm-taken").addEventListener("click", async () => {
        await markMedicineTaken(dateKey, item.med, item.doseIndex, item.timeStr);
        await openMealMedsModal(mealKey, dateKey);
        renderHome();
      });
      row.querySelector(".btn-mm-missed").addEventListener("click", async () => {
        await markMedicineMissed(dateKey, item.med, item.doseIndex, item.timeStr);
        await openMealMedsModal(mealKey, dateKey);
        renderHome();
      });
    }
    listEl.appendChild(row);
  }

  document.getElementById("meal-meds-modal").classList.add("open");
}

// ---- Reminder Modal & Escalation Loop ----
function triggerReminderModal(remObj) {
  activeReminder = remObj;
  const isMed = remObj.kind === "medicine";
  document.getElementById("rem-modal-title").textContent = remObj.title;
  document.getElementById("rem-modal-body").textContent = remObj.body;
  document.getElementById("btn-rem-taken").classList.toggle("hidden", !isMed);
  document.getElementById("btn-rem-skip").classList.toggle("hidden", !isMed);
  document.getElementById("btn-rem-dismiss").classList.toggle("hidden", isMed);
  document.getElementById("reminder-modal").classList.add("open");

  if (appSettings.alarmSound) playAlarmSound();
  showBrowserNotification(remObj.title, remObj.body, remObj.id, remObj);
}

async function checkReminders() {
  if (!appSettings) return;
  if (
    document.getElementById("reminder-modal").classList.contains("open") ||
    document.getElementById("meal-modal").classList.contains("open") ||
    document.getElementById("meal-meds-modal").classList.contains("open")
  ) {
    return;
  }

  const now = new Date();
  const dateKey = getLocalDateKey(now);
  const [sugarLogs, medicines, medLogs, mealPrompts] = await Promise.all([
    getByDate("sugarLogs", dateKey),
    getAll("medicines"),
    getByDate("medicineLogs", dateKey),
    getByDate("mealPrompts", dateKey)
  ]);

  // 1. Meal-categorized Medicines check (Breakfast / Lunch / Dinner / Bedtime, with 15-min escalation)
  const mealGroups = groupDosesByMeal(medicines, medLogs, now, appSettings.mealTimes);
  for (const cat of MEAL_CATEGORIES) {
    const dueItems = mealGroups[cat.key].filter((it) => !it.log);
    if (!dueItems.length) continue;

    let triggeredItem = null;
    let isEscalation = false;
    for (const item of dueItems) {
      const remId = `med_${item.med.id}_${item.doseIndex}_${dateKey}`;
      const evalRes = evaluateEscalationReminder(remId, item.timeStr, now, dateKey);
      if (evalRes) {
        triggeredItem = { item, remId, evalRes };
        isEscalation = evalRes.isEscalation;
        break;
      }
    }

    if (triggeredItem) {
      for (const item of dueItems) {
        const rid = `med_${item.med.id}_${item.doseIndex}_${dateKey}`;
        recordEscalationFired(rid, dateKey, triggeredItem.evalRes.phase, now.getTime());
      }
      if (dueItems.length === 1) {
        const only = dueItems[0];
        triggerReminderModal({
          id: triggeredItem.remId,
          kind: "medicine",
          title: isEscalation ? `${cat.icon} ${cat.label} Reminder (2nd notice)` : `${cat.icon} ${cat.label} Medicine`,
          body: `Did you take ${only.med.name} (${only.med.dose})?`,
          dateKey,
          med: only.med,
          doseIndex: only.doseIndex,
          scheduledTime: only.timeStr
        });
      } else {
        const names = dueItems.map((d) => d.med.name).join(", ");
        if (appSettings.alarmSound) playAlarmSound();
        showBrowserNotification(
          isEscalation ? `${cat.icon} ${cat.label} Medicines (2nd notice)` : `${cat.icon} ${cat.label} Medicines`,
          `Did you take: ${names}?`,
          triggeredItem.remId,
          { kind: "medicine", mealKey: cat.key, dateKey }
        );
        await openMealMedsModal(cat.key, dateKey);
      }
      return;
    }
  }

  // 2. Smart Meal Check-Ins (Breakfast, Lunch, Dinner)
  const mealTimes = appSettings.mealTimes || {};
  for (const mealType of MEAL_CHECK_LIST) {
    const existing = mealPrompts.find((p) => p.mealType === mealType);
    if (existing) continue;
    const remId = `meal_${mealType}_${dateKey}`;
    const evalRes = evaluateEscalationReminder(remId, mealTimes[mealType], now, dateKey);
    if (evalRes) {
      recordEscalationFired(remId, dateKey, evalRes.phase, now.getTime());
      openMealPromptModal(mealType, dateKey, remId);
      return;
    }
  }

  // 3. Sugar checks (Fasting & Bedtime fixed; post-meal dynamic from meal check-in)
  const effectiveTimes = getEffectiveSugarReminderTimes(appSettings, mealPrompts);
  for (const slot of SUGAR_SLOTS) {
    const logged = sugarLogs.some((s) => s.slot === slot.key);
    if (logged) continue;
    const schedTime = effectiveTimes[slot.key];
    if (!schedTime) continue; // skipped meal -> skip post-meal check
    const remId = `sugar_${slot.key}_${dateKey}`;
    const evalRes = evaluateEscalationReminder(remId, schedTime, now, dateKey);
    if (evalRes) {
      recordEscalationFired(remId, dateKey, evalRes.phase, now.getTime());
      triggerReminderModal({
        id: remId,
        kind: "sugar",
        title: evalRes.isEscalation ? "Sugar Check (2nd notice)" : t("reminderTitle"),
        body: `Time to check sugar: ${t(slot.labelKey)}`,
        dateKey
      });
      return;
    }
  }
}

// ---- Data Safety: One-Tap Backup (Share Sheet + Fallback Download) ----
async function performOneTapBackup() {
  const payload = await exportAllData();
  const jsonStr = JSON.stringify(payload, null, 2);
  const filename = `sugar-log-backup-${getLocalDateKey()}.json`;
  const blob = new Blob([jsonStr], { type: "application/json" });
  const file = new File([blob], filename, { type: "application/json" });

  let shared = false;
  if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({
        title: "Sugar & Medicine Log Backup",
        files: [file]
      });
      shared = true;
    } catch {
      // User cancelled or share failed; fall back to download
    }
  }

  if (!shared) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  appSettings.lastBackupAt = new Date().toISOString();
  await saveSettings(appSettings);
  renderSettingsScreen();
  refreshWeeklyBackupBanner();
  showSuccessAnimation("Backup Saved");
}

// ---- Online / Offline & Service Worker Updates ----
function updateOnlineStatus() {
  const pill = document.getElementById("offline-pill");
  pill.classList.toggle("hidden", navigator.onLine);
}

function showUpdateBanner() {
  document.getElementById("update-banner").classList.remove("hidden");
  const statusEl = document.getElementById("update-status-msg");
  if (statusEl) {
    statusEl.textContent = "New update available – Tap to update.";
  }
}

async function registerServiceWorker() {
  swUpdater = createSwUpdateController({
    onUpdateReady: () => showUpdateBanner(),
    onNotifAction: async ({ action, data }) => {
      if (action === "snooze" && data.reminderId) {
        snoozeReminder(data.reminderId, 10);
        showToast("Snoozed for 10 minutes.");
      } else if (action === "taken" && data.med) {
        await markMedicineTaken(data.dateKey, data.med, data.doseIndex, data.scheduledTime);
        renderHome();
      } else if ((action === "skip" || action === "missed") && data.med) {
        await markMedicineMissed(data.dateKey, data.med, data.doseIndex, data.scheduledTime);
        renderHome();
      } else if (data.mealKey && data.dateKey) {
        const [medicines, medLogs] = await Promise.all([
          getAll("medicines"),
          getByDate("medicineLogs", data.dateKey)
        ]);
        const groups = groupDosesByMeal(medicines, medLogs, new Date(), appSettings?.mealTimes);
        const unmarked = (groups[data.mealKey] || []).filter((it) => !it.log);
        if (action === "taken") {
          for (const it of unmarked) {
            await markMedicineTaken(data.dateKey, it.med, it.doseIndex, it.timeStr, false);
          }
          showSuccessAnimation("All Taken");
          renderHome();
        } else if (action === "missed" || action === "skip") {
          for (const it of unmarked) {
            await markMedicineMissed(data.dateKey, it.med, it.doseIndex, it.timeStr);
          }
          renderHome();
        } else {
          await openMealMedsModal(data.mealKey, data.dateKey);
        }
      }
    }
  });
  await swUpdater.init("./sw.js");
}

// ---- Init ----
async function init() {
  registerCloudHooks({
    onPut: pushItemToCloud,
    onDelete: deleteItemFromCloud,
    onSaveSettings: pushSettingsToCloud
  });

  await requestPersistentStorage();
  appSettings = await getSettings();
  setLanguage(appSettings.language);

  // Navigation
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => showScreen(btn.dataset.screen));
  });
  document.getElementById("btn-open-medicines").addEventListener("click", () => showScreen("medicines"));
  document.getElementById("btn-fab-add-sugar")?.addEventListener("click", () => openAddSugarScreen("fasting", null));
  document.getElementById("btn-meds-go-settings").addEventListener("click", () => showScreen("settings"));
  document.getElementById("btn-meds-unlock-pin").addEventListener("click", () => {
    openPinModal(() => renderMedicinesScreen());
  });
  document.getElementById("btn-settings-unlock-pin").addEventListener("click", () => {
    openPinModal(() => renderSettingsScreen());
  });
  document.getElementById("btn-settings-lock-pin").addEventListener("click", () => {
    setAdminUnlocked(false);
    applyAdminSettingsLockUI();
    renderMedicinesScreen();
    showToast("Admin mode locked.");
  });
  document.getElementById("btn-history-open-report").addEventListener("click", () => showScreen("report"));
  document.getElementById("btn-home-send-report").addEventListener("click", () => {
    reportMode = "daily";
    document.getElementById("report-date").value = getLocalDateKey();
    showScreen("report");
  });

  // Top Banners
  document.getElementById("update-banner").addEventListener("click", () => {
    if (swUpdater && swUpdater.applyUpdate()) {
      showToast("Updating app...");
    } else {
      window.location.reload();
    }
  });
  document.getElementById("btn-due-banner-go").addEventListener("click", () => showScreen("home"));
  document.getElementById("btn-backup-banner-go").addEventListener("click", () => showScreen("settings"));

  // Sugar form
  document.getElementById("sugar-form").addEventListener("submit", handleSugarSubmit);
  document.getElementById("btn-cancel-sugar").addEventListener("click", () => showScreen("home"));

  // Food form
  document.getElementById("food-form").addEventListener("submit", handleFoodSubmit);
  document.getElementById("food-photo").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    pendingFoodPhotoDataUrl = await compressImageFile(file);
    const prev = document.getElementById("food-photo-preview");
    if (pendingFoodPhotoDataUrl) {
      prev.src = pendingFoodPhotoDataUrl;
      prev.classList.remove("hidden");
    }
  });

  // Fullscreen toggle
  document.getElementById("btn-fullscreen")?.addEventListener("click", toggleFullscreen);
  document.getElementById("btn-settings-fullscreen")?.addEventListener("click", toggleFullscreen);
  document.addEventListener("fullscreenchange", updateFullscreenButtons);
  document.addEventListener("webkitfullscreenchange", updateFullscreenButtons);
  updateFullscreenButtons();

  // Medicines form & bulk JSON import
  document.querySelectorAll(".med-meal-cb").forEach((cb) => {
    cb.addEventListener("change", renderMedTimeInputs);
  });
  document.getElementById("med-form").addEventListener("submit", handleMedSubmit);
  document.getElementById("btn-meds-json-example").addEventListener("click", () => {
    document.getElementById("meds-json-textarea").value = EXAMPLE_MEDICINES_JSON;
    document.getElementById("meds-json-status").className = "alert hidden";
  });
  document.getElementById("input-meds-json-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    document.getElementById("meds-json-textarea").value = text;
    const statusEl = document.getElementById("meds-json-status");
    statusEl.className = "alert alert-info";
    statusEl.textContent = `Loaded "${file.name}". Tap "Add to List" or "Replace All" to save.`;
  });
  document.getElementById("btn-meds-json-add").addEventListener("click", () => importMedicinesFromJson(false));
  document.getElementById("btn-meds-json-replace").addEventListener("click", () => importMedicinesFromJson(true));

  // History toggles
  document.getElementById("btn-hist-7").addEventListener("click", () => {
    historyDaysRange = 7;
    renderHistoryScreen();
  });
  document.getElementById("btn-hist-30").addEventListener("click", () => {
    historyDaysRange = 30;
    renderHistoryScreen();
  });

  // Report toggles & actions
  document.getElementById("btn-rep-daily").addEventListener("click", () => {
    reportMode = "daily";
    renderReportScreen();
  });
  document.getElementById("btn-rep-weekly").addEventListener("click", () => {
    reportMode = "weekly";
    renderReportScreen();
  });
  document.getElementById("report-date").addEventListener("change", renderReportScreen);
  document.getElementById("btn-copy-report").addEventListener("click", async () => {
    const text = document.getElementById("report-preview").textContent;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    triggerHaptic(15);
    showToast(t("copiedToast"));
  });
  document.getElementById("btn-download-pdf").addEventListener("click", () => {
    const dateKey = document.getElementById("report-date").value || getLocalDateKey();
    const text = document.getElementById("report-preview").textContent;
    const title = reportMode === "weekly" ? "Weekly Sugar Summary" : `Daily Sugar Report - ${formatReadableDate(dateKey)}`;
    const blob = generateReportPdfBlob(title, text);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = reportMode === "weekly" ? `weekly-sugar-report-${dateKey}.pdf` : `health-report-${dateKey}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // Settings actions
  document.getElementById("settings-form").addEventListener("submit", handleSettingsSubmit);
  // Device-local preferences (language & alarm sound) work on any phone without Admin PIN
  document.getElementById("set-language").addEventListener("change", async (e) => {
    const lang = e.target.value;
    appSettings.language = lang;
    setLanguage(lang);
    saveDevicePrefs({ language: lang });
    await putLocalSettings(appSettings);
    renderSettingsScreen();
  });
  document.getElementById("set-alarm-sound").addEventListener("change", async (e) => {
    const enabled = Boolean(e.target.checked);
    appSettings.alarmSound = enabled;
    saveDevicePrefs({ alarmSound: enabled });
    await putLocalSettings(appSettings);
  });

  // Admin PIN modal
  document.getElementById("pin-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pin = document.getElementById("pin-input").value;
    const ok = await verifyAdminPin(pin, appSettings?.adminPinHash);
    if (!ok) {
      document.getElementById("pin-error").classList.remove("hidden");
      return;
    }
    setAdminUnlocked(true);
    document.getElementById("pin-modal").classList.remove("open");
    applyAdminSettingsLockUI();
    renderMedicinesScreen();
    showToast("Admin mode unlocked.");
    if (pendingPinCallback) {
      const cb = pendingPinCallback;
      pendingPinCallback = null;
      cb();
    }
  });
  document.getElementById("btn-pin-cancel").addEventListener("click", () => {
    pendingPinCallback = null;
    document.getElementById("pin-modal").classList.remove("open");
  });

  // Family Cloud Sync modal & buttons
  document.getElementById("btn-open-signin").addEventListener("click", () => {
    document.getElementById("auth-error").classList.add("hidden");
    document.getElementById("auth-modal").classList.add("open");
  });
  document.getElementById("btn-auth-cancel").addEventListener("click", () => {
    try {
      localStorage.setItem("sugarlog_auth_dismissed", "1");
    } catch {
      // ignore
    }
    document.getElementById("auth-modal").classList.remove("open");
  });
  document.getElementById("auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = document.getElementById("auth-error");
    errBox.classList.add("hidden");
    const email = document.getElementById("auth-email").value;
    const password = document.getElementById("auth-password").value;
    const submitBtn = document.getElementById("btn-auth-submit");
    submitBtn.disabled = true;
    try {
      await signInFamily(email, password);
      document.getElementById("auth-modal").classList.remove("open");
      showSuccessAnimation("Family Sync On");
    } catch (err) {
      errBox.textContent = err?.message || "Could not sign in. Check email & password.";
      errBox.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
    }
  });
  document.getElementById("btn-cloud-signout").addEventListener("click", async () => {
    await signOutFamily();
    showToast("Signed out of Family Sync.");
  });
  document.getElementById("btn-upload-local-cloud").addEventListener("click", async () => {
    try {
      const payload = await exportAllData();
      const count = await uploadLocalDataToCloud(payload.data);
      showSuccessAnimation("Cloud Synced");
      showToast(`Uploaded ${count} items to Family Cloud.`);
    } catch (err) {
      alert("Upload failed: " + (err?.message || err));
    }
  });
  document.getElementById("btn-enable-notif").addEventListener("click", async () => {
    await requestNotificationPermission();
    updateNotifStatusBox();
  });
  document.getElementById("btn-test-sound").addEventListener("click", () => playAlarmSound());
  document.getElementById("btn-test-reminder").addEventListener("click", () => {
    triggerReminderModal({
      id: `test_${Date.now()}`,
      kind: "medicine",
      title: t("reminderTitle"),
      body: "Test reminder: Time for medicine or sugar check.",
      dateKey: getLocalDateKey()
    });
  });
  document.getElementById("btn-test-meal-prompt").addEventListener("click", () => {
    openMealPromptModal("Breakfast", getLocalDateKey(), `meal_test_${Date.now()}`);
  });
  document.getElementById("btn-export-json").addEventListener("click", performOneTapBackup);
  document.getElementById("btn-check-updates").addEventListener("click", async () => {
    const statusEl = document.getElementById("update-status-msg");
    statusEl.textContent = "Checking for updates...";
    const res = swUpdater
      ? await swUpdater.checkForUpdates()
      : { status: "unsupported", message: "Updates not supported on this browser." };
    statusEl.textContent = res.message;
    showToast(res.message);
  });
  document.getElementById("input-import-json").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await importAllData(JSON.parse(text));
      appSettings = await getSettings();
      showSuccessAnimation("Backup Restored");
      renderSettingsScreen();
      renderHome();
    } catch (err) {
      alert("Could not import backup: " + err.message);
    }
  });

  // Reminder modal buttons
  document.getElementById("btn-rem-taken").addEventListener("click", async () => {
    if (activeReminder?.med) {
      await markMedicineTaken(
        activeReminder.dateKey,
        activeReminder.med,
        activeReminder.doseIndex,
        activeReminder.scheduledTime
      );
      renderHome();
    } else if (activeReminder) {
      dismissReminderForToday(activeReminder.id, activeReminder.dateKey);
      showSuccessAnimation("Taken");
    }
    document.getElementById("reminder-modal").classList.remove("open");
    activeReminder = null;
  });
  document.getElementById("btn-rem-snooze").addEventListener("click", () => {
    if (activeReminder) {
      snoozeReminder(activeReminder.id, 10);
      triggerHaptic(15);
      showToast("Snoozed for 10 minutes.");
    }
    document.getElementById("reminder-modal").classList.remove("open");
    activeReminder = null;
  });
  document.getElementById("btn-rem-skip").addEventListener("click", async () => {
    if (activeReminder?.med) {
      await markMedicineMissed(
        activeReminder.dateKey,
        activeReminder.med,
        activeReminder.doseIndex,
        activeReminder.scheduledTime
      );
      renderHome();
    } else if (activeReminder) {
      dismissReminderForToday(activeReminder.id, activeReminder.dateKey);
    }
    document.getElementById("reminder-modal").classList.remove("open");
    activeReminder = null;
  });
  document.getElementById("btn-rem-dismiss").addEventListener("click", () => {
    if (activeReminder) {
      dismissReminderForToday(activeReminder.id, activeReminder.dateKey);
    }
    document.getElementById("reminder-modal").classList.remove("open");
    activeReminder = null;
  });

  // Smart Meal modal buttons
  document.getElementById("btn-meal-yes-now").addEventListener("click", async () => {
    await confirmMealEaten(getLocalTimeInputValue(new Date()));
  });
  document.getElementById("btn-meal-yes-diff").addEventListener("click", () => {
    document.getElementById("meal-diff-time-box").classList.remove("hidden");
  });
  document.getElementById("btn-meal-diff-confirm").addEventListener("click", async () => {
    const picked = document.getElementById("meal-diff-time-input").value || getLocalTimeInputValue(new Date());
    await confirmMealEaten(picked);
  });
  document.getElementById("btn-meal-not-yet").addEventListener("click", () => {
    if (activeMealPrompt) {
      snoozeReminder(activeMealPrompt.remId, 30);
      showToast("We will ask again in 30 minutes.");
    }
    document.getElementById("meal-modal").classList.remove("open");
    activeMealPrompt = null;
  });
  document.getElementById("btn-meal-skipped").addEventListener("click", async () => {
    if (activeMealPrompt) {
      const { mealType, dateKey, remId } = activeMealPrompt;
      await putItem("mealPrompts", {
        id: `${dateKey}_${mealType}`,
        dateKey,
        mealType,
        status: "skipped",
        mealTime: "",
        checkSugarAt: null
      });
      await putItem("foodLogs", {
        id: uid(),
        dateKey,
        mealType,
        time: getLocalTimeInputValue(new Date()),
        description: "Skipped",
        status: "skipped",
        photoDataUrl: "",
        createdAt: new Date().toISOString()
      });
      dismissReminderForToday(remId, dateKey);
      showToast(`${mealType} skipped; post-meal check skipped.`);
    }
    document.getElementById("meal-modal").classList.remove("open");
    activeMealPrompt = null;
  });

  // Meal Medicines Check-In modal buttons
  document.getElementById("btn-meal-meds-all-taken").addEventListener("click", async () => {
    if (!activeMealMedsContext) return;
    const { mealKey, dateKey } = activeMealMedsContext;
    const [medicines, medLogs] = await Promise.all([
      getAll("medicines"),
      getByDate("medicineLogs", dateKey)
    ]);
    const groups = groupDosesByMeal(medicines, medLogs, new Date(), appSettings?.mealTimes);
    const unmarked = (groups[mealKey] || []).filter((it) => !it.log);
    for (const it of unmarked) {
      await markMedicineTaken(dateKey, it.med, it.doseIndex, it.timeStr, false);
    }
    document.getElementById("meal-meds-modal").classList.remove("open");
    activeMealMedsContext = null;
    showSuccessAnimation("All Taken");
    renderHome();
  });
  document.getElementById("btn-meal-meds-later").addEventListener("click", () => {
    document.getElementById("meal-meds-modal").classList.remove("open");
    activeMealMedsContext = null;
  });

  window.addEventListener("online", updateOnlineStatus);
  window.addEventListener("offline", updateOnlineStatus);
  updateOnlineStatus();

  await registerServiceWorker();
  await renderHome();
  await refreshWeeklyBackupBanner();

  initCloudSync(
    {
      replaceStoreItems,
      putLocalSettings,
      onRemoteUpdate: async (storeName) => {
        if (storeName === "settings") {
          appSettings = await getSettings();
          setLanguage(appSettings.language);
        }
        refreshActiveScreen();
        refreshDueNowBanner();
      }
    },
    (user) => {
      updateCloudSyncUI(user);
      if (!user) {
        try {
          if (localStorage.getItem("sugarlog_auth_dismissed") !== "1") {
            document.getElementById("auth-modal").classList.add("open");
          }
        } catch {
          // ignore
        }
      }
    }
  ).catch((err) => {
    console.warn("Cloud sync init failed (running offline/local):", err);
  });

  checkReminders();
  setInterval(checkReminders, 20000);
}

if (typeof document !== "undefined") {
  init();
}
