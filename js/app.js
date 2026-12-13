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
  normalizeFoodLog,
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
  buildPeriodReportText,
  buildWhatsAppUrl,
  buildMailtoUrl,
  formatReadableDate,
  formatShortDate,
  formatHistoryDayLabel,
  formatTime12h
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
  subtractMinutesFromHHMM,
  getDayCountSinceStart,
  getActiveMilestone,
  dismissMilestone,
  shouldShowDailyReportReminder,
  dismissDailyReportReminder,
  snoozeDailyReportReminder,
  getEffectiveSugarReminderTimes,
  showBrowserNotification,
  triggerHaptic
} from "./reminders.js";
import { createSwUpdateController } from "./swUpdate.js";
import {
  MEAL_CATEGORIES,
  TIMING_PHASES,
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
let historyDaysRange = 7; // 7 | 15 | 30 | "all"
let reportMode = "daily"; // "daily" | "7d" | "15d" | "30d"
let duePillExpanded = false;
let expandedMealKeys = null; // initialized lazily to current meal window
let expandedHistoryDays = new Set();
let activeReminder = null; // { id, kind, title, body, dateKey, medicineId, doseIndex, scheduledTime }
let activeMealPrompt = null; // { mealType, dateKey, remId }
let activeMealMedsContext = null; // { mealKey, dateKey }
let swUpdater = null;
let currentScreen = "home";
let pendingPinCallback = null;
let adminEditDateKey = "";
let adminCategoryFilter = "all"; // "all" | "sugar" | "meals" | "meds"
let adminSugarModalState = null; // { id, returnScreen }
let adminFoodModalState = null; // { id, photoDataUrl, createdAt, returnScreen }

// ---- Date / Time Helpers ----
export function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getDaysAgoKey(daysAgo = 0, baseDate = new Date()) {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  d.setDate(d.getDate() - Number(daysAgo || 0));
  return getLocalDateKey(d);
}

function shiftDateKey(dateKey, deltaDays = 0) {
  const parts = String(dateKey || "").split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return getLocalDateKey();
  const d = new Date(parts[0], parts[1] - 1, parts[2] + deltaDays);
  return getLocalDateKey(d);
}

function parseDateKeyToLocalDate(dateKey) {
  const parts = String(dateKey || "").split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return new Date();
  return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
}

function getDefaultTimeForSugarSlot(slotKey, dateKey) {
  if (dateKey === getLocalDateKey()) return getLocalTimeInputValue(new Date());
  const configured = appSettings?.sugarReminderTimes?.[slotKey];
  if (configured) return configured;
  return { fasting: "07:30", afterBreakfast: "10:30", afterLunchDinner: "15:00", bedtime: "22:00" }[slotKey] || "08:00";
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
  if (screenName === "admin" && !isAdminUnlocked()) {
    openPinModal(() => showScreen("admin"));
    return;
  }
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
  if (screenName === "admin") renderAdminScreen();
}

// ---- Compact Expandable Due-Now Pill ----
async function refreshDueNowBanner() {
  const todayKey = getLocalDateKey();
  const [medicines, medLogs] = await Promise.all([
    getAll("medicines"),
    getByDate("medicineLogs", todayKey)
  ]);
  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const groups = groupDosesByMeal(medicines, medLogs, now, appSettings?.mealTimes);

  const dueItems = [];
  for (const cat of MEAL_CATEGORIES) {
    for (const item of groups[cat.key]) {
      if (item.log) continue;
      const [hh, mm] = (item.timeStr || "00:00").split(":").map(Number);
      const schedMins = hh * 60 + mm;
      if (nowMins >= schedMins - 15 && nowMins <= schedMins + 60) {
        dueItems.push({ ...item, catLabel: cat.label });
      }
    }
  }

  const wrap = document.getElementById("due-now-pill");
  const toggleBtn = document.getElementById("btn-due-pill-toggle");
  const listEl = document.getElementById("due-pill-list");
  const chevEl = document.getElementById("due-now-chev");

  if (!dueItems.length) {
    wrap.classList.add("hidden");
    duePillExpanded = false;
    return;
  }

  const primaryCat = dueItems[0].catLabel;
  const labelNoun = dueItems.length === 1 ? "med" : "meds";
  document.getElementById("due-now-text").textContent =
    `🔔 ${dueItems.length} ${primaryCat} ${labelNoun} due · Tap to ${duePillExpanded ? "hide" : "expand"}`;
  chevEl.textContent = duePillExpanded ? "▴" : "▾";
  toggleBtn.setAttribute("aria-expanded", String(duePillExpanded));
  listEl.classList.toggle("hidden", !duePillExpanded);

  listEl.innerHTML = "";
  for (const item of dueItems) {
    const row = document.createElement("div");
    row.className = "due-pill-item";
    const bfBadge = item.timingPhase === TIMING_PHASES.BEFORE_FOOD ? `<span class="badge-before-food">Before Food</span>` : "";
    row.innerHTML = `
      <div style="min-width:0; flex:1;">
        <div><strong>${escapeHtml(item.med.name)}</strong> · ${escapeHtml(item.med.dose)} ${bfBadge}</div>
        <div class="muted" style="font-size:12px;">${escapeHtml(formatTime12h(item.timeStr))}</div>
      </div>
      <button class="btn btn-success btn-sm" type="button" style="min-height:44px; padding:4px 10px;">✓ Taken</button>
    `;
    row.querySelector("button").addEventListener("click", async () => {
      await markMedicineTaken(todayKey, item.med, item.doseIndex, item.timeStr);
      renderHome();
    });
    listEl.appendChild(row);
  }

  wrap.classList.remove("hidden");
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

  // Update Progress Ring (r=30 -> circumference 188.50)
  const totalTasks = 4 + totalDoses;
  const doneTasks = readingsDone + takenDoses;
  const pct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
  const circumference = 188.5;
  const offset = circumference - (pct / 100) * circumference;
  document.getElementById("progress-ring-fg").style.strokeDashoffset = String(offset);
  document.getElementById("progress-ring-pct").textContent = `${pct}%`;
  document.getElementById("home-progress-sub").textContent = `${readingsDone}/4 readings · ${takenDoses}/${totalDoses} medicines`;

  // Update Next Dose compact top strip (using timeStr formatted in 12h time!)
  const pendingDoses = [];
  for (const cat of MEAL_CATEGORIES) {
    for (const item of mealGroups[cat.key]) {
      if (!item.log) pendingDoses.push(item);
    }
  }
  pendingDoses.sort((a, b) => a.schedMins - b.schedMins);
  const nextStrip = document.getElementById("home-next-dose-strip");
  if (pendingDoses.length > 0) {
    const nextItem = pendingDoses[0];
    nextStrip.textContent = `Next: ${formatTime12h(nextItem.timeStr)} · ${nextItem.med?.name || "Medicine"}`;
  } else {
    nextStrip.textContent = totalDoses > 0 ? "All doses logged ✓" : "No medicines scheduled";
  }

  // Update Journey Bento Tile & Milestone Banner
  const startDate = appSettings.trackingStartDate || "2026-12-12";
  const dayCount = getDayCountSinceStart(startDate, now);
  document.getElementById("bento-day-val").textContent = `Day ${dayCount}`;
  document.getElementById("bento-day-sub").textContent = `Since ${formatReadableDate(startDate)}`;

  const milestone = getActiveMilestone(dayCount);
  const milestoneBtn = document.getElementById("milestone-banner");
  if (milestone) {
    document.getElementById("milestone-banner-text").textContent = milestone.label;
    milestoneBtn.dataset.mode = milestone.mode;
    milestoneBtn.dataset.key = milestone.key;
    milestoneBtn.classList.remove("hidden");
  } else {
    milestoneBtn.classList.add("hidden");
  }

  // Ephemeral 5:00 PM Daily Report Reminder
  const dailyRemBox = document.getElementById("daily-report-reminder");
  dailyRemBox.classList.toggle("hidden", !shouldShowDailyReportReminder(now, todayKey));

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
    const tStr = latestReading.dateTime ? formatTime12h(latestReading.dateTime.slice(11, 16)) : "";
    document.getElementById("sugar-hero-sub").textContent = `${slotObj ? t(slotObj.labelKey) : ""} ${tStr ? "· " + tStr : ""}`.trim();

    const barsEl = document.getElementById("sugar-hero-bars");
    barsEl.innerHTML = SUGAR_SLOTS.map((s) => {
      const entry = sugarLogs.find((l) => l.slot === s.key);
      const val = entry ? Number(entry.value) : 0;
      const h = entry ? Math.max(8, Math.min(38, Math.round((val / 300) * 38))) : 6;
      const st = entry ? evaluateSugarStatus(val, ranges) : "neutral";
      const color = st === "red" ? "#ef4444" : st === "yellow" ? "#eab308" : st === "green" ? "#22c55e" : "#94a3b8";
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

  if (!medicines.length) {
    medsListEl.innerHTML = `<div class="card muted">${escapeHtml(t("noMedsYet"))}</div>`;
    refreshDueNowBanner();
    return;
  }

  // Initialize expandedMealKeys lazily to ONLY the current meal window
  if (!expandedMealKeys) {
    expandedMealKeys = new Set([activePeriod]);
  }

  for (const cat of MEAL_CATEGORIES) {
    const items = mealGroups[cat.key];
    if (!items.length) continue;

    const unmarked = items.filter((it) => !it.log);
    const allDone = unmarked.length === 0;
    const isNow = cat.key === activePeriod && !allDone;
    const isExpanded = expandedMealKeys.has(cat.key);

    const groupCard = document.createElement("div");
    groupCard.className = `meal-med-group ${isNow ? "meal-now" : ""} ${allDone ? "meal-complete" : ""}`;

    const statusBadge = allDone
      ? `<span class="badge badge-taken">All done ✓</span>`
      : isNow
      ? `<span class="badge badge-due">${unmarked.length} left · Now</span>`
      : `<span class="muted" style="font-size:13px;">${unmarked.length} left</span>`;

    groupCard.innerHTML = `
      <button class="meal-med-toggle" type="button" aria-expanded="${isExpanded}">
        <div class="meal-med-title"><span>${cat.icon}</span><span>${escapeHtml(cat.label)}</span></div>
        <div style="display:flex; align-items:center; gap:6px;">
          ${statusBadge}
          <span aria-hidden="true">${isExpanded ? "▴" : "▾"}</span>
        </div>
      </button>
      <div class="meal-med-body ${isExpanded ? "" : "hidden"}">
        ${
          unmarked.length >= 2
            ? `<button class="btn btn-success btn-sm btn-block btn-all-meal" type="button">✓ All ${escapeHtml(cat.label)} Taken</button>`
            : ""
        }
        <div class="meal-med-rows" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
    `;

    groupCard.querySelector(".meal-med-toggle").addEventListener("click", () => {
      if (expandedMealKeys.has(cat.key)) expandedMealKeys.delete(cat.key);
      else expandedMealKeys.add(cat.key);
      renderHome();
    });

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
    const renderMedRow = (item) => {
      const row = document.createElement("div");
      const rowCls = item.state === "taken" ? "is-taken" : item.state === "missed" ? "is-missed" : "";
      row.className = `med-compact-row ${rowCls}`;
      const bfTag =
        item.timingPhase === TIMING_PHASES.BEFORE_FOOD
          ? `<span class="badge-before-food">Before Food</span>`
          : "";

      if (item.log) {
        const badge =
          item.state === "taken"
            ? `<span class="badge badge-taken">✓ ${escapeHtml(formatTime12h(item.log.takenAt))}</span>`
            : `<span class="badge badge-missed">✕ Missed</span>`;
        row.innerHTML = `
          <div class="med-compact-info">
            <div class="med-compact-name"><span>${escapeHtml(item.med.name)}</span>${bfTag}</div>
            <div class="med-compact-meta">${escapeHtml(item.med.dose)} · ${badge}</div>
          </div>
          <div class="med-compact-actions">
            <button class="btn btn-secondary btn-sm btn-undo" type="button">Undo</button>
          </div>
        `;
        row.querySelector(".btn-undo").addEventListener("click", async () => {
          await undoMedicineLog(item.log.id);
          renderHome();
        });
      } else {
        row.innerHTML = `
          <div class="med-compact-info">
            <div class="med-compact-name"><span>${escapeHtml(item.med.name)}</span>${bfTag}</div>
            <div class="med-compact-meta">${escapeHtml(item.med.dose)} · ${escapeHtml(formatTime12h(item.timeStr))}</div>
          </div>
          <div class="med-compact-actions">
            <button class="btn-compact-pill btn-success btn-taken" type="button" aria-label="Mark ${escapeHtml(item.med.name)} taken">✓</button>
            <button class="btn-compact-pill btn-missed-outline btn-missed" type="button" aria-label="Mark ${escapeHtml(item.med.name)} missed">✕</button>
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
      return row;
    };

    const beforeFoodItems = items.filter((it) => it.timingPhase === TIMING_PHASES.BEFORE_FOOD);
    const regularItems = items.filter((it) => it.timingPhase !== TIMING_PHASES.BEFORE_FOOD);

    if (beforeFoodItems.length > 0) {
      const bfHeader = document.createElement("div");
      bfHeader.style.cssText = "font-size:12px; font-weight:800; color:var(--before-food-text); background:var(--before-food-bg); border:1px solid var(--before-food-border); border-radius:8px; padding:4px 8px; margin-top:2px;";
      bfHeader.textContent = "⏰ Before Food (Take First)";
      rowsEl.appendChild(bfHeader);
      for (const item of beforeFoodItems) rowsEl.appendChild(renderMedRow(item));
    }

    if (beforeFoodItems.length > 0 && regularItems.length > 0) {
      const mealHeader = document.createElement("div");
      mealHeader.className = "muted";
      mealHeader.style.cssText = "font-size:12px; font-weight:700; margin-top:4px;";
      mealHeader.textContent = "🍽️ With Meal / Insulin";
      rowsEl.appendChild(mealHeader);
    }

    for (const item of regularItems) {
      rowsEl.appendChild(renderMedRow(item));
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
  dismissReminderForToday(`med_bf_${med.id}_${doseIndex}_${dateKey}`, dateKey);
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
  dismissReminderForToday(`med_bf_${med.id}_${doseIndex}_${dateKey}`, dateKey);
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
  const unlocked = isAdminUnlocked();
  const dateGroup = document.getElementById("food-admin-date-group");
  const dateInput = document.getElementById("food-date");
  if (dateGroup) dateGroup.classList.toggle("hidden", !unlocked);
  const todayKey = getLocalDateKey();
  if (dateInput && !dateInput.value) dateInput.value = todayKey;

  document.getElementById("food-time").value = getLocalTimeInputValue(new Date());
  const targetKey = unlocked && dateInput?.value ? dateInput.value : todayKey;
  const headingEl = document.getElementById("today-meals-heading");
  if (headingEl) {
    headingEl.textContent = targetKey === todayKey ? t("todayMealsTitle") : `Meals for ${formatReadableDate(targetKey)}`;
  }

  const meals = (await getByDate("foodLogs", targetKey)).filter((m) => m.dateKey === targetKey);
  meals.sort((a, b) => (b.time || "").localeCompare(a.time || ""));

  const list = document.getElementById("today-meals-list");
  list.innerHTML = "";
  if (!meals.length) {
    list.innerHTML = `<div class="card muted">${escapeHtml(targetKey === todayKey ? t("noMealsToday") : `No meals logged for ${formatReadableDate(targetKey)}.`)}</div>`;
    return;
  }

  for (const m of meals) {
    const card = document.createElement("div");
    card.className = "card";
    const desc = m.status === "skipped" ? "Skipped" : m.description;
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:start; gap:8px;">
        <div>
          <div class="card-title">${escapeHtml(m.mealType)} · ${escapeHtml(formatTime12h(m.time || "") || m.time || "")}</div>
          <div>${escapeHtml(desc)}</div>
        </div>
        <div style="display:flex; gap:6px; flex-shrink:0;">
          ${unlocked ? `<button class="btn btn-secondary btn-sm btn-edit-meal" type="button">${escapeHtml(t("editBtn"))}</button>` : ""}
          <button class="btn btn-danger btn-sm btn-del-meal" type="button">${escapeHtml(t("deleteBtn"))}</button>
        </div>
      </div>
      ${m.photoDataUrl ? `<img class="food-thumb" src="${m.photoDataUrl}" alt="Meal photo" />` : ""}
    `;
    const editBtn = card.querySelector(".btn-edit-meal");
    if (editBtn) {
      editBtn.addEventListener("click", () => {
        openAdminFoodModal({ existing: m, dateKey: m.dateKey, returnScreen: "food" });
      });
    }
    card.querySelector(".btn-del-meal").addEventListener("click", async () => {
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

  const dateInput = document.getElementById("food-date");
  const dateKey = isAdminUnlocked() && dateInput?.value ? dateInput.value : getLocalDateKey();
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
      const slotTimes = med.slots
        .filter((s) => s.meal === cat.key)
        .map((s) => formatTime12h(s.time))
        .join(", ");
      const bfTag =
        med.timingPhase === TIMING_PHASES.BEFORE_FOOD
          ? `<span class="badge-before-food">Before Food</span>`
          : "";
      const row = document.createElement("div");
      row.className = "med-compact-row";
      row.innerHTML = `
        <div class="med-compact-info">
          <div class="med-compact-name"><span>${escapeHtml(med.name)}</span>${bfTag}</div>
          <div class="med-compact-meta">${escapeHtml(med.type)} · <strong>${escapeHtml(med.dose)}</strong> · ${escapeHtml(slotTimes)}</div>
        </div>
        ${isCaregiver ? `<button class="btn btn-danger btn-sm" type="button">${escapeHtml(t("deleteBtn"))}</button>` : ""}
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
  const timingPhase = document.getElementById("med-timing-phase")?.value || TIMING_PHASES.WITH_MEAL;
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
    return {
      meal: mealKey,
      time: val,
      timingPhase: mealKey === "bedtime" && timingPhase === TIMING_PHASES.WITH_MEAL ? TIMING_PHASES.BEDTIME : timingPhase
    };
  });

  await putItem("medicines", {
    id: uid(),
    name,
    type,
    dose,
    timingPhase,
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

// ---- Screen 5: History (Mobile-First KPI Strip + Expandable Day Timeline) ----
async function renderHistoryScreen() {
  document.getElementById("btn-hist-7").classList.toggle("active", historyDaysRange === 7);
  document.getElementById("btn-hist-15").classList.toggle("active", historyDaysRange === 15);
  document.getElementById("btn-hist-30").classList.toggle("active", historyDaysRange === 30);
  document.getElementById("btn-hist-all").classList.toggle("active", historyDaysRange === "all");

  const unlocked = isAdminUnlocked();
  document.getElementById("btn-hist-admin-any-day")?.classList.toggle("hidden", !unlocked);

  const [allSugar, allFood, allMeds, allMedLogs] = await Promise.all([
    getAll("sugarLogs"),
    getAll("foodLogs"),
    getAll("medicines"),
    getAll("medicineLogs")
  ]);

  const startDate = appSettings.trackingStartDate || "2026-12-12";
  let cutoffKey = startDate;
  if (historyDaysRange !== "all") {
    const rolling = getDaysAgoKey(Number(historyDaysRange) - 1);
    cutoffKey = rolling > startDate ? rolling : startDate;
  }

  const recentSugar = allSugar.filter((s) => s.dateKey >= cutoffKey);

  // Compute 3-Tile KPI Strip
  const vals = recentSugar.map((s) => Number(s.value)).filter((n) => !Number.isNaN(n));
  const ranges = appSettings.ranges;
  const hasAnyRange =
    ranges && (ranges.redLow !== null || ranges.greenMin !== null || ranges.greenMax !== null || ranges.redHigh !== null);

  const avgEl = document.getElementById("kpi-avg-val");
  const tirEl = document.getElementById("kpi-tir-val");
  const mmEl = document.getElementById("kpi-minmax-val");

  if (vals.length) {
    const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    avgEl.textContent = `${avg}`;
    mmEl.textContent = `${min}–${max}`;
    if (hasAnyRange) {
      const inCnt = vals.filter((v) => evaluateSugarStatus(v, ranges) === "green").length;
      tirEl.textContent = `${Math.round((inCnt / vals.length) * 100)}%`;
    } else {
      tirEl.textContent = "--";
    }
  } else {
    avgEl.textContent = "--";
    tirEl.textContent = "--";
    mmEl.textContent = "--";
  }

  const chartEl = document.getElementById("history-chart");
  chartEl.innerHTML = recentSugar.length
    ? renderSugarChartSvg(recentSugar, ranges)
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

  const slotShort = [
    { key: "fasting", short: "F" },
    { key: "afterBreakfast", short: "AB" },
    { key: "afterLunchDinner", short: "AL" },
    { key: "bedtime", short: "BT" }
  ];

  for (const dk of days) {
    const daySugar = recentSugar.filter((s) => s.dateKey === dk);
    const dayFood = allFood.filter((f) => f.dateKey === dk);
    const dayMeds = allMedLogs.filter((m) => m.dateKey === dk && m.status === "taken");
    const isExpanded = expandedHistoryDays.has(dk);

    const dayVals = daySugar.map((s) => Number(s.value)).filter((n) => !Number.isNaN(n));
    const dayAvg = dayVals.length ? Math.round(dayVals.reduce((a, b) => a + b, 0) / dayVals.length) : "--";

    const pillsHtml = slotShort
      .map(({ key, short }) => {
        const entry = daySugar
          .filter((s) => s.slot === key)
          .sort((a, b) => (b.dateTime || "").localeCompare(a.dateTime || ""))[0];
        if (!entry) return `<span class="sugar-mini-pill">${short} --</span>`;
        const st = evaluateSugarStatus(Number(entry.value), ranges);
        const cls = st !== "neutral" ? `status-${st}` : "";
        return `<span class="sugar-mini-pill ${cls}">${short} ${escapeHtml(entry.value)}</span>`;
      })
      .join("");

    const foodHtml = dayFood.length
      ? dayFood.map((f) => `${escapeHtml(f.mealType)}: ${escapeHtml(f.status === "skipped" ? "Skipped" : f.description)}`).join("; ")
      : "None logged";
    const medsHtml = dayMeds.length
      ? dayMeds
          .map((ml) => {
            const m = allMeds.find((x) => x.id === ml.medicineId);
            return `${escapeHtml(m ? m.name : "Medicine")} (${escapeHtml(formatTime12h(ml.takenAt))})`;
          })
          .join(", ")
      : "None logged";

    let adminSectionHtml = "";
    if (unlocked) {
      const sortedDaySugar = [...daySugar].sort((a, b) => (a.dateTime || "").localeCompare(b.dateTime || ""));
      const sortedDayFood = [...dayFood].sort((a, b) => (a.time || "").localeCompare(b.time || ""));
      const slotMap = { fasting: "Fasting", afterBreakfast: "After Breakfast", afterLunchDinner: "After Lunch / Dinner", bedtime: "Bedtime" };
      const sugarRows = sortedDaySugar.length
        ? sortedDaySugar
            .map(
              (s) => `
                <div class="hist-entry-row">
                  <span><strong>${escapeHtml(slotMap[s.slot] || s.slot)}:</strong> ${escapeHtml(s.value)} mg/dL (${escapeHtml(formatTime12h(s.dateTime ? s.dateTime.slice(11, 16) : ""))})</span>
                  <button class="btn btn-secondary btn-sm hist-edit-sugar" data-id="${escapeHtml(s.id)}" type="button">Edit</button>
                </div>`
            )
            .join("")
        : `<div class="muted">No sugar readings on this day.</div>`;
      const mealRows = sortedDayFood.length
        ? sortedDayFood
            .map(
              (f) => `
                <div class="hist-entry-row">
                  <span><strong>${escapeHtml(f.mealType)} (${escapeHtml(formatTime12h(f.time || ""))}):</strong> ${escapeHtml(f.status === "skipped" ? "Skipped" : f.description)}</span>
                  <button class="btn btn-secondary btn-sm hist-edit-food" data-id="${escapeHtml(f.id)}" type="button">Edit</button>
                </div>`
            )
            .join("")
        : `<div class="muted">No meals logged on this day.</div>`;

      adminSectionHtml = `
        <div class="hist-timeline-section">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:4px;">
            <strong>🩸 Sugar Readings</strong>
            <button class="btn btn-primary btn-sm hist-add-sugar" type="button">+ Add Sugar</button>
          </div>
          ${sugarRows}
        </div>
        <div class="hist-timeline-section">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:4px;">
            <strong>🍽️ Meals</strong>
            <button class="btn btn-primary btn-sm hist-add-food" type="button">+ Add Meal</button>
          </div>
          ${mealRows}
        </div>
        <div class="hist-timeline-section">
          <div><strong>💊 Medicines taken:</strong> ${medsHtml}</div>
          <div class="btn-row" style="margin-top:8px;">
            <button class="btn btn-primary btn-sm btn-admin-open-day" type="button">Edit Day in Admin Tab</button>
            <button class="btn btn-secondary btn-sm btn-share-day" type="button">Share This Day's Report</button>
          </div>
        </div>
      `;
    } else {
      adminSectionHtml = `
        <div><strong>Meals:</strong> ${foodHtml}</div>
        <div><strong>Medicines taken:</strong> ${medsHtml}</div>
        <button class="btn btn-secondary btn-sm btn-share-day" type="button" style="margin-top:4px;">Share This Day's Report</button>
      `;
    }

    const card = document.createElement("div");
    card.className = "hist-day-card";
    card.innerHTML = `
      <button class="hist-day-header" type="button" aria-expanded="${isExpanded}">
        <div class="hist-day-top">
          <span>${escapeHtml(formatHistoryDayLabel(dk))} · Avg ${dayAvg}</span>
          <span aria-hidden="true">${isExpanded ? "▴" : "▾"}</span>
        </div>
        <div class="hist-sugar-pills">${pillsHtml}</div>
      </button>
      <div class="hist-day-details ${isExpanded ? "" : "hidden"}">
        ${adminSectionHtml}
      </div>
    `;

    card.querySelector(".hist-day-header").addEventListener("click", () => {
      if (expandedHistoryDays.has(dk)) expandedHistoryDays.delete(dk);
      else expandedHistoryDays.add(dk);
      renderHistoryScreen();
    });

    card.querySelector(".btn-share-day").addEventListener("click", () => {
      reportMode = "daily";
      document.getElementById("report-date").value = dk;
      showScreen("report");
    });

    if (unlocked) {
      card.querySelector(".btn-admin-open-day")?.addEventListener("click", () => {
        adminEditDateKey = dk;
        showScreen("admin");
      });
      card.querySelector(".hist-add-sugar")?.addEventListener("click", () => {
        openAdminSugarModal({ dateKey: dk, returnScreen: "history" });
      });
      card.querySelector(".hist-add-food")?.addEventListener("click", () => {
        openAdminFoodModal({ dateKey: dk, returnScreen: "history" });
      });
      card.querySelectorAll(".hist-edit-sugar").forEach((btn) => {
        btn.addEventListener("click", () => {
          const item = daySugar.find((s) => s.id === btn.dataset.id);
          if (item) openAdminSugarModal({ existing: item, dateKey: dk, returnScreen: "history" });
        });
      });
      card.querySelectorAll(".hist-edit-food").forEach((btn) => {
        btn.addEventListener("click", () => {
          const item = dayFood.find((f) => f.id === btn.dataset.id);
          if (item) openAdminFoodModal({ existing: item, dateKey: dk, returnScreen: "history" });
        });
      });
    }

    daysEl.appendChild(card);
  }
}

// ---- Screen 6: Reports (Daily / 7 Days / 15 Days / 1 Month) ----
async function buildReportForDate(dateKey) {
  const [rawSugarLogs, rawFoodLogs] = await Promise.all([
    getByDate("sugarLogs", dateKey),
    getByDate("foodLogs", dateKey)
  ]);

  // Strictly filter to only the selected dateKey so days never mix
  const sugarLogs = rawSugarLogs.filter((s) => s.dateKey === dateKey);
  const foodLogs = rawFoodLogs.filter((f) => f.dateKey === dateKey);

  const sugarBySlot = {};
  for (const s of sugarLogs) {
    sugarBySlot[s.slot] = s;
  }

  return buildDailyReportText({
    dateKey,
    patientName: appSettings.patientName,
    sugarBySlot,
    meals: foodLogs
  });
}

async function buildPeriodReport(daysCount) {
  const endKey = getLocalDateKey();
  const startSetting = appSettings.trackingStartDate || "2026-12-12";
  const rollingStart = getDaysAgoKey(daysCount - 1);
  const startKey = rollingStart > startSetting ? rollingStart : startSetting;

  const allSugar = await getAll("sugarLogs");
  const periodSugars = allSugar.filter((s) => s.dateKey >= startKey && s.dateKey <= endKey);
  const vals = periodSugars.map((s) => Number(s.value)).filter((n) => !Number.isNaN(n));
  const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;

  return {
    dateKey: endKey,
    avg,
    text: buildPeriodReportText({
      daysCount,
      startDateKey: startKey,
      endDateKey: endKey,
      patientName: appSettings.patientName,
      sugarReadings: periodSugars,
      ranges: appSettings.ranges
    })
  };
}

async function renderReportScreen() {
  document.getElementById("btn-rep-daily").classList.toggle("active", reportMode === "daily");
  document.getElementById("btn-rep-7d").classList.toggle("active", reportMode === "7d");
  document.getElementById("btn-rep-15d").classList.toggle("active", reportMode === "15d");
  document.getElementById("btn-rep-30d").classList.toggle("active", reportMode === "30d");
  document.getElementById("report-date-group").classList.toggle("hidden", reportMode !== "daily");

  let text = "";
  let dateKey = getLocalDateKey();
  let gaugeAvg = null;
  let gaugeLabel = "Average";

  const dateHeaderEl = document.getElementById("report-selected-date-label");
  const emptyWarnEl = document.getElementById("report-empty-warn");

  if (reportMode === "daily") {
    const dateInput = document.getElementById("report-date");
    if (!dateInput.value) dateInput.value = dateKey;
    dateKey = dateInput.value;
    text = await buildReportForDate(dateKey);
    const daySugars = (await getByDate("sugarLogs", dateKey)).filter((x) => x.dateKey === dateKey);
    dateHeaderEl.textContent = `Showing report for: ${formatReadableDate(dateKey)}`;
    if (daySugars.length) {
      gaugeAvg = daySugars.reduce((s, x) => s + Number(x.value || 0), 0) / daySugars.length;
      gaugeLabel = "Daily Avg";
      emptyWarnEl.classList.add("hidden");
    } else {
      emptyWarnEl.textContent = `No sugar readings logged for ${formatReadableDate(dateKey)}.`;
      emptyWarnEl.classList.remove("hidden");
    }
  } else {
    const daysCount = reportMode === "30d" ? 30 : reportMode === "15d" ? 15 : 7;
    const period = await buildPeriodReport(daysCount);
    dateKey = period.dateKey;
    text = period.text;
    gaugeAvg = period.avg;
    gaugeLabel = daysCount === 30 ? "1-Month Avg" : `${daysCount}-Day Avg`;
    dateHeaderEl.textContent = daysCount === 30 ? "1-Month Summary" : `${daysCount}-Day Summary`;
    emptyWarnEl.classList.add("hidden");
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
  const startInp = document.getElementById("set-tracking-start");
  if (startInp) startInp.value = appSettings.trackingStartDate || "2026-12-12";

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

function syncAdminUI() {
  const unlocked = isAdminUnlocked();
  document.getElementById("nav-admin-tab")?.classList.toggle("hidden", !unlocked);
  document.querySelector(".bottom-nav")?.classList.toggle("admin-nav-active", unlocked);
  document.getElementById("food-admin-date-group")?.classList.toggle("hidden", !unlocked);
  document.getElementById("btn-hist-admin-any-day")?.classList.toggle("hidden", !unlocked);
  applyAdminSettingsLockUI();
  if (!unlocked && currentScreen === "admin") {
    showScreen("home");
    return;
  }
  if (["food", "history", "medicines", "settings", "admin"].includes(currentScreen)) {
    refreshActiveScreen();
  }
}

function lockAdminSession() {
  setAdminUnlocked(false);
  document.getElementById("admin-sugar-modal")?.classList.remove("open");
  document.getElementById("admin-food-modal")?.classList.remove("open");
  syncAdminUI();
  showToast("Admin mode locked.");
}

function updateAdminSugarModalStatus() {
  const box = document.getElementById("admin-sugar-modal-status");
  if (!box) return;
  const val = Number(document.getElementById("admin-sugar-value").value);
  if (!val || Number.isNaN(val)) {
    box.className = "alert hidden";
    box.textContent = "";
    return;
  }
  const st = evaluateSugarStatus(val, appSettings?.ranges);
  box.className = "alert";
  if (st === "red") {
    box.classList.add("alert-red");
    box.innerHTML = `${escapeHtml(t("statusRed"))} (${val} mg/dL). <strong>${escapeHtml(t("contactDoctorAlert"))}</strong>`;
  } else if (st === "yellow") {
    box.classList.add("alert-yellow");
    box.textContent = `${t("statusYellow")} (${val} mg/dL).`;
  } else if (st === "green") {
    box.classList.add("alert-green");
    box.textContent = `${t("statusGreen")} (${val} mg/dL).`;
  } else {
    box.classList.add("alert-info");
    box.textContent = `${t("statusNeutral")} (${val} mg/dL).`;
  }
}

function openAdminSugarModal({ slotKey = "fasting", dateKey = getLocalDateKey(), existing = null, returnScreen = currentScreen } = {}) {
  if (!isAdminUnlocked()) {
    openPinModal(() => openAdminSugarModal({ slotKey, dateKey, existing, returnScreen }));
    return;
  }
  const chosenDate = existing?.dateKey || dateKey || getLocalDateKey();
  const chosenSlot = existing?.slot || slotKey || "fasting";
  const chosenTime = existing?.dateTime && existing.dateTime.length >= 16
    ? existing.dateTime.slice(11, 16)
    : getDefaultTimeForSugarSlot(chosenSlot, chosenDate);

  adminSugarModalState = {
    id: existing?.id || null,
    createdAt: existing?.createdAt || null,
    returnScreen
  };

  document.getElementById("admin-sugar-modal-title").textContent = existing ? "Edit Sugar Reading" : "Add Sugar Reading";
  document.getElementById("admin-sugar-date").value = chosenDate;
  document.getElementById("admin-sugar-time").value = chosenTime;
  document.getElementById("admin-sugar-slot").value = chosenSlot;
  document.getElementById("admin-sugar-value").value = existing ? existing.value : "";
  document.getElementById("admin-sugar-note").value = existing?.note || "";
  document.getElementById("btn-admin-sugar-delete").classList.toggle("hidden", !existing);
  updateAdminSugarModalStatus();

  document.getElementById("admin-sugar-modal").classList.add("open");
  setTimeout(() => document.getElementById("admin-sugar-value").focus(), 40);
}

async function handleAdminSugarSubmit(e) {
  e.preventDefault();
  if (!isAdminUnlocked()) return;
  const dateKey = document.getElementById("admin-sugar-date").value || getLocalDateKey();
  const time = document.getElementById("admin-sugar-time").value || "08:00";
  const slot = document.getElementById("admin-sugar-slot").value;
  const value = Number(document.getElementById("admin-sugar-value").value);
  const note = document.getElementById("admin-sugar-note").value.trim();
  if (!value || Number.isNaN(value)) return;

  await putItem("sugarLogs", {
    id: adminSugarModalState?.id || uid(),
    dateKey,
    slot,
    value,
    dateTime: `${dateKey}T${time}`,
    note,
    createdAt: adminSugarModalState?.createdAt || new Date().toISOString()
  });

  if (dateKey === getLocalDateKey()) {
    dismissReminderForToday(`sugar_${slot}_${dateKey}`, dateKey);
  }
  adminEditDateKey = dateKey;
  document.getElementById("admin-sugar-modal").classList.remove("open");
  adminSugarModalState = null;
  showSuccessAnimation(`${value} mg/dL`);
  refreshActiveScreen();
}

function openAdminFoodModal({ dateKey = getLocalDateKey(), existing = null, returnScreen = currentScreen } = {}) {
  if (!isAdminUnlocked()) {
    openPinModal(() => openAdminFoodModal({ dateKey, existing, returnScreen }));
    return;
  }
  const chosenDate = existing?.dateKey || dateKey || getLocalDateKey();
  const norm = existing ? normalizeFoodLog(existing) : null;
  const photo = norm?.photoDataUrl || "";

  adminFoodModalState = {
    id: norm?.id || null,
    photoDataUrl: photo,
    createdAt: norm?.createdAt || null,
    returnScreen
  };

  document.getElementById("admin-food-modal-title").textContent = norm ? "Edit Meal" : "Add Meal";
  document.getElementById("admin-food-date").value = chosenDate;
  document.getElementById("admin-food-time").value = norm?.time || getLocalTimeInputValue(new Date());
  document.getElementById("admin-food-meal-type").value = norm?.mealType || "Breakfast";
  document.getElementById("admin-food-status").value = norm?.status || "eaten";
  document.getElementById("admin-food-desc").value = norm ? (norm.description || "") : "";
  document.getElementById("admin-food-photo").value = "";

  const prev = document.getElementById("admin-food-photo-preview");
  const removeBtn = document.getElementById("btn-admin-food-remove-photo");
  if (photo) {
    prev.src = photo;
    prev.classList.remove("hidden");
    removeBtn.classList.remove("hidden");
  } else {
    prev.classList.add("hidden");
    removeBtn.classList.add("hidden");
  }
  document.getElementById("btn-admin-food-delete").classList.toggle("hidden", !norm);
  document.getElementById("admin-food-modal").classList.add("open");
}

async function handleAdminFoodSubmit(e) {
  e.preventDefault();
  if (!isAdminUnlocked()) return;
  const dateKey = document.getElementById("admin-food-date").value || getLocalDateKey();
  const time = document.getElementById("admin-food-time").value || "08:30";
  const mealType = document.getElementById("admin-food-meal-type").value;
  const status = document.getElementById("admin-food-status").value || "eaten";
  const rawDesc = document.getElementById("admin-food-desc").value.trim();
  const description = status === "skipped" ? rawDesc || "Skipped" : rawDesc;
  if (!description) return;

  await putItem("foodLogs", {
    id: adminFoodModalState?.id || uid(),
    dateKey,
    mealType,
    time,
    description,
    status,
    photoDataUrl: adminFoodModalState?.photoDataUrl || "",
    createdAt: adminFoodModalState?.createdAt || new Date().toISOString()
  });

  if (MEAL_CHECK_LIST.includes(mealType)) {
    const checkSugarAt =
      status === "skipped" ? null : addMinutesToHHMM(time, appSettings?.postMealGapMinutes || 120);
    await putItem("mealPrompts", {
      id: `${dateKey}_${mealType}`,
      dateKey,
      mealType,
      status,
      mealTime: status === "skipped" ? "" : time,
      checkSugarAt
    });
  }

  adminEditDateKey = dateKey;
  document.getElementById("admin-food-modal").classList.remove("open");
  adminFoodModalState = null;
  showSuccessAnimation("Meal Saved");
  refreshActiveScreen();
}

async function renderAdminScreen() {
  const unlocked = isAdminUnlocked();
  document.getElementById("admin-screen-locked")?.classList.toggle("hidden", unlocked);
  document.getElementById("admin-editor-body")?.classList.toggle("hidden", !unlocked);
  if (!unlocked) return;

  const todayKey = getLocalDateKey();
  const yesterdayKey = getDaysAgoKey(1);
  if (!adminEditDateKey) adminEditDateKey = todayKey;

  const dateInput = document.getElementById("admin-edit-date");
  if (dateInput) dateInput.value = adminEditDateKey;
  document.getElementById("admin-date-readable").textContent = formatReadableDate(adminEditDateKey);
  document.getElementById("btn-admin-yesterday")?.classList.toggle("active", adminEditDateKey === yesterdayKey);
  document.getElementById("btn-admin-today")?.classList.toggle("active", adminEditDateKey === todayKey);

  // Category visibility & segmented toggle
  const cats = ["all", "sugar", "meals", "meds"];
  for (const c of cats) {
    document.getElementById(`btn-admin-cat-${c}`)?.classList.toggle("active", adminCategoryFilter === c);
  }
  document.getElementById("admin-sugar-section").classList.toggle("hidden", adminCategoryFilter !== "all" && adminCategoryFilter !== "sugar");
  document.getElementById("admin-food-section").classList.toggle("hidden", adminCategoryFilter !== "all" && adminCategoryFilter !== "meals");
  document.getElementById("admin-meds-section").classList.toggle("hidden", adminCategoryFilter !== "all" && adminCategoryFilter !== "meds");

  const [rawSugar, rawFood, medicines, rawMedLogs] = await Promise.all([
    getByDate("sugarLogs", adminEditDateKey),
    getByDate("foodLogs", adminEditDateKey),
    getAll("medicines"),
    getByDate("medicineLogs", adminEditDateKey)
  ]);

  const daySugar = rawSugar.filter((s) => s.dateKey === adminEditDateKey);
  const dayFood = rawFood.filter((f) => f.dateKey === adminEditDateKey).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
  const dayMedLogs = rawMedLogs.filter((m) => m.dateKey === adminEditDateKey);
  const ranges = appSettings?.ranges;

  // 1. Render Sugar slots for selected date
  const sugarListEl = document.getElementById("admin-sugar-list");
  sugarListEl.innerHTML = "";
  for (const slot of SUGAR_SLOTS) {
    const slotReadings = daySugar
      .filter((s) => s.slot === slot.key)
      .sort((a, b) => (a.dateTime || "").localeCompare(b.dateTime || ""));
    if (!slotReadings.length) {
      const row = document.createElement("div");
      row.className = "admin-row";
      row.innerHTML = `
        <div class="admin-row-info">
          <div class="card-title">${escapeHtml(t(slot.labelKey))}</div>
          <div class="muted">Not logged</div>
        </div>
        <div class="admin-row-actions">
          <button class="btn btn-primary btn-sm btn-add-slot" type="button">+ Add</button>
        </div>
      `;
      row.querySelector(".btn-add-slot").addEventListener("click", () => {
        openAdminSugarModal({ slotKey: slot.key, dateKey: adminEditDateKey, returnScreen: "admin" });
      });
      sugarListEl.appendChild(row);
    } else {
      for (const r of slotReadings) {
        const st = evaluateSugarStatus(Number(r.value), ranges);
        const badgeCls = st === "red" ? "badge-missed" : st === "yellow" ? "badge-upcoming" : st === "green" ? "badge-taken" : "badge-due";
        const tPart = r.dateTime && r.dateTime.length >= 16 ? formatTime12h(r.dateTime.slice(11, 16)) : "";
        const row = document.createElement("div");
        row.className = "admin-row";
        row.innerHTML = `
          <div class="admin-row-info">
            <div class="card-title">${escapeHtml(t(slot.labelKey))} · <span class="badge ${badgeCls}">${escapeHtml(r.value)} mg/dL</span></div>
            <div class="muted">${escapeHtml(tPart)}${r.note ? ` · ${escapeHtml(r.note)}` : ""}</div>
          </div>
          <div class="admin-row-actions">
            <button class="btn btn-secondary btn-sm btn-edit-s" type="button">Edit</button>
            <button class="btn btn-danger btn-sm btn-del-s" type="button">Delete</button>
          </div>
        `;
        row.querySelector(".btn-edit-s").addEventListener("click", () => {
          openAdminSugarModal({ existing: r, dateKey: adminEditDateKey, returnScreen: "admin" });
        });
        row.querySelector(".btn-del-s").addEventListener("click", async () => {
          if (!confirm(`Delete ${t(slot.labelKey)} reading (${r.value} mg/dL)?`)) return;
          await deleteItem("sugarLogs", r.id);
          showToast("Sugar reading deleted.");
          renderAdminScreen();
        });
        sugarListEl.appendChild(row);
      }
    }
  }

  // 2. Render Food / Meals for selected date
  const foodListEl = document.getElementById("admin-food-list");
  foodListEl.innerHTML = "";
  if (!dayFood.length) {
    foodListEl.innerHTML = `<div class="muted">No meals logged for ${escapeHtml(formatReadableDate(adminEditDateKey))}. Tap "+ Add Meal" above.</div>`;
  } else {
    for (const f of dayFood) {
      const desc = f.status === "skipped" ? "Skipped" : f.description;
      const row = document.createElement("div");
      row.className = "admin-row";
      row.innerHTML = `
        <div class="admin-row-info">
          <div class="card-title">${escapeHtml(f.mealType)} · ${escapeHtml(formatTime12h(f.time || "") || f.time || "")}${f.status === "skipped" ? ' <span class="badge badge-missed">Skipped</span>' : ""}</div>
          <div class="muted">${escapeHtml(desc)}</div>
          ${f.photoDataUrl ? `<img class="food-thumb" src="${f.photoDataUrl}" alt="Meal photo" />` : ""}
        </div>
        <div class="admin-row-actions">
          <button class="btn btn-secondary btn-sm btn-edit-f" type="button">Edit</button>
          <button class="btn btn-danger btn-sm btn-del-f" type="button">Delete</button>
        </div>
      `;
      row.querySelector(".btn-edit-f").addEventListener("click", () => {
        openAdminFoodModal({ existing: f, dateKey: adminEditDateKey, returnScreen: "admin" });
      });
      row.querySelector(".btn-del-f").addEventListener("click", async () => {
        if (!confirm(`Delete ${f.mealType} log on ${formatReadableDate(adminEditDateKey)}?`)) return;
        await deleteItem("foodLogs", f.id);
        showToast("Meal deleted.");
        renderAdminScreen();
      });
      foodListEl.appendChild(row);
    }
  }

  // 3. Render Medicine Doses for selected date
  const medsListEl = document.getElementById("admin-meds-list");
  medsListEl.innerHTML = "";
  const refDate = parseDateKeyToLocalDate(adminEditDateKey);
  const mealGroups = groupDosesByMeal(medicines, dayMedLogs, refDate, appSettings?.mealTimes);
  const renderedLogIds = new Set();
  let totalScheduled = 0;

  for (const cat of MEAL_CATEGORIES) {
    const items = mealGroups[cat.key];
    if (!items.length) continue;
    totalScheduled += items.length;

    const sub = document.createElement("div");
    sub.style.marginBottom = "10px";
    sub.innerHTML = `<div class="muted" style="font-weight:800; margin-bottom:6px;">${cat.icon} ${escapeHtml(cat.label)}</div>`;

    for (const item of items) {
      const log = item.log;
      if (log?.id) renderedLogIds.add(log.id);
      const logId = `${adminEditDateKey}_${item.med.id}_${item.doseIndex}`;
      const statusHtml = log?.status === "taken"
        ? `<span class="badge badge-taken">✓ Taken</span>`
        : log?.status === "missed"
        ? `<span class="badge badge-missed">✕ Missed</span>`
        : `<span class="badge badge-upcoming">Not logged</span>`;

      const row = document.createElement("div");
      row.className = "admin-row";
      row.innerHTML = `
        <div class="admin-row-info">
          <div class="card-title">${escapeHtml(item.med.name)} ${statusHtml}</div>
          <div class="muted">${escapeHtml(item.med.dose)} · Sched ${escapeHtml(formatTime12h(item.timeStr))}</div>
        </div>
        <div class="admin-row-actions">
          ${log?.status === "taken" ? `<input class="admin-time-inline" type="time" value="${escapeHtml(log.takenAt || item.timeStr)}" aria-label="Taken time" />` : `<button class="btn btn-success btn-sm btn-adm-taken" type="button">✓ Taken</button>`}
          ${log?.status !== "missed" ? `<button class="btn btn-missed-outline btn-sm btn-adm-missed" type="button">✕ Missed</button>` : ""}
          ${log ? `<button class="btn btn-secondary btn-sm btn-adm-clear" type="button">Clear</button>` : ""}
        </div>
      `;

      row.querySelector(".btn-adm-taken")?.addEventListener("click", async () => {
        const defaultTaken = adminEditDateKey === todayKey ? getLocalTimeInputValue(new Date()) : item.timeStr;
        await putItem("medicineLogs", {
          id: logId,
          dateKey: adminEditDateKey,
          medicineId: item.med.id,
          doseIndex: item.doseIndex,
          scheduledTime: item.timeStr,
          takenAt: defaultTaken,
          status: "taken"
        });
        showToast(`${item.med.name} marked Taken`);
        renderAdminScreen();
      });

      row.querySelector(".admin-time-inline")?.addEventListener("change", async (ev) => {
        const newTime = ev.target.value || item.timeStr;
        await putItem("medicineLogs", {
          id: logId,
          dateKey: adminEditDateKey,
          medicineId: item.med.id,
          doseIndex: item.doseIndex,
          scheduledTime: item.timeStr,
          takenAt: newTime,
          status: "taken"
        });
        showToast(`Updated taken time to ${formatTime12h(newTime)}`);
      });

      row.querySelector(".btn-adm-missed")?.addEventListener("click", async () => {
        await putItem("medicineLogs", {
          id: logId,
          dateKey: adminEditDateKey,
          medicineId: item.med.id,
          doseIndex: item.doseIndex,
          scheduledTime: item.timeStr,
          takenAt: "",
          status: "missed"
        });
        showToast(`${item.med.name} marked Missed`);
        renderAdminScreen();
      });

      row.querySelector(".btn-adm-clear")?.addEventListener("click", async () => {
        await deleteItem("medicineLogs", log.id);
        showToast("Dose log cleared.");
        renderAdminScreen();
      });

      sub.appendChild(row);
    }
    medsListEl.appendChild(sub);
  }

  // Also show any orphaned medicine logs from removed medicines on that date so Admin can clean them
  const orphans = dayMedLogs.filter((l) => !renderedLogIds.has(l.id));
  for (const ol of orphans) {
    const row = document.createElement("div");
    row.className = "admin-row";
    row.innerHTML = `
      <div class="admin-row-info">
        <div class="card-title">Logged Dose (${escapeHtml(ol.status || "logged")})</div>
        <div class="muted">${ol.takenAt ? `At ${escapeHtml(formatTime12h(ol.takenAt))}` : `Scheduled ${escapeHtml(formatTime12h(ol.scheduledTime || ""))}`}</div>
      </div>
      <div class="admin-row-actions">
        <button class="btn btn-danger btn-sm btn-del-orphan" type="button">Delete</button>
      </div>
    `;
    row.querySelector(".btn-del-orphan").addEventListener("click", async () => {
      await deleteItem("medicineLogs", ol.id);
      renderAdminScreen();
    });
    medsListEl.appendChild(row);
  }

  if (!totalScheduled && !orphans.length) {
    medsListEl.innerHTML = `<div class="muted">No scheduled medicines configured.</div>`;
  }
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
  else if (currentScreen === "admin") renderAdminScreen();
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
    trackingStartDate: document.getElementById("set-tracking-start")?.value || appSettings.trackingStartDate || "2026-12-12",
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
      const bfTag =
        item.timingPhase === TIMING_PHASES.BEFORE_FOOD
          ? `<span class="badge-before-food">Before Food</span>`
          : "";
      row.innerHTML = `
        <div class="card-title">${escapeHtml(item.med.name)} ${bfTag}</div>
        <div class="muted">${escapeHtml(item.med.dose)} · ${escapeHtml(item.med.type)} · ${escapeHtml(formatTime12h(item.timeStr))}</div>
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
  document.getElementById("daily-report-reminder")?.classList.toggle("hidden", !shouldShowDailyReportReminder(now, dateKey));
  const [sugarLogs, medicines, medLogs, mealPrompts] = await Promise.all([
    getByDate("sugarLogs", dateKey),
    getAll("medicines"),
    getByDate("medicineLogs", dateKey),
    getByDate("mealPrompts", dateKey)
  ]);

  // 1A. Separate earlier reminder for "before_food" tablets (taken BEFORE eating & BEFORE insulin)
  const mealGroups = groupDosesByMeal(medicines, medLogs, now, appSettings.mealTimes);
  for (const cat of MEAL_CATEGORIES) {
    const beforeFoodDue = mealGroups[cat.key].filter(
      (it) => !it.log && it.timingPhase === TIMING_PHASES.BEFORE_FOOD
    );
    for (const item of beforeFoodDue) {
      const remId = `med_bf_${item.med.id}_${item.doseIndex}_${dateKey}`;
      const evalRes = evaluateEscalationReminder(remId, item.timeStr, now, dateKey);
      if (evalRes) {
        recordEscalationFired(remId, dateKey, evalRes.phase, now.getTime());
        triggerReminderModal({
          id: remId,
          kind: "medicine",
          title: evalRes.isEscalation
            ? `⏰ Before Food (2nd notice)`
            : `⏰ Before Food (${cat.label})`,
          body: `${item.med.name} (${item.med.dose}): Before-food tablet due before eating & before insulin — Taken?`,
          dateKey,
          med: item.med,
          doseIndex: item.doseIndex,
          scheduledTime: item.timeStr
        });
        return;
      }
    }
  }

  // 1B. Meal-categorized Medicines & Insulin check (with_meal / bedtime, with 15-min escalation)
  for (const cat of MEAL_CATEGORIES) {
    const dueItems = mealGroups[cat.key].filter(
      (it) => !it.log && it.timingPhase !== TIMING_PHASES.BEFORE_FOOD
    );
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
  document.getElementById("btn-settings-open-admin")?.addEventListener("click", () => showScreen("admin"));
  document.getElementById("btn-settings-lock-pin").addEventListener("click", lockAdminSession);
  document.getElementById("btn-admin-lock")?.addEventListener("click", lockAdminSession);
  document.getElementById("btn-admin-unlock-pin")?.addEventListener("click", () => {
    openPinModal(() => renderAdminScreen());
  });
  document.getElementById("btn-hist-admin-any-day")?.addEventListener("click", () => showScreen("admin"));
  document.getElementById("btn-history-open-report").addEventListener("click", () => showScreen("report"));
  document.getElementById("btn-home-send-report").addEventListener("click", () => {
    reportMode = "daily";
    document.getElementById("report-date").value = getLocalDateKey();
    showScreen("report");
  });

  // Top Banners & Expandable Due Pill & Milestone & 5 PM Daily Report Reminder
  document.getElementById("update-banner").addEventListener("click", () => {
    if (swUpdater && swUpdater.applyUpdate()) {
      showToast("Updating app...");
    } else {
      window.location.reload();
    }
  });
  document.getElementById("btn-due-pill-toggle").addEventListener("click", () => {
    duePillExpanded = !duePillExpanded;
    refreshDueNowBanner();
  });
  document.getElementById("btn-backup-banner-go").addEventListener("click", () => showScreen("settings"));

  document.getElementById("milestone-banner").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    if (btn.dataset.key) dismissMilestone(btn.dataset.key);
    reportMode = btn.dataset.mode || "7d";
    showScreen("report");
  });
  document.getElementById("btn-dr-yes-sent").addEventListener("click", () => {
    dismissDailyReportReminder(getLocalDateKey());
    document.getElementById("daily-report-reminder").classList.add("hidden");
    showToast("Great! Today's report marked sent.");
  });
  document.getElementById("btn-dr-send-now").addEventListener("click", () => {
    dismissDailyReportReminder(getLocalDateKey());
    document.getElementById("daily-report-reminder").classList.add("hidden");
    reportMode = "daily";
    document.getElementById("report-date").value = getLocalDateKey();
    showScreen("report");
  });
  document.getElementById("btn-dr-snooze").addEventListener("click", () => {
    snoozeDailyReportReminder(30);
    document.getElementById("daily-report-reminder").classList.add("hidden");
    showToast("We will remind you again in 30 minutes.");
  });

  // Sugar form
  document.getElementById("sugar-form").addEventListener("submit", handleSugarSubmit);
  document.getElementById("btn-cancel-sugar").addEventListener("click", () => showScreen("home"));

  // Food form
  document.getElementById("food-form").addEventListener("submit", handleFoodSubmit);
  document.getElementById("food-date")?.addEventListener("change", renderFoodScreen);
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

  // History toggles (7D / 15D / 30D / All)
  document.getElementById("btn-hist-7").addEventListener("click", () => {
    historyDaysRange = 7;
    renderHistoryScreen();
  });
  document.getElementById("btn-hist-15").addEventListener("click", () => {
    historyDaysRange = 15;
    renderHistoryScreen();
  });
  document.getElementById("btn-hist-30").addEventListener("click", () => {
    historyDaysRange = 30;
    renderHistoryScreen();
  });
  document.getElementById("btn-hist-all").addEventListener("click", () => {
    historyDaysRange = "all";
    renderHistoryScreen();
  });

  // Report toggles & actions (Daily / 7 Days / 15 Days / 1 Month)
  document.getElementById("btn-rep-daily").addEventListener("click", () => {
    reportMode = "daily";
    renderReportScreen();
  });
  document.getElementById("btn-rep-7d").addEventListener("click", () => {
    reportMode = "7d";
    renderReportScreen();
  });
  document.getElementById("btn-rep-15d").addEventListener("click", () => {
    reportMode = "15d";
    renderReportScreen();
  });
  document.getElementById("btn-rep-30d").addEventListener("click", () => {
    reportMode = "30d";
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
    const title =
      reportMode === "30d"
        ? "1-Month Sugar Report"
        : reportMode === "15d"
        ? "15-Day Sugar Report"
        : reportMode === "7d"
        ? "7-Day Sugar Report"
        : `Daily Sugar Report - ${formatReadableDate(dateKey)}`;
    const blob = generateReportPdfBlob(title, text);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = reportMode === "daily" ? `health-report-${dateKey}.pdf` : `sugar-report-${reportMode}-${dateKey}.pdf`;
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
    syncAdminUI();
    showToast("Admin mode unlocked — Admin tab added.");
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

  // Admin Day Editor controls & modals
  document.getElementById("admin-edit-date")?.addEventListener("change", (e) => {
    if (e.target.value) {
      adminEditDateKey = e.target.value;
      renderAdminScreen();
    }
  });
  document.getElementById("btn-admin-prev-day")?.addEventListener("click", () => {
    adminEditDateKey = shiftDateKey(adminEditDateKey || getLocalDateKey(), -1);
    renderAdminScreen();
  });
  document.getElementById("btn-admin-next-day")?.addEventListener("click", () => {
    adminEditDateKey = shiftDateKey(adminEditDateKey || getLocalDateKey(), 1);
    renderAdminScreen();
  });
  document.getElementById("btn-admin-yesterday")?.addEventListener("click", () => {
    adminEditDateKey = getDaysAgoKey(1);
    renderAdminScreen();
  });
  document.getElementById("btn-admin-today")?.addEventListener("click", () => {
    adminEditDateKey = getLocalDateKey();
    renderAdminScreen();
  });
  for (const cat of ["all", "sugar", "meals", "meds"]) {
    document.getElementById(`btn-admin-cat-${cat}`)?.addEventListener("click", () => {
      adminCategoryFilter = cat;
      renderAdminScreen();
    });
  }
  document.getElementById("btn-admin-add-sugar")?.addEventListener("click", () => {
    openAdminSugarModal({ dateKey: adminEditDateKey || getLocalDateKey(), returnScreen: "admin" });
  });
  document.getElementById("btn-admin-add-food")?.addEventListener("click", () => {
    openAdminFoodModal({ dateKey: adminEditDateKey || getLocalDateKey(), returnScreen: "admin" });
  });

  // Admin Sugar Edit modal events
  document.getElementById("admin-sugar-value")?.addEventListener("input", updateAdminSugarModalStatus);
  document.getElementById("admin-sugar-form")?.addEventListener("submit", handleAdminSugarSubmit);
  document.getElementById("btn-admin-sugar-cancel")?.addEventListener("click", () => {
    document.getElementById("admin-sugar-modal").classList.remove("open");
    adminSugarModalState = null;
  });
  document.getElementById("btn-admin-sugar-delete")?.addEventListener("click", async () => {
    if (!adminSugarModalState?.id) return;
    if (!confirm("Delete this sugar reading?")) return;
    await deleteItem("sugarLogs", adminSugarModalState.id);
    document.getElementById("admin-sugar-modal").classList.remove("open");
    adminSugarModalState = null;
    showToast("Sugar reading deleted.");
    refreshActiveScreen();
  });

  // Admin Food Edit modal events
  document.getElementById("admin-food-status")?.addEventListener("change", (e) => {
    const descEl = document.getElementById("admin-food-desc");
    if (e.target.value === "skipped" && !descEl.value.trim()) {
      descEl.value = "Skipped";
    } else if (e.target.value === "eaten" && descEl.value.trim() === "Skipped") {
      descEl.value = "";
    }
  });
  document.getElementById("admin-food-photo")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file || !adminFoodModalState) return;
    const dataUrl = await compressImageFile(file);
    if (dataUrl) {
      adminFoodModalState.photoDataUrl = dataUrl;
      const prev = document.getElementById("admin-food-photo-preview");
      prev.src = dataUrl;
      prev.classList.remove("hidden");
      document.getElementById("btn-admin-food-remove-photo").classList.remove("hidden");
    }
  });
  document.getElementById("btn-admin-food-remove-photo")?.addEventListener("click", () => {
    if (!adminFoodModalState) return;
    adminFoodModalState.photoDataUrl = "";
    document.getElementById("admin-food-photo").value = "";
    document.getElementById("admin-food-photo-preview").classList.add("hidden");
    document.getElementById("btn-admin-food-remove-photo").classList.add("hidden");
  });
  document.getElementById("admin-food-form")?.addEventListener("submit", handleAdminFoodSubmit);
  document.getElementById("btn-admin-food-cancel")?.addEventListener("click", () => {
    document.getElementById("admin-food-modal").classList.remove("open");
    adminFoodModalState = null;
  });
  document.getElementById("btn-admin-food-delete")?.addEventListener("click", async () => {
    if (!adminFoodModalState?.id) return;
    if (!confirm("Delete this meal entry?")) return;
    await deleteItem("foodLogs", adminFoodModalState.id);
    document.getElementById("admin-food-modal").classList.remove("open");
    adminFoodModalState = null;
    showToast("Meal deleted.");
    refreshActiveScreen();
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
  syncAdminUI();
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
