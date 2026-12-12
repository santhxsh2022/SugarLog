import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_SETTINGS, evaluateSugarStatus } from "../js/db.js";
import { buildDailyReportText, buildWhatsAppUrl, buildMailtoUrl } from "../js/reportTemplate.js";
import { generateReportPdfBlob } from "../js/pdf.js";
import { renderSugarChartSvg } from "../js/chart.js";
import {
  isReminderActiveNow,
  snoozeReminder,
  dismissReminderForToday
} from "../js/reminders.js";

// Simple localStorage mock for Node
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};

test("NO hardcoded medical defaults for sugar ranges", () => {
  assert.deepEqual(DEFAULT_SETTINGS.ranges, {
    redLow: null,
    greenMin: null,
    greenMax: null,
    redHigh: null
  });
  assert.equal(evaluateSugarStatus(120, DEFAULT_SETTINGS.ranges), "neutral");
  assert.equal(evaluateSugarStatus(300, DEFAULT_SETTINGS.ranges), "neutral");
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

test("Daily report formatting and WhatsApp/Email links", () => {
  const text = buildDailyReportText({
    dateKey: "2026-12-12",
    patientName: "Ramesh",
    sugarBySlot: {
      fasting: { value: 110 },
      afterBreakfast: { value: 160 },
      afterLunchDinner: { value: 180 },
      bedtime: { value: 140 }
    },
    meals: [{ mealType: "Breakfast", time: "08:30", description: "Idli" }],
    takenMeds: ["Metformin 500mg (08:05)"],
    missedMeds: ["Insulin 10 units (20:00)"],
    notes: ["Felt good"]
  });

  assert.match(text, /^Date: 12 Dec 2026 \| Patient: Ramesh/m);
  assert.match(text, /Fasting: 110 \| After breakfast: 160 \| After lunch: 180 \| Bedtime: 140/);
  assert.match(text, /Meals: Breakfast \(08:30\): Idli/);
  assert.match(text, /Medicines taken: Metformin 500mg \(08:05\) \| Missed: Insulin 10 units \(20:00\)/);
  assert.match(text, /Notes: Felt good/);

  const waWithNum = buildWhatsAppUrl(text, "+91 98765-43210");
  assert.ok(waWithNum.startsWith("https://wa.me/919876543210?text="));

  const waNoNum = buildWhatsAppUrl(text, "");
  assert.ok(waNoNum.startsWith("https://wa.me/?text="));

  const mailUrl = buildMailtoUrl(text, "clinic@example.com", "2026-12-12", "Ramesh");
  assert.ok(mailUrl.startsWith("mailto:clinic@example.com?subject="));
});

test("Offline PDF generation produces valid PDF 1.4", async () => {
  const blob = generateReportPdfBlob("Daily Report", "Date: 12 Dec 2026 | Patient: Ramesh\nFasting: 110");
  const content = await blob.text();
  assert.ok(content.startsWith("%PDF-1.4\n"));
  assert.ok(content.trimEnd().endsWith("%%EOF"));
});

test("SVG chart renders for readings", () => {
  const svg = renderSugarChartSvg(
    [
      { dateKey: "2026-12-10", dateTime: "2026-12-10T08:00", value: 110 },
      { dateKey: "2026-12-12", dateTime: "2026-12-12T08:00", value: 145 }
    ],
    { redLow: 70, greenMin: 80, greenMax: 140, redHigh: 250 }
  );
  assert.ok(svg.includes("<svg"));
  assert.ok(svg.includes("<polyline"));
  assert.ok(svg.includes("<circle"));
});

test("Reminders fire on time, snooze for 10 minutes, and dismiss for today", () => {
  globalThis.localStorage.clear();
  const now = new Date(2026, 11, 12, 8, 15, 0); // 08:15
  const id = "med_1_0_2026-12-12";

  assert.equal(isReminderActiveNow(id, "08:00", now, "2026-12-12"), true);
  assert.equal(isReminderActiveNow(id, "09:00", now, "2026-12-12"), false);

  snoozeReminder(id, 10);
  assert.equal(isReminderActiveNow(id, "08:00", now, "2026-12-12"), false);

  dismissReminderForToday(id, "2026-12-12");
  assert.equal(isReminderActiveNow(id, "08:00", now, "2026-12-12"), false);
});

test("Service Worker ASSETS and Manifest icons all exist on disk", () => {
  const swText = fs.readFileSync("sw.js", "utf8");
  const match = swText.match(/const ASSETS = \[([\s\S]*?)\];/);
  assert.ok(match, "ASSETS array should exist in sw.js");
  const entries = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  for (const rel of entries) {
    if (rel === "./") continue;
    const p = path.resolve(rel);
    assert.ok(fs.existsSync(p), `Missing SW asset: ${rel}`);
  }

  const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.resolve(icon.src)), `Missing manifest icon: ${icon.src}`);
  }
});

test("Required disclaimer is present in index.html", () => {
  const html = fs.readFileSync("index.html", "utf8");
  assert.ok(
    html.includes("This app only records information. Follow your doctor's instructions for all medicines and doses.")
  );
});
