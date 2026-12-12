import {
  getAll,
  getByDate,
  putItem,
  deleteItem,
  getSettings,
  saveSettings,
  exportAllData,
  importAllData,
  evaluateSugarStatus,
  uid
} from "./db.js";
import { AVAILABLE_LANGUAGES, setLanguage, t } from "./i18n.js";
import { buildDailyReportText, buildWhatsAppUrl, buildMailtoUrl, formatReadableDate } from "./reportTemplate.js";
import { generateReportPdfBlob } from "./pdf.js";
import { renderSugarChartSvg } from "./chart.js";
import {
  getNotificationStatus,
  requestNotificationPermission,
  playAlarmSound,
  snoozeReminder,
  dismissReminderForToday,
  isReminderActiveNow,
  showBrowserNotification
} from "./reminders.js";

const SUGAR_SLOTS = [
  { key: "fasting", labelKey: "slotFasting" },
  { key: "afterBreakfast", labelKey: "slotAfterBreakfast" },
  { key: "afterLunchDinner", labelKey: "slotAfterLunchDinner" },
  { key: "bedtime", labelKey: "slotBedtime" }
];

let appSettings = null;
let editingSugarId = null;
let pendingFoodPhotoDataUrl = "";
let historyDaysRange = 7;
let activeReminder = null; // { id, title, body, dateKey }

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
  if (mins >= 240 && mins < 570) return "fasting";          // 04:00 - 09:29
  if (mins >= 570 && mins < 780) return "afterBreakfast";   // 09:30 - 12:59
  if (mins >= 780 && mins < 1260) return "afterLunchDinner"; // 13:00 - 20:59
  return "bedtime";                                         // 21:00 - 03:59
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2600);
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ---- Navigation ----
function showScreen(screenName) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  const target = document.getElementById(`screen-${screenName}`);
  if (target) target.classList.add("active");

  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.screen === screenName);
  });

  if (screenName === "home") renderHome();
  if (screenName === "food") renderFoodScreen();
  if (screenName === "medicines") renderMedicinesScreen();
  if (screenName === "history") renderHistoryScreen();
  if (screenName === "report") renderReportScreen();
  if (screenName === "settings") renderSettingsScreen();
}

// ---- Screen 1: Home (Today) ----
async function renderHome() {
  const todayKey = getLocalDateKey();
  const [sugarLogs, medicines, medLogs] = await Promise.all([
    getByDate("sugarLogs", todayKey),
    getAll("medicines"),
    getByDate("medicineLogs", todayKey)
  ]);

  const ranges = appSettings.ranges;
  const hasAnyRange =
    ranges.redLow !== null || ranges.greenMin !== null || ranges.greenMax !== null || ranges.redHigh !== null;
  const rangesBanner = document.getElementById("home-ranges-banner");
  rangesBanner.textContent = t("rangesNotSetBanner");
  rangesBanner.classList.toggle("hidden", hasAnyRange);

  let hasRedToday = false;
  const slotsContainer = document.getElementById("home-sugar-slots");
  slotsContainer.innerHTML = "";

  for (const slot of SUGAR_SLOTS) {
    // Pick latest entry for this slot today
    const entries = sugarLogs
      .filter((l) => l.slot === slot.key)
      .sort((a, b) => (b.dateTime || "").localeCompare(a.dateTime || ""));
    const latest = entries[0];

    const card = document.createElement("div");
    card.className = "slot-card";

    if (latest) {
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

  // Medicines checklist
  const medsListEl = document.getElementById("home-meds-list");
  medsListEl.innerHTML = "";

  if (!medicines.length) {
    medsListEl.innerHTML = `<div class="card muted">${escapeHtml(t("noMedsYet"))}</div>`;
    return;
  }

  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const doseItems = [];

  for (const med of medicines) {
    const times = Array.isArray(med.times) ? med.times : [];
    times.forEach((timeStr, idx) => {
      const log = medLogs.find((l) => l.medicineId === med.id && l.doseIndex === idx);
      const [hh, mm] = (timeStr || "00:00").split(":").map(Number);
      const schedMins = hh * 60 + mm;

      let state = "upcoming";
      if (log) {
        state = "taken";
      } else if (nowMins > schedMins + 60) {
        state = "missed";
      } else if (nowMins >= schedMins - 15) {
        state = "due";
      }
      doseItems.push({ med, idx, timeStr, schedMins, log, state });
    });
  }

  // Sort: due first, then missed, then upcoming, then taken
  const order = { due: 0, missed: 1, upcoming: 2, taken: 3 };
  doseItems.sort((a, b) => order[a.state] - order[b.state] || a.schedMins - b.schedMins);

  for (const item of doseItems) {
    const row = document.createElement("div");
    row.className = `med-item ${item.state === "due" ? "med-due" : item.state === "missed" ? "med-missed" : item.state === "taken" ? "med-taken" : ""}`;

    let badgeHtml = "";
    if (item.state === "due") badgeHtml = `<span class="badge badge-due">${escapeHtml(t("dueNow"))}</span>`;
    else if (item.state === "missed") badgeHtml = `<span class="badge badge-missed">${escapeHtml(t("missed"))}</span>`;
    else if (item.state === "taken") badgeHtml = `<span class="badge badge-taken">${escapeHtml(t("takenAt", { time: item.log.takenAt }))}</span>`;
    else badgeHtml = `<span class="muted">${escapeHtml(t("upcoming", { time: item.timeStr }))}</span>`;

    row.innerHTML = `
      <div style="flex:1;">
        <div class="card-title">${escapeHtml(item.med.name)}</div>
        <div class="muted">${escapeHtml(item.med.dose)} · ${escapeHtml(item.med.type)} · ${escapeHtml(item.timeStr)}</div>
        <div style="margin-top:6px;">${badgeHtml}</div>
      </div>
      ${
        item.state === "taken"
          ? ""
          : `<button class="btn btn-success btn-sm" type="button">${escapeHtml(t("takenBtn"))}</button>`
      }
    `;

    const btn = row.querySelector("button");
    if (btn) {
      btn.addEventListener("click", async () => {
        const takenAt = getLocalTimeInputValue(new Date());
        await putItem("medicineLogs", {
          id: `${todayKey}_${item.med.id}_${item.idx}`,
          dateKey: todayKey,
          medicineId: item.med.id,
          doseIndex: item.idx,
          scheduledTime: item.timeStr,
          takenAt,
          status: "taken"
        });
        showToast(`${item.med.name}: ${t("takenAt", { time: takenAt })}`);
        renderHome();
      });
    }
    medsListEl.appendChild(row);
  }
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
  showToast(`Saved: ${value} mg/dL`);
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
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:start; gap:8px;">
        <div>
          <div class="card-title">${escapeHtml(m.mealType)} · ${escapeHtml(m.time)}</div>
          <div>${escapeHtml(m.description)}</div>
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

  await putItem("foodLogs", {
    id: uid(),
    dateKey: getLocalDateKey(),
    mealType,
    time,
    description,
    photoDataUrl: pendingFoodPhotoDataUrl,
    createdAt: new Date().toISOString()
  });

  document.getElementById("food-desc").value = "";
  document.getElementById("food-photo").value = "";
  document.getElementById("food-photo-preview").classList.add("hidden");
  pendingFoodPhotoDataUrl = "";
  showToast("Meal saved!");
  renderFoodScreen();
}

// ---- Screen 4: Medicines ----
function renderMedTimeInputs() {
  const count = Number(document.getElementById("med-times-per-day").value) || 1;
  const container = document.getElementById("med-time-inputs");
  const defaults = ["08:00", "13:00", "20:00", "22:00"];
  container.innerHTML = "";
  for (let i = 0; i < count; i++) {
    const div = document.createElement("div");
    div.className = "form-group";
    div.innerHTML = `
      <label for="med-time-${i}">${escapeHtml(t("medTimeSlotLabel", { n: i + 1 }))}</label>
      <input id="med-time-${i}" type="time" value="${defaults[i] || "09:00"}" required />
    `;
    container.appendChild(div);
  }
}

async function renderMedicinesScreen() {
  const isCaregiver = Boolean(appSettings.caregiverMode);
  document.getElementById("meds-caregiver-lock").classList.toggle("hidden", isCaregiver);
  document.getElementById("med-form").classList.toggle("hidden", !isCaregiver);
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

  for (const med of medicines) {
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:start; gap:10px;">
        <div>
          <div class="card-title">${escapeHtml(med.name)}</div>
          <div>${escapeHtml(med.type)} · <strong>${escapeHtml(med.dose)}</strong></div>
          <div class="muted">Times: ${escapeHtml((med.times || []).join(", "))}</div>
        </div>
        ${isCaregiver ? `<button class="btn btn-danger btn-sm" type="button">${escapeHtml(t("deleteBtn"))}</button>` : ""}
      </div>
    `;
    const delBtn = card.querySelector("button");
    if (delBtn) {
      delBtn.addEventListener("click", async () => {
        await deleteItem("medicines", med.id);
        renderMedicinesScreen();
      });
    }
    list.appendChild(card);
  }
}

async function handleMedSubmit(e) {
  e.preventDefault();
  if (!appSettings.caregiverMode) return;
  const name = document.getElementById("med-name").value.trim();
  const type = document.getElementById("med-type").value;
  const dose = document.getElementById("med-dose").value.trim();
  const count = Number(document.getElementById("med-times-per-day").value) || 1;
  const times = [];
  for (let i = 0; i < count; i++) {
    const val = document.getElementById(`med-time-${i}`)?.value || "08:00";
    times.push(val);
  }
  if (!name || !dose) return;

  await putItem("medicines", {
    id: uid(),
    name,
    type,
    dose,
    timesPerDay: count,
    times
  });

  document.getElementById("med-name").value = "";
  document.getElementById("med-dose").value = "";
  showToast("Medicine saved!");
  renderMedicinesScreen();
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

  // Group all entries by day (descending)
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
    const dayMeds = allMedLogs.filter((m) => m.dateKey === dk);

    const card = document.createElement("div");
    card.className = "card";
    const sugarHtml = daySugar
      .map((s) => {
        const st = evaluateSugarStatus(Number(s.value), appSettings.ranges);
        const color = st === "red" ? "#b91c1c" : st === "yellow" ? "#a16207" : st === "green" ? "#15803d" : "#0f172a";
        return `<span style="color:${color}; font-weight:800;">${escapeHtml(s.slot)}: ${escapeHtml(s.value)}</span>`;
      })
      .join(" · ");

    const foodHtml = dayFood.map((f) => `${escapeHtml(f.mealType)}: ${escapeHtml(f.description)}`).join("; ");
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

// ---- Screen 6: Daily Report ----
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
      if (log) {
        takenMeds.push(`${med.name} ${med.dose} (${log.takenAt})`);
      } else {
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

async function renderReportScreen() {
  const dateInput = document.getElementById("report-date");
  if (!dateInput.value) dateInput.value = getLocalDateKey();
  const dateKey = dateInput.value;

  const text = await buildReportForDate(dateKey);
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

  const rt = appSettings.sugarReminderTimes || {};
  document.getElementById("rem-fasting").value = rt.fasting || "07:30";
  document.getElementById("rem-breakfast").value = rt.afterBreakfast || "10:30";
  document.getElementById("rem-lunch").value = rt.afterLunchDinner || "15:00";
  document.getElementById("rem-bedtime").value = rt.bedtime || "22:00";

  updateNotifStatusBox();
}

function parseOptionalNumber(val) {
  const trimmed = String(val || "").trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isNaN(num) ? null : num;
}

async function handleSettingsSubmit(e) {
  e.preventDefault();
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
    sugarReminderTimes: {
      fasting: document.getElementById("rem-fasting").value,
      afterBreakfast: document.getElementById("rem-breakfast").value,
      afterLunchDinner: document.getElementById("rem-lunch").value,
      bedtime: document.getElementById("rem-bedtime").value
    }
  };

  setLanguage(appSettings.language);
  await saveSettings(appSettings);
  showToast(t("settingsSavedToast"));
}

// ---- Reminders Loop ----
function triggerReminderModal(id, title, body, dateKey) {
  activeReminder = { id, title, body, dateKey };
  document.getElementById("rem-modal-title").textContent = title;
  document.getElementById("rem-modal-body").textContent = body;
  document.getElementById("reminder-modal").classList.add("open");
  if (appSettings.alarmSound) {
    playAlarmSound();
  }
  showBrowserNotification(title, body, id);
}

async function checkReminders() {
  if (!appSettings) return;
  if (document.getElementById("reminder-modal").classList.contains("open")) return;

  const now = new Date();
  const dateKey = getLocalDateKey(now);
  const [sugarLogs, medicines, medLogs] = await Promise.all([
    getByDate("sugarLogs", dateKey),
    getAll("medicines"),
    getByDate("medicineLogs", dateKey)
  ]);

  // 1. Check medicines
  for (const med of medicines) {
    const times = Array.isArray(med.times) ? med.times : [];
    for (let idx = 0; idx < times.length; idx++) {
      const taken = medLogs.some((l) => l.medicineId === med.id && l.doseIndex === idx);
      if (taken) continue;
      const remId = `med_${med.id}_${idx}_${dateKey}`;
      if (isReminderActiveNow(remId, times[idx], now, dateKey)) {
        triggerReminderModal(
          remId,
          t("reminderTitle"),
          `Time for medicine: ${med.name} (${med.dose})`,
          dateKey
        );
        return;
      }
    }
  }

  // 2. Check sugar slots
  const rt = appSettings.sugarReminderTimes || {};
  for (const slot of SUGAR_SLOTS) {
    const logged = sugarLogs.some((s) => s.slot === slot.key);
    if (logged) continue;
    const remId = `sugar_${slot.key}_${dateKey}`;
    if (isReminderActiveNow(remId, rt[slot.key], now, dateKey)) {
      triggerReminderModal(
        remId,
        t("reminderTitle"),
        `Time to check sugar: ${t(slot.labelKey)}`,
        dateKey
      );
      return;
    }
  }
}

// ---- Online / Offline & Service Worker ----
function updateOnlineStatus() {
  const pill = document.getElementById("offline-pill");
  pill.classList.toggle("hidden", navigator.onLine);
}

async function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js");
    } catch (err) {
      console.warn("SW registration failed:", err);
    }
  }
}

// ---- Init ----
async function init() {
  appSettings = await getSettings();
  setLanguage(appSettings.language);

  // Navigation
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => showScreen(btn.dataset.screen));
  });
  document.getElementById("btn-open-medicines").addEventListener("click", () => showScreen("medicines"));
  document.getElementById("btn-meds-go-settings").addEventListener("click", () => showScreen("settings"));
  document.getElementById("btn-home-send-report").addEventListener("click", () => {
    document.getElementById("report-date").value = getLocalDateKey();
    showScreen("report");
  });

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

  // Medicines form
  document.getElementById("med-times-per-day").addEventListener("change", renderMedTimeInputs);
  document.getElementById("med-form").addEventListener("submit", handleMedSubmit);

  // History toggles
  document.getElementById("btn-hist-7").addEventListener("click", () => {
    historyDaysRange = 7;
    renderHistoryScreen();
  });
  document.getElementById("btn-hist-30").addEventListener("click", () => {
    historyDaysRange = 30;
    renderHistoryScreen();
  });

  // Report actions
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
    showToast(t("copiedToast"));
  });
  document.getElementById("btn-download-pdf").addEventListener("click", () => {
    const dateKey = document.getElementById("report-date").value || getLocalDateKey();
    const text = document.getElementById("report-preview").textContent;
    const blob = generateReportPdfBlob(`Daily Health Report - ${formatReadableDate(dateKey)}`, text);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `health-report-${dateKey}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // Settings actions
  document.getElementById("settings-form").addEventListener("submit", handleSettingsSubmit);
  document.getElementById("btn-enable-notif").addEventListener("click", async () => {
    await requestNotificationPermission();
    updateNotifStatusBox();
  });
  document.getElementById("btn-test-sound").addEventListener("click", () => {
    playAlarmSound();
  });
  document.getElementById("btn-test-reminder").addEventListener("click", () => {
    triggerReminderModal(
      `test_${Date.now()}`,
      t("reminderTitle"),
      "Test reminder: Time to check sugar or take medicine.",
      getLocalDateKey()
    );
  });
  document.getElementById("btn-export-json").addEventListener("click", async () => {
    const payload = await exportAllData();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sugar-log-backup-${getLocalDateKey()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  document.getElementById("input-import-json").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await importAllData(JSON.parse(text));
      appSettings = await getSettings();
      showToast("Backup restored!");
      renderSettingsScreen();
    } catch (err) {
      alert("Could not import backup: " + err.message);
    }
  });

  // Reminder modal buttons
  document.getElementById("btn-rem-snooze").addEventListener("click", () => {
    if (activeReminder) {
      snoozeReminder(activeReminder.id, 10);
      showToast("Snoozed for 10 minutes.");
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

  window.addEventListener("online", updateOnlineStatus);
  window.addEventListener("offline", updateOnlineStatus);
  updateOnlineStatus();

  await registerServiceWorker();
  await renderHome();

  // Check reminders right away and every 20 seconds
  checkReminders();
  setInterval(checkReminders, 20000);
}

if (typeof document !== "undefined") {
  init();
}
