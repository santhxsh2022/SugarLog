import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  DB_NAME,
  DB_VERSION,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  migrateSettings,
  normalizeFoodLog,
  evaluateSugarStatus
} from "../js/db.js";
import {
  buildDailyReportText,
  buildPeriodReportText,
  buildRangeReportText,
  buildWeeklyReportText,
  buildWhatsAppUrl,
  buildMailtoUrl,
  formatTime12h
} from "../js/reportTemplate.js";
import { generateReportPdfBlob } from "../js/pdf.js";
import { renderSugarChartSvg, renderSugarGaugeSvg } from "../js/chart.js";
import {
  isReminderActiveNow,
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
  getEffectiveSugarReminderTimes
} from "../js/reminders.js";
import { createSwUpdateController } from "../js/swUpdate.js";
import { verifyAdminPin, hashPin, isAdminUnlocked, setAdminUnlocked } from "../js/adminLock.js";
import { extractSharedSettings } from "../js/cloudSync.js";
import {
  EXAMPLE_MEDICINES_JSON,
  TIMING_PHASES,
  inferMealFromTime,
  normalizeMedicine,
  getActiveMealPeriod,
  groupDosesByMeal,
  parseMedicinesJson
} from "../js/medicines.js";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};

test("Storage keeps same DB_NAME and upgrades schema to v2", () => {
  assert.equal(DB_NAME, "elderly_diabetes_pwa_db");
  assert.equal(DB_VERSION, 2);
  assert.equal(CURRENT_SCHEMA_VERSION, 2);
});

test("v1 -> v2 migration preserves all existing user data", () => {
  const v1Settings = {
    id: "app",
    patientName: "Ramesh Kumar",
    hospitalWhatsApp: "919876543210",
    hospitalEmail: "doctor@clinic.org",
    language: "en",
    caregiverMode: true,
    alarmSound: false,
    ranges: { redLow: 70, greenMin: 80, greenMax: 140, redHigh: 250 },
    sugarReminderTimes: {
      fasting: "07:00",
      afterBreakfast: "10:00",
      afterLunchDinner: "14:30",
      bedtime: "22:30"
    }
  };

  const migrated = migrateSettings(v1Settings);
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.patientName, "Ramesh Kumar");
  assert.equal(migrated.hospitalWhatsApp, "919876543210");
  assert.equal(migrated.caregiverMode, true);
  assert.equal(migrated.alarmSound, false);
  assert.deepEqual(migrated.ranges, v1Settings.ranges);
  assert.deepEqual(migrated.sugarReminderTimes, v1Settings.sugarReminderTimes);
  assert.equal(migrated.postMealGapMinutes, 120);
  assert.equal(migrated.trackingStartDate, "2026-12-12");
  assert.deepEqual(migrated.mealTimes, { Breakfast: "08:30", Lunch: "13:00", Dinner: "20:00" });

  const v1Food = { id: "f1", dateKey: "2026-12-11", mealType: "Breakfast", time: "08:30", description: "Idli" };
  const normFood = normalizeFoodLog(v1Food);
  assert.equal(normFood.status, "eaten");
  assert.equal(normFood.description, "Idli");
});

test("NO hardcoded medical defaults for sugar ranges", () => {
  assert.deepEqual(DEFAULT_SETTINGS.ranges, {
    redLow: null,
    greenMin: null,
    greenMax: null,
    redHigh: null
  });
  assert.equal(evaluateSugarStatus(120, DEFAULT_SETTINGS.ranges), "neutral");
});

test("Sugar range coloring (green, yellow, red)", () => {
  const ranges = { redLow: 70, greenMin: 80, greenMax: 140, redHigh: 250 };
  assert.equal(evaluateSugarStatus(65, ranges), "red");
  assert.equal(evaluateSugarStatus(75, ranges), "yellow");
  assert.equal(evaluateSugarStatus(80, ranges), "green");
  assert.equal(evaluateSugarStatus(140, ranges), "green");
  assert.equal(evaluateSugarStatus(180, ranges), "yellow");
  assert.equal(evaluateSugarStatus(260, ranges), "red");
});

test("WhatsApp Daily & Period (7/15/30d) reports exclude Medicines/Notes and use WhatsApp syntax only", () => {
  const daily = buildDailyReportText({
    dateKey: "2026-12-12",
    patientName: "Ramesh",
    sugarBySlot: {
      fasting: { value: 110 },
      afterBreakfast: { value: 160 },
      afterLunchDinner: { value: 180 },
      bedtime: { value: 140 }
    },
    meals: [{ mealType: "Breakfast", time: "08:30", description: "idli, sambar", status: "eaten" }]
  });

  assert.ok(!daily.includes("# "), "Must not contain Markdown # headers");
  assert.ok(!daily.includes("*Medicines*"), "Must exclude Medicines section from shared text");
  assert.ok(!daily.includes("*Notes:*"), "Must exclude Notes section from shared text");
  assert.match(daily, /^\*Daily Sugar Report\*/);
  assert.match(daily, /^_Patient: Ramesh \| 12 Dec 2026_/m);
  assert.match(daily, /\*Sugar \(mg\/dL\)\*/);
  assert.match(daily, /- Fasting: 110/);
  assert.match(daily, /- After breakfast \(2h\): 160/);
  assert.match(daily, /- Breakfast 8:30 AM: idli, sambar/);

  const period15 = buildRangeReportText({
    days: 15,
    startDateKey: "2026-12-12",
    endDateKey: "2026-12-26",
    patientName: "Ramesh",
    sugarReadings: [
      { dateKey: "2026-12-12", slot: "fasting", value: 110 },
      { dateKey: "2026-12-12", slot: "afterBreakfast", value: 160 }
    ],
    ranges: { redLow: 70, greenMin: 80, greenMax: 140, redHigh: 250 }
  });
  assert.ok(!period15.includes("# "));
  assert.ok(!period15.includes("*Medicines*"), "Period report must omit Medicines");
  assert.ok(!period15.includes("*Notes:*"), "Period report must omit Notes");
  assert.match(period15, /^\*15-Day Sugar Report\*/);
  assert.match(period15, /\*Overview\*/);
  assert.match(period15, /\*Slot Breakdown\*/);
  assert.match(period15, /\*Day-by-Day Log\*/);
  assert.match(period15, /- 12 Dec: F 110 \| AB 160 \| AL -- \| BT --/);

  const weekly = buildWeeklyReportText({
    startDateKey: "2026-12-06",
    endDateKey: "2026-12-12",
    patientName: "Ramesh",
    sugarReadings: [{ dateKey: "2026-12-12", slot: "fasting", value: 110 }]
  });
  assert.match(weekly, /^\*7-Day Sugar Report\*/);
  assert.match(weekly, /- Average: 110 mg\/dL/);
  assert.equal(formatTime12h("12:45"), "12:45 PM");

  assert.ok(buildWhatsAppUrl(daily, "+91 98765-43210").startsWith("https://wa.me/919876543210?text="));
  assert.ok(buildMailtoUrl(daily, "clinic@example.com", "2026-12-12", "Ramesh").startsWith("mailto:clinic@example.com"));
});

test("Smart meal flow schedules post-meal sugar check and skips if meal skipped", () => {
  assert.equal(addMinutesToHHMM("08:30", 120), "10:30");
  const prompts = [
    { mealType: "Breakfast", status: "eaten", checkSugarAt: "10:45" },
    { mealType: "Lunch", status: "skipped", checkSugarAt: null },
    { mealType: "Dinner", status: "skipped", checkSugarAt: null }
  ];
  const effective = getEffectiveSugarReminderTimes(DEFAULT_SETTINGS, prompts);
  assert.equal(effective.fasting, "07:30");
  assert.equal(effective.bedtime, "22:00");
  assert.equal(effective.afterBreakfast, "10:45");
  assert.equal(effective.afterLunchDinner, null);
});

test("Missed-dose escalation repeats after 15 min and supports snooze/dismiss", () => {
  globalThis.localStorage.clear();
  const id = "med_1_0_2026-12-12";
  const t0 = new Date(2026, 11, 12, 8, 5, 0);
  const p1 = evaluateEscalationReminder(id, "08:00", t0, "2026-12-12");
  assert.deepEqual(p1, { phase: 1, isEscalation: false });
  recordEscalationFired(id, "2026-12-12", 1, t0.getTime());

  // 5 minutes later -> should NOT repeat yet
  const t5 = new Date(t0.getTime() + 5 * 60 * 1000);
  assert.equal(evaluateEscalationReminder(id, "08:00", t5, "2026-12-12"), null);

  // 16 minutes later -> Phase 2 escalation fires
  const t16 = new Date(t0.getTime() + 16 * 60 * 1000);
  const p2 = evaluateEscalationReminder(id, "08:00", t16, "2026-12-12");
  assert.deepEqual(p2, { phase: 2, isEscalation: true });

  // Snooze & dismiss
  snoozeReminder(id, 10);
  assert.equal(isReminderActiveNow(id, "08:00", t16, "2026-12-12"), false);
  dismissReminderForToday(id, "2026-12-12");
  assert.equal(evaluateEscalationReminder(id, "08:00", t16, "2026-12-12"), null);
});

test("Offline PDF and animated SVG chart render cleanly", async () => {
  const blob = generateReportPdfBlob("Daily Report", "Patient: Ramesh\nFasting: 110");
  const content = await blob.text();
  assert.ok(content.startsWith("%PDF-1.4\n"));
  assert.ok(content.trimEnd().endsWith("%%EOF"));

  const svg = renderSugarChartSvg(
    [{ dateKey: "2026-12-12", dateTime: "2026-12-12T08:00", value: 110 }],
    { redLow: 70, greenMin: 80, greenMax: 140, redHigh: 250 }
  );
  assert.ok(svg.includes("chart-line-anim"));
});

test("Service Worker ASSETS, Manifest icons, Disclaimer, and Insulin backup note exist", () => {
  const base = path.resolve("SugarLog");
  const swText = fs.readFileSync(path.join(base, "sw.js"), "utf8");
  const match = swText.match(/const ASSETS = \[([\s\S]*?)\];/);
  assert.ok(match);
  for (const m of match[1].matchAll(/"([^"]+)"/g)) {
    if (m[1] === "./") continue;
    assert.ok(fs.existsSync(path.join(base, m[1])), `Missing SW asset: ${m[1]}`);
  }

  const html = fs.readFileSync(path.join(base, "index.html"), "utf8");
  assert.ok(html.includes("This app only records information. Follow your doctor's instructions for all medicines and doses."));
  assert.ok(html.includes("insulin, also set a phone alarm as a backup"));
  assert.ok(html.includes("New update available – Tap to update"));
  assert.ok(html.includes("Check for updates"));

  // Verify sw.js uses prefix-scoped cleanup and network-first navigation/code
  assert.ok(swText.includes('const CACHE_PREFIX = "sugar-log-pwa-"'));
  assert.ok(swText.includes('k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME'));
  assert.ok(swText.includes('cache: "no-cache"'));
  assert.ok(swText.includes('event.request.mode === "navigate"'));
});

function createEmitter() {
  const map = new Map();
  return {
    addEventListener(evt, fn) {
      if (!map.has(evt)) map.set(evt, []);
      map.get(evt).push(fn);
    },
    emit(evt, payload = {}) {
      for (const fn of map.get(evt) || []) fn(payload);
    }
  };
}

test("SW update lifecycle: waiting, updatefound, SKIP_WAITING, single reload, foreground & online checks", async () => {
  const swEmitter = createEmitter();
  const regEmitter = createEmitter();
  const docEmitter = createEmitter();
  const winEmitter = createEmitter();

  let registerArgs = null;
  let updateCallCount = 0;
  let reloadCount = 0;
  let updateReadyCount = 0;
  const postedMessages = [];

  const waitingWorker = {
    state: "installed",
    postMessage(msg) {
      postedMessages.push(msg);
    }
  };

  const installingWorker = {
    state: "installing",
    ...createEmitter()
  };

  const mockReg = {
    waiting: null,
    installing: null,
    ...regEmitter,
    async update() {
      updateCallCount += 1;
    }
  };

  const mockSw = {
    controller: { state: "activated" },
    ...swEmitter,
    async register(url, opts) {
      registerArgs = { url, opts };
      return mockReg;
    },
    async getRegistration() {
      return mockReg;
    }
  };

  let online = true;
  const controller = createSwUpdateController({
    serviceWorker: mockSw,
    doc: Object.assign(docEmitter, { visibilityState: "visible" }),
    win: winEmitter,
    isOnline: () => online,
    onUpdateReady: () => {
      updateReadyCount += 1;
    },
    onReload: () => {
      reloadCount += 1;
    }
  });

  await controller.init("./sw.js");
  assert.equal(registerArgs.url, "./sw.js");
  assert.deepEqual(registerArgs.opts, { updateViaCache: "none" });
  assert.equal(updateCallCount, 1);

  // Foreground return triggers update()
  docEmitter.emit("visibilitychange");
  assert.equal(updateCallCount, 2);

  // Coming back online triggers update()
  winEmitter.emit("online");
  assert.equal(updateCallCount, 3);

  // Offline manual check reports offline gracefully
  online = false;
  const offRes = await controller.checkForUpdates();
  assert.equal(offRes.status, "offline");
  online = true;

  // Up-to-date manual check
  const okRes = await controller.checkForUpdates();
  assert.equal(okRes.status, "up-to-date");

  // New worker discovered via updatefound -> installed
  mockReg.installing = installingWorker;
  regEmitter.emit("updatefound");
  assert.equal(updateReadyCount, 0);
  installingWorker.state = "installed";
  installingWorker.emit("statechange");
  assert.equal(updateReadyCount, 1);

  // Waiting worker receives SKIP_WAITING
  mockReg.waiting = waitingWorker;
  mockReg.installing = null;
  const availRes = await controller.checkForUpdates();
  assert.equal(availRes.status, "update-available");
  assert.equal(controller.applyUpdate(), true);
  assert.deepEqual(postedMessages, [{ type: "SKIP_WAITING" }]);

  // Repeated controllerchange events only reload ONCE
  swEmitter.emit("controllerchange");
  swEmitter.emit("controllerchange");
  assert.equal(reloadCount, 1);
});

test("Admin PIN lock verifies 7516, rejects wrong PIN, and tracks unlock state", async () => {
  assert.equal(await verifyAdminPin("7516", null), true);
  assert.equal(await verifyAdminPin("0000", null), false);
  assert.equal(await verifyAdminPin("", null), false);

  const customHash = await hashPin("9876");
  assert.equal(await verifyAdminPin("9876", customHash), true);
  assert.equal(await verifyAdminPin("7516", customHash), false);

  setAdminUnlocked(false);
  assert.equal(isAdminUnlocked(), false);
  setAdminUnlocked(true);
  assert.equal(isAdminUnlocked(), true);
  setAdminUnlocked(false);
});

test("Cloud sync keeps alarmSound and language per-device, not shared", () => {
  const shared = extractSharedSettings({
    id: "app",
    patientName: "Dad",
    alarmSound: false,
    language: "ta",
    caregiverMode: true,
    ranges: { redLow: 70, greenMin: 80, greenMax: 140, redHigh: 250 }
  });
  assert.equal(shared.patientName, "Dad");
  assert.equal("alarmSound" in shared, false);
  assert.equal("language" in shared, false);
  assert.equal(shared.caregiverMode === undefined, true);
});

test("Semi-circular sugar gauge SVG renders cleanly", () => {
  const svg = renderSugarGaugeSvg(138, { redLow: 70, greenMin: 80, greenMax: 140, redHigh: 250 }, "Daily Avg");
  assert.equal(svg.includes("<svg"), true);
  assert.equal(svg.includes("138"), true);
  const empty = renderSugarGaugeSvg(null, null, "Daily Avg");
  assert.equal(empty.includes("No readings yet"), true);
});

test("Legacy medicine migration infers Breakfast/Lunch/Dinner/Bedtime accurately", () => {
  assert.equal(inferMealFromTime("08:00"), "breakfast");
  assert.equal(inferMealFromTime("13:00"), "lunch");
  assert.equal(inferMealFromTime("20:00"), "dinner");
  assert.equal(inferMealFromTime("22:30"), "bedtime");

  const v1Med = {
    id: "m1",
    name: "Metformin",
    type: "tablet",
    dose: "500mg",
    timesPerDay: 2,
    times: ["08:00", "20:00"]
  };
  const norm = normalizeMedicine(v1Med);
  assert.deepEqual(norm.slots, [
    { meal: "breakfast", time: "08:00", timingPhase: "with_meal" },
    { meal: "dinner", time: "20:00", timingPhase: "with_meal" }
  ]);
  assert.deepEqual(norm.times, ["08:00", "20:00"]);
  assert.equal(norm.dose, "500mg");
});

test("Meal grouping categorizes Breakfast, Lunch, Dinner, Bedtime and Taken/Missed status", () => {
  const meds = [
    { id: "m1", name: "Metformin", type: "tablet", dose: "500mg", meals: ["breakfast", "dinner"] },
    { id: "m2", name: "Atorva", type: "tablet", dose: "10mg", meal: "bedtime", time: "22:00" }
  ];
  const logs = [
    { id: "2026-12-12_m1_0", dateKey: "2026-12-12", medicineId: "m1", doseIndex: 0, takenAt: "08:35", status: "taken" },
    { id: "2026-12-12_m1_1", dateKey: "2026-12-12", medicineId: "m1", doseIndex: 1, takenAt: "", status: "missed" }
  ];
  const groups = groupDosesByMeal(meds, logs, new Date(2026, 11, 12, 12, 0, 0));
  assert.equal(groups.breakfast.length, 1);
  assert.equal(groups.breakfast[0].state, "taken");
  assert.equal(groups.dinner.length, 1);
  assert.equal(groups.dinner[0].state, "missed");
  assert.equal(groups.bedtime.length, 1);
  assert.equal(groups.bedtime[0].state, "upcoming");
});

test("Bulk JSON medicines importer supports flexible formats and preserves exact doses", () => {
  const { medicines, errors } = parseMedicinesJson(EXAMPLE_MEDICINES_JSON, {
    Breakfast: "08:30",
    Lunch: "13:00",
    Dinner: "20:00"
  });
  assert.equal(errors.length, 0);
  assert.equal(medicines.length, 3);
  assert.equal(medicines[0].name, "Ezoper D");
  assert.equal(medicines[0].timingPhase, TIMING_PHASES.BEFORE_FOOD);
  assert.equal(medicines[0].slots[0].time, "08:00");
  assert.equal(medicines[1].name, "Metformin");
  assert.equal(medicines[1].dose, "500mg (1 tablet)");
  assert.deepEqual(
    medicines[1].slots.map((s) => s.meal),
    ["breakfast", "dinner"]
  );
  assert.equal(medicines[2].type, "insulin");
  assert.equal(medicines[2].dose, "10 units");

  assert.throws(() => parseMedicinesJson("{bad json"), /Invalid JSON/);
  assert.throws(() => parseMedicinesJson('[{"name":"X"}]'), /missing "dose"/);
});

test("Before Food timing, active meal windows, milestones, and 5 PM ephemeral report reminder", () => {
  globalThis.localStorage.clear();

  assert.equal(subtractMinutesFromHHMM("08:30", 25), "08:05");
  const ezoper = normalizeMedicine({ id: "e1", name: "Ezoper D", dose: "1 tab", meal: "breakfast", time: "08:30" });
  assert.equal(ezoper.timingPhase, TIMING_PHASES.BEFORE_FOOD);

  // Active meal period boundaries
  assert.equal(getActiveMealPeriod(new Date(2026, 11, 13, 9, 0)), "breakfast");
  assert.equal(getActiveMealPeriod(new Date(2026, 11, 13, 12, 30)), "lunch");
  assert.equal(getActiveMealPeriod(new Date(2026, 11, 13, 18, 0)), "dinner");
  assert.equal(getActiveMealPeriod(new Date(2026, 11, 13, 21, 30)), "bedtime");

  // Milestones from 2026-12-12
  assert.equal(getDayCountSinceStart("2026-12-12", new Date(2026, 11, 12, 10, 0)), 1);
  assert.equal(getDayCountSinceStart("2026-12-12", new Date(2026, 11, 13, 10, 0)), 2);
  assert.equal(getDayCountSinceStart("2026-12-12", new Date(2026, 11, 18, 10, 0)), 7);
  assert.equal(getActiveMilestone(2), null);
  assert.equal(getActiveMilestone(7)?.key, "7d");
  dismissMilestone("7d");
  assert.equal(getActiveMilestone(7), null);
  assert.equal(getActiveMilestone(15)?.key, "15d");

  // 5 PM ephemeral report reminder
  assert.equal(shouldShowDailyReportReminder(new Date(2026, 11, 13, 16, 30), "2026-12-13"), false);
  assert.equal(shouldShowDailyReportReminder(new Date(2026, 11, 13, 17, 15), "2026-12-13"), true);
  snoozeDailyReportReminder(30, new Date(2026, 11, 13, 17, 15).getTime());
  assert.equal(shouldShowDailyReportReminder(new Date(2026, 11, 13, 17, 25), "2026-12-13"), false);
  dismissDailyReportReminder("2026-12-13");
  assert.equal(shouldShowDailyReportReminder(new Date(2026, 11, 13, 19, 0), "2026-12-13"), false);
});

test("Locked viewport shell, OLED dark mode, compact sizing, and redesigned History/Reports exist", () => {
  const base = path.resolve("SugarLog");
  const html = fs.readFileSync(path.join(base, "index.html"), "utf8");
  const css = fs.readFileSync(path.join(base, "css", "styles.css"), "utf8");
  const appJs = fs.readFileSync(path.join(base, "js", "app.js"), "utf8");

  assert.ok(html.includes('class="app-shell"'));
  assert.ok(html.includes('class="app-viewport"'));
  assert.ok(html.includes('id="btn-fullscreen"'));
  assert.ok(html.includes('id="due-now-pill"'));
  assert.ok(html.includes('id="med-timing-phase"'));
  assert.ok(html.includes('id="history-kpi-strip"'));
  assert.ok(html.includes('id="btn-rep-15d"'));
  assert.ok(html.includes('id="btn-rep-30d"'));
  assert.ok(html.includes('id="report-selected-date-label"'));
  assert.ok(html.includes('id="report-empty-warn"'));
  assert.ok(html.includes("Daily Hospital Report: Have you sent today's report?"));
  assert.ok(html.includes("Yes, Already Sent"));
  assert.ok(html.includes("Send Report Now"));
  assert.ok(html.includes("Remind in 30 min"));

  assert.ok(appJs.includes("Before Food (Take First)"));
  assert.ok(appJs.includes("Before-food tablet due before eating & before insulin — Taken?"));
  assert.ok(appJs.includes("rawSugarLogs.filter((s) => s.dateKey === dateKey)"));
  assert.ok(appJs.includes("rawFoodLogs.filter((f) => f.dateKey === dateKey)"));

  assert.ok(css.includes("#05070b"));
  assert.ok(css.includes("#111622"));
  assert.ok(css.includes("font-size: 16px;"));
  assert.ok(css.includes("content-visibility: auto;"));
  assert.ok(css.includes("100dvh"));
});

test("Admin-only dedicated tab, Food meal editing, and any-day Daily Timeline editor exist", () => {
  const base = path.resolve("SugarLog");
  const html = fs.readFileSync(path.join(base, "index.html"), "utf8");
  const css = fs.readFileSync(path.join(base, "css", "styles.css"), "utf8");
  const appJs = fs.readFileSync(path.join(base, "js", "app.js"), "utf8");

  // Hidden Admin nav tab by default + Admin screen + modals + Food/History hooks
  assert.ok(html.includes('id="nav-admin-tab" class="nav-btn hidden" data-screen="admin"'));
  assert.ok(html.includes('id="screen-admin"'));
  assert.ok(html.includes('id="admin-edit-date"'));
  assert.ok(html.includes('id="btn-admin-yesterday"'));
  assert.ok(html.includes('id="btn-admin-today"'));
  assert.ok(html.includes('id="btn-admin-cat-all"'));
  assert.ok(html.includes('id="btn-admin-cat-sugar"'));
  assert.ok(html.includes('id="btn-admin-cat-meals"'));
  assert.ok(html.includes('id="btn-admin-cat-meds"'));
  assert.ok(html.includes('id="admin-sugar-modal"'));
  assert.ok(html.includes('id="admin-food-modal"'));
  assert.ok(html.includes('id="food-admin-date-group"'));
  assert.ok(html.includes('id="btn-hist-admin-any-day"'));

  // app.js enforces Admin lock & provides editing across Admin tab, Food Log, and History Timeline
  assert.ok(appJs.includes('if (screenName === "admin" && !isAdminUnlocked())'));
  assert.ok(appJs.includes("normalizeFoodLog,"));
  assert.ok(appJs.includes('else if (currentScreen === "admin") renderAdminScreen();'));
  assert.ok(appJs.includes("function syncAdminUI()"));
  assert.ok(appJs.includes("async function renderAdminScreen()"));
  assert.ok(appJs.includes("function openAdminSugarModal("));
  assert.ok(appJs.includes("function openAdminFoodModal("));
  assert.ok(appJs.includes("btn-edit-meal"));
  assert.ok(appJs.includes("hist-edit-sugar"));
  assert.ok(appJs.includes("hist-edit-food"));
  assert.ok(appJs.includes("btn-admin-open-day"));

  // Styles for 6-tab compact nav and Admin rows
  assert.ok(css.includes(".bottom-nav.admin-nav-active .nav-btn"));
  assert.ok(css.includes(".admin-row"));
  assert.ok(css.includes(".hist-timeline-section"));
});
