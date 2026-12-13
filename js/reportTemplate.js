/**
 * Daily & Period Report Templates (WhatsApp syntax only: *bold*, _italic_, - bullets).
 * Edit this single file to customize the report format.
 */
import { evaluateSugarStatus } from "./db.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatReadableDate(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${d} ${MONTHS[dt.getMonth()]} ${y}`;
}

export function formatShortDate(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${d} ${MONTHS[dt.getMonth()]}`;
}

export function formatHistoryDayLabel(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${WEEKDAYS[dt.getDay()]}, ${d} ${MONTHS[dt.getMonth()]}`;
}

export function formatTime12h(hhmm) {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(String(hhmm).trim())) return hhmm || "";
  const [hh, mm] = String(hhmm).trim().split(":").map(Number);
  const suffix = hh >= 12 ? "PM" : "AM";
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${suffix}`;
}

export function buildDailyReportText({
  dateKey,
  patientName,
  sugarBySlot,
  meals
}) {
  const dateStr = formatReadableDate(dateKey);
  const nameStr = patientName && patientName.trim() ? patientName.trim() : "Not set";

  const fVal = sugarBySlot.fasting ? sugarBySlot.fasting.value : "--";
  const abVal = sugarBySlot.afterBreakfast ? sugarBySlot.afterBreakfast.value : "--";
  const alVal = sugarBySlot.afterLunchDinner ? sugarBySlot.afterLunchDinner.value : "--";
  const btVal = sugarBySlot.bedtime ? sugarBySlot.bedtime.value : "--";

  const mealLines = (meals || []).length
    ? meals.map((m) => {
        const tStr = m.time ? ` ${formatTime12h(m.time)}` : "";
        const desc = m.status === "skipped" ? "Skipped" : m.description || "Logged";
        return `- ${m.mealType}${tStr}: ${desc}`;
      })
    : ["- None logged"];

  return [
    "*Daily Sugar Report*",
    `_Patient: ${nameStr} | ${dateStr}_`,
    "",
    "*Sugar (mg/dL)*",
    `- Fasting: ${fVal}`,
    `- After breakfast (2h): ${abVal}`,
    `- After lunch: ${alVal}`,
    `- Bedtime: ${btVal}`,
    "",
    "*Meals*",
    ...mealLines
  ].join("\n");
}

function avgOrDash(arr) {
  if (!arr.length) return "--";
  return String(Math.round(arr.reduce((a, b) => a + b, 0) / arr.length));
}

export function buildPeriodReportText({
  daysCount = 7,
  startDateKey,
  endDateKey,
  patientName,
  sugarReadings = [],
  ranges = null
}) {
  const nameStr = patientName && patientName.trim() ? patientName.trim() : "Not set";
  const rangeStr = `${formatReadableDate(startDateKey)} - ${formatReadableDate(endDateKey)}`;
  const title =
    daysCount >= 30
      ? "*1-Month Sugar Report*"
      : daysCount === 15
      ? "*15-Day Sugar Report*"
      : "*7-Day Sugar Report*";

  const vals = sugarReadings.map((r) => Number(r.value)).filter((n) => !Number.isNaN(n));
  const avg = avgOrDash(vals);
  const min = vals.length ? Math.min(...vals) : "--";
  const max = vals.length ? Math.max(...vals) : "--";

  const hasAnyRange =
    ranges &&
    (ranges.redLow !== null || ranges.greenMin !== null || ranges.greenMax !== null || ranges.redHigh !== null);
  let inRangeStr = "--";
  if (vals.length && hasAnyRange) {
    const inCnt = vals.filter((v) => evaluateSugarStatus(v, ranges) === "green").length;
    inRangeStr = `${Math.round((inCnt / vals.length) * 100)}%`;
  }

  // Slot averages
  const slotBuckets = { fasting: [], afterBreakfast: [], afterLunchDinner: [], bedtime: [] };
  const byDay = new Map();

  for (const r of sugarReadings) {
    const v = Number(r.value);
    if (Number.isNaN(v)) continue;
    if (slotBuckets[r.slot]) slotBuckets[r.slot].push(v);
    if (!byDay.has(r.dateKey)) byDay.set(r.dateKey, {});
    byDay.get(r.dateKey)[r.slot] = v;
  }

  const dayLines = [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([dk, s]) => {
      const f = s.fasting ?? "--";
      const ab = s.afterBreakfast ?? "--";
      const al = s.afterLunchDinner ?? "--";
      const bt = s.bedtime ?? "--";
      return `- ${formatShortDate(dk)}: F ${f} | AB ${ab} | AL ${al} | BT ${bt}`;
    });

  return [
    title,
    `_Patient: ${nameStr} | ${rangeStr}_`,
    "",
    "*Overview*",
    `- Total readings: ${vals.length}`,
    `- Average: ${avg} mg/dL | In-Range: ${inRangeStr}`,
    `- Lowest: ${min} mg/dL | Highest: ${max} mg/dL`,
    "",
    "*Slot Breakdown*",
    `- Fasting: ${avgOrDash(slotBuckets.fasting)} | After Breakfast (2h): ${avgOrDash(slotBuckets.afterBreakfast)}`,
    `- After Lunch/Dinner: ${avgOrDash(slotBuckets.afterLunchDinner)} | Bedtime: ${avgOrDash(slotBuckets.bedtime)}`,
    "",
    "*Day-by-Day Log*",
    ...(dayLines.length ? dayLines : ["- No readings logged"])
  ].join("\n");
}

export function buildRangeReportText({ days = 7, ...rest }) {
  return buildPeriodReportText({ daysCount: days, ...rest });
}

export function buildWeeklyReportText(params) {
  return buildPeriodReportText({ daysCount: 7, ...params });
}

export function buildWhatsAppUrl(reportText, hospitalWhatsApp) {
  const cleaned = (hospitalWhatsApp || "").replace(/[^\d]/g, "");
  const encoded = encodeURIComponent(reportText);
  return cleaned ? `https://wa.me/${cleaned}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function buildMailtoUrl(reportText, hospitalEmail, dateKey, patientName) {
  const to = (hospitalEmail || "").trim();
  const subject = encodeURIComponent(
    `Sugar Report - ${formatReadableDate(dateKey)}${patientName ? ` (${patientName})` : ""}`
  );
  const body = encodeURIComponent(reportText);
  return `mailto:${to}?subject=${subject}&body=${body}`;
}
