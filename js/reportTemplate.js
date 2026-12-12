/**
 * Daily & Weekly Report Templates (WhatsApp syntax only: *bold*, _italic_, - bullets).
 * Edit this single file to customize the report format.
 */

export function formatReadableDate(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d} ${months[dt.getMonth()]} ${y}`;
}

export function formatTime12h(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return hhmm || "";
  const [hh, mm] = hhmm.split(":").map(Number);
  const suffix = hh >= 12 ? "PM" : "AM";
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${suffix}`;
}

export function buildDailyReportText({
  dateKey,
  patientName,
  sugarBySlot,
  meals,
  takenMeds,
  missedMeds,
  notes
}) {
  const dateStr = formatReadableDate(dateKey);
  const nameStr = patientName && patientName.trim() ? patientName.trim() : "Not set";

  const fVal = sugarBySlot.fasting ? sugarBySlot.fasting.value : "--";
  const abVal = sugarBySlot.afterBreakfast ? sugarBySlot.afterBreakfast.value : "--";
  const alVal = sugarBySlot.afterLunchDinner ? sugarBySlot.afterLunchDinner.value : "--";
  const btVal = sugarBySlot.bedtime ? sugarBySlot.bedtime.value : "--";

  const mealLines = meals.length
    ? meals.map((m) => {
        const tStr = m.time ? ` ${formatTime12h(m.time)}` : "";
        const desc = m.status === "skipped" ? "Skipped" : m.description || "Logged";
        return `- ${m.mealType}${tStr}: ${desc}`;
      })
    : ["- None logged"];

  const takenStr = takenMeds.length ? takenMeds.join(", ") : "None";
  const missedStr = missedMeds.length ? missedMeds.join(", ") : "None";
  const notesStr = notes.length ? notes.join("; ") : "None";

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
    ...mealLines,
    "",
    "*Medicines*",
    `- Taken: ${takenStr}`,
    `- Missed: ${missedStr}`,
    "",
    `*Notes:* ${notesStr}`
  ].join("\n");
}

export function buildWeeklyReportText({
  startDateKey,
  endDateKey,
  patientName,
  sugarReadings,
  takenCount,
  missedCount
}) {
  const nameStr = patientName && patientName.trim() ? patientName.trim() : "Not set";
  const rangeStr = `${formatReadableDate(startDateKey)} - ${formatReadableDate(endDateKey)}`;

  const vals = sugarReadings.map((r) => Number(r.value)).filter((n) => !Number.isNaN(n));
  const avg = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : "--";
  const min = vals.length ? Math.min(...vals) : "--";
  const max = vals.length ? Math.max(...vals) : "--";

  // Group readings by day
  const byDay = new Map();
  for (const r of sugarReadings) {
    if (!byDay.has(r.dateKey)) byDay.set(r.dateKey, []);
    byDay.get(r.dateKey).push(`${r.slot}: ${r.value}`);
  }
  const dayLines = [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([dk, items]) => `- ${formatReadableDate(dk)}: ${items.join(", ")}`);

  return [
    "*Weekly Sugar Summary*",
    `_Patient: ${nameStr} | ${rangeStr}_`,
    "",
    "*Overview*",
    `- Total readings: ${vals.length}`,
    `- Average: ${avg} mg/dL`,
    `- Lowest: ${min} mg/dL | Highest: ${max} mg/dL`,
    "",
    "*Medicines (7 days)*",
    `- Taken: ${takenCount}`,
    `- Missed: ${missedCount}`,
    "",
    "*Daily Readings*",
    ...(dayLines.length ? dayLines : ["- No readings logged"])
  ].join("\n");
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
