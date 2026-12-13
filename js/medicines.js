/**
 * Meal-categorized medicine helpers & bulk JSON importer.
 * Strictly preserves exact doctor-prescribed names, types, and doses.
 * Never suggests, calculates, or modifies doses.
 */

export const MEAL_CATEGORIES = [
  { key: "breakfast", label: "Breakfast", subLabel: "Morning", icon: "🌅", defaultTime: "08:30" },
  { key: "lunch", label: "Lunch", subLabel: "Afternoon", icon: "☀️", defaultTime: "13:00" },
  { key: "dinner", label: "Dinner", subLabel: "Night", icon: "🌙", defaultTime: "20:00" },
  { key: "bedtime", label: "Bedtime", subLabel: "Before Sleep", icon: "🛏️", defaultTime: "22:00" }
];

export const TIMING_PHASES = {
  BEFORE_FOOD: "before_food",
  WITH_MEAL: "with_meal",
  BEDTIME: "bedtime"
};

export const EXAMPLE_MEDICINES_JSON = JSON.stringify(
  [
    {
      name: "Ezoper D",
      type: "tablet",
      dose: "1 tablet",
      meal: "breakfast",
      time: "08:00",
      timingPhase: "before_food"
    },
    {
      name: "Metformin",
      type: "tablet",
      dose: "500mg (1 tablet)",
      meals: ["breakfast", "dinner"],
      timingPhase: "with_meal"
    },
    {
      name: "Basal Insulin",
      type: "insulin",
      dose: "10 units",
      meal: "bedtime",
      time: "22:00",
      timingPhase: "bedtime"
    }
  ],
  null,
  2
);

export function normalizeMealKey(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return null;
  if (s === "breakfast" || s === "morning" || s === "am" || s === "before breakfast" || s === "after breakfast") {
    return "breakfast";
  }
  if (s === "lunch" || s === "afternoon" || s === "noon" || s === "after lunch") {
    return "lunch";
  }
  if (s === "dinner" || s === "evening" || s === "night" || s === "pm" || s === "supper") {
    return "dinner";
  }
  if (s === "bedtime" || s === "bed" || s === "sleep" || s === "hs") {
    return "bedtime";
  }
  return null;
}

export function normalizeTimingPhase(raw, mealKey = "breakfast", medName = "", beforeFoodFlag = false) {
  const s = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (s === "before_food" || s === "before_meal" || s === "pre_meal" || s === "before_insulin" || s === "empty_stomach") {
    return TIMING_PHASES.BEFORE_FOOD;
  }
  if (s === "bedtime" || s === "bed") {
    return TIMING_PHASES.BEDTIME;
  }
  if (s === "with_meal" || s === "after_meal" || s === "with_food" || s === "after_food") {
    return TIMING_PHASES.WITH_MEAL;
  }
  if (beforeFoodFlag === true || /ezoper/i.test(String(medName || ""))) {
    return TIMING_PHASES.BEFORE_FOOD;
  }
  if (mealKey === "bedtime") {
    return TIMING_PHASES.BEDTIME;
  }
  return TIMING_PHASES.WITH_MEAL;
}

export function inferMealFromTime(hhmm) {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(String(hhmm).trim())) {
    return "breakfast";
  }
  const [hh, mm] = String(hhmm).trim().split(":").map(Number);
  const mins = hh * 60 + mm;
  if (mins >= 240 && mins < 690) return "breakfast"; // 04:00 - 11:29
  if (mins >= 690 && mins < 990) return "lunch";      // 11:30 - 16:29
  if (mins >= 990 && mins < 1260) return "dinner";    // 16:30 - 20:59
  return "bedtime";                                   // 21:00 - 03:59
}

export function getDefaultTimeForMeal(mealKey, settingsMealTimes = {}) {
  const map = {
    breakfast: settingsMealTimes.Breakfast || "08:30",
    lunch: settingsMealTimes.Lunch || "13:00",
    dinner: settingsMealTimes.Dinner || "20:00",
    bedtime: "22:00"
  };
  return map[mealKey] || "08:30";
}

function padTime(hhmm, fallback) {
  const s = String(hhmm || "").trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const hh = Math.min(23, Math.max(0, Number(m[1])));
  const mm = Math.min(59, Math.max(0, Number(m[2])));
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/**
 * Ensures any v1/v2/v3 medicine record has normalized `slots` [{ meal, time, timingPhase }]
 * and `timingPhase`, while keeping `times` and `timesPerDay` intact for backward compatibility.
 */
export function normalizeMedicine(med, settingsMealTimes = {}) {
  if (!med || typeof med !== "object") return med;

  const baseName = med.name || "";
  const baseBeforeFood = Boolean(med.beforeFood);
  let slots = [];

  if (Array.isArray(med.slots) && med.slots.length > 0) {
    slots = med.slots.map((sl) => {
      const meal = normalizeMealKey(sl.meal) || inferMealFromTime(sl.time);
      const timingPhase = normalizeTimingPhase(sl.timingPhase ?? med.timingPhase, meal, baseName, baseBeforeFood);
      return {
        meal,
        time: padTime(sl.time, getDefaultTimeForMeal(meal, settingsMealTimes)),
        timingPhase
      };
    });
  } else if (Array.isArray(med.times) && med.times.length > 0) {
    slots = med.times.map((t, idx) => {
      const mealFromMeals = Array.isArray(med.meals) ? normalizeMealKey(med.meals[idx]) : null;
      const meal = mealFromMeals || inferMealFromTime(t);
      const timingPhase = normalizeTimingPhase(med.timingPhase, meal, baseName, baseBeforeFood);
      return {
        meal,
        time: padTime(t, getDefaultTimeForMeal(meal, settingsMealTimes)),
        timingPhase
      };
    });
  } else if (Array.isArray(med.meals) && med.meals.length > 0) {
    slots = med.meals.map((m) => {
      const meal = normalizeMealKey(m) || "breakfast";
      const timingPhase = normalizeTimingPhase(med.timingPhase, meal, baseName, baseBeforeFood);
      return { meal, time: getDefaultTimeForMeal(meal, settingsMealTimes), timingPhase };
    });
  } else {
    const meal = normalizeMealKey(med.meal) || "breakfast";
    const timingPhase = normalizeTimingPhase(med.timingPhase, meal, baseName, baseBeforeFood);
    slots = [{ meal, time: getDefaultTimeForMeal(meal, settingsMealTimes), timingPhase }];
  }

  const primaryPhase = slots[0]?.timingPhase || normalizeTimingPhase(med.timingPhase, slots[0]?.meal || "breakfast", baseName, baseBeforeFood);

  return {
    ...med,
    type: String(med.type || "tablet").toLowerCase() === "insulin" ? "insulin" : "tablet",
    timingPhase: primaryPhase,
    slots,
    times: slots.map((s) => s.time),
    timesPerDay: slots.length
  };
}

/**
 * Current meal window:
 * - Breakfast: before 11:30 AM (04:00 - 11:29)
 * - Lunch: 11:30 AM - 4:30 PM (11:30 - 16:29)
 * - Dinner: 4:30 PM - 9:00 PM (16:30 - 20:59)
 * - Bedtime: after 9:00 PM (21:00 - 03:59)
 */
export function getActiveMealPeriod(nowDate = new Date()) {
  const mins = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (mins >= 240 && mins < 690) return "breakfast";
  if (mins >= 690 && mins < 990) return "lunch";
  if (mins >= 990 && mins < 1260) return "dinner";
  return "bedtime";
}

export function groupDosesByMeal(medicines = [], medLogs = [], nowDate = new Date(), settingsMealTimes = {}) {
  const groups = {
    breakfast: [],
    lunch: [],
    dinner: [],
    bedtime: []
  };

  const nowMins = nowDate.getHours() * 60 + nowDate.getMinutes();

  for (const rawMed of medicines) {
    const med = normalizeMedicine(rawMed, settingsMealTimes);
    med.slots.forEach((slot, doseIndex) => {
      const log = medLogs.find((l) => l.medicineId === med.id && l.doseIndex === doseIndex);
      const [hh, mm] = (slot.time || "08:30").split(":").map(Number);
      const schedMins = hh * 60 + mm;

      let state = "upcoming";
      if (log) {
        if (log.status === "taken") state = "taken";
        else if (log.status === "missed" || log.status === "skipped") state = "missed";
        else state = "taken";
      } else if (nowMins > schedMins + 60) {
        state = "overdue";
      } else if (nowMins >= schedMins - 30) {
        state = "due";
      }

      groups[slot.meal].push({
        med,
        doseIndex,
        meal: slot.meal,
        timeStr: slot.time,
        timingPhase: slot.timingPhase || med.timingPhase || TIMING_PHASES.WITH_MEAL,
        schedMins,
        log: log || null,
        state
      });
    });
  }

  for (const key of Object.keys(groups)) {
    // Put before_food tablets first within each meal so Dad sees them before meal/insulin!
    const phaseRank = (p) => (p === TIMING_PHASES.BEFORE_FOOD ? 0 : 1);
    groups[key].sort(
      (a, b) =>
        phaseRank(a.timingPhase) - phaseRank(b.timingPhase) ||
        a.schedMins - b.schedMins ||
        a.med.name.localeCompare(b.med.name)
    );
  }

  return groups;
}

/**
 * Parses caregiver-supplied JSON into normalized medicine objects.
 * Supports:
 * - Array of medicines OR { medicines: [...] }
 * - `meal`, `meals`, `slots`, `times`, `timingPhase`, `beforeFood`
 */
export function parseMedicinesJson(jsonText, settingsMealTimes = {}, makeId = null) {
  let parsed;
  try {
    parsed = JSON.parse(String(jsonText || "").trim());
  } catch (err) {
    throw new Error(`Invalid JSON syntax: ${err.message}`);
  }

  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.medicines) ? parsed.medicines : null;
  if (!list || list.length === 0) {
    throw new Error('JSON must be a non-empty array of medicines (or {"medicines": [...]}).');
  }

  const medicines = [];
  const errors = [];

  list.forEach((item, idx) => {
    const rowNum = idx + 1;
    if (!item || typeof item !== "object") {
      errors.push(`Item #${rowNum} is not an object.`);
      return;
    }
    const name = String(item.name || "").trim();
    const dose = String(item.dose || "").trim();
    if (!name) {
      errors.push(`Item #${rowNum} is missing "name".`);
      return;
    }
    if (!dose) {
      errors.push(`Item #${rowNum} (${name}) is missing "dose".`);
      return;
    }

    const type = String(item.type || "tablet").toLowerCase().includes("insulin") ? "insulin" : "tablet";
    const beforeFoodFlag = Boolean(item.beforeFood);
    let slots = [];

    if (Array.isArray(item.slots) && item.slots.length > 0) {
      slots = item.slots.map((s) => {
        const meal = normalizeMealKey(s.meal) || inferMealFromTime(s.time);
        const timingPhase = normalizeTimingPhase(s.timingPhase ?? item.timingPhase, meal, name, beforeFoodFlag);
        return { meal, time: padTime(s.time, getDefaultTimeForMeal(meal, settingsMealTimes)), timingPhase };
      });
    } else if (Array.isArray(item.meals) && item.meals.length > 0) {
      slots = item.meals.map((m, mIdx) => {
        const meal = normalizeMealKey(m) || "breakfast";
        let time = getDefaultTimeForMeal(meal, settingsMealTimes);
        if (Array.isArray(item.times) && item.times[mIdx]) {
          time = padTime(item.times[mIdx], time);
        } else if (item.times && typeof item.times === "object" && item.times[meal]) {
          time = padTime(item.times[meal], time);
        }
        const timingPhase = normalizeTimingPhase(item.timingPhase, meal, name, beforeFoodFlag);
        return { meal, time, timingPhase };
      });
    } else if (item.meal) {
      const meal = normalizeMealKey(item.meal) || "breakfast";
      const time = padTime(item.time, getDefaultTimeForMeal(meal, settingsMealTimes));
      const timingPhase = normalizeTimingPhase(item.timingPhase, meal, name, beforeFoodFlag);
      slots = [{ meal, time, timingPhase }];
    } else if (Array.isArray(item.times) && item.times.length > 0) {
      slots = item.times.map((t) => {
        const meal = inferMealFromTime(t);
        const timingPhase = normalizeTimingPhase(item.timingPhase, meal, name, beforeFoodFlag);
        return { meal, time: padTime(t, getDefaultTimeForMeal(meal, settingsMealTimes)), timingPhase };
      });
    } else if (item.time) {
      const meal = inferMealFromTime(item.time);
      const timingPhase = normalizeTimingPhase(item.timingPhase, meal, name, beforeFoodFlag);
      slots = [{ meal, time: padTime(item.time, getDefaultTimeForMeal(meal, settingsMealTimes)), timingPhase }];
    } else {
      const timingPhase = normalizeTimingPhase(item.timingPhase, "breakfast", name, beforeFoodFlag);
      slots = [{ meal: "breakfast", time: getDefaultTimeForMeal("breakfast", settingsMealTimes), timingPhase }];
    }

    const id =
      (item.id && String(item.id).trim()) ||
      (typeof makeId === "function" ? makeId() : `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`);

    medicines.push({
      id,
      name,
      type,
      dose,
      timingPhase: slots[0]?.timingPhase || TIMING_PHASES.WITH_MEAL,
      slots,
      times: slots.map((s) => s.time),
      timesPerDay: slots.length
    });
  });

  if (errors.length > 0 && medicines.length === 0) {
    throw new Error(errors.join(" "));
  }

  return { medicines, errors };
}
