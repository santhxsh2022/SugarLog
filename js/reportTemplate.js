/**
 * Daily Report Template — Edit this single file to customize the daily summary text.
 */

export function formatReadableDate(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d} ${months[dt.getMonth()]} ${y}`;
}

/**
 * Builds the plain-text daily report.
 * @param {Object} params
 * @param {string} params.dateKey - YYYY-MM-DD
 * @param {string} params.patientName
 * @param {Object} params.sugarBySlot - { fasting, afterBreakfast, afterLunchDinner, bedtime }
 * @param {Array}  params.meals - Array of { mealType, time, description }
 * @param {Array}  params.takenMeds - Array of strings e.g. "Metformin 500mg (08:05)"
 * @param {Array}  params.missedMeds - Array of strings e.g. "Insulin 10 units (20:00)"
 * @param {Array}  params.notes - Array of note strings
 * @returns {string}
 */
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
  const nameStr = patientName && patientName.trim() ? patientName.trim() : "[Not set]";

  const fVal = sugarBySlot.fasting ? sugarBySlot.fasting.value : "--";
  const abVal = sugarBySlot.afterBreakfast ? sugarBySlot.afterBreakfast.value : "--";
  const alVal = sugarBySlot.afterLunchDinner ? sugarBySlot.afterLunchDinner.value : "--";
  const btVal = sugarBySlot.bedtime ? sugarBySlot.bedtime.value : "--";

  const mealsStr = meals.length
    ? meals.map((m) => `${m.mealType}${m.time ? ` (${m.time})` : ""}: ${m.description || "Logged"}`).join("; ")
    : "None logged";

  const takenStr = takenMeds.length ? takenMeds.join(", ") : "None";
  const missedStr = missedMeds.length ? missedMeds.join(", ") : "None";
  const notesStr = notes.length ? notes.join("; ") : "None";

  return [
    `Date: ${dateStr} | Patient: ${nameStr}`,
    `Fasting: ${fVal} | After breakfast: ${abVal} | After lunch: ${alVal} | Bedtime: ${btVal}`,
    `Meals: ${mealsStr}`,
    `Medicines taken: ${takenStr} | Missed: ${missedStr}`,
    `Notes: ${notesStr}`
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
    `Daily Health Report - ${formatReadableDate(dateKey)}${patientName ? ` (${patientName})` : ""}`
  );
  const body = encodeURIComponent(reportText);
  return `mailto:${to}?subject=${subject}&body=${body}`;
}
