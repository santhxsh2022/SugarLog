/**
 * Local-only IndexedDB storage layer (Schema v2 with v1 -> v2 migration).
 * No backend, no login. All data stays on the user's device.
 */

export const DB_NAME = "elderly_diabetes_pwa_db";
export const DB_VERSION = 2;
export const CURRENT_SCHEMA_VERSION = 2;

export const DEFAULT_SETTINGS = {
  id: "app",
  schemaVersion: CURRENT_SCHEMA_VERSION,
  patientName: "",
  hospitalWhatsApp: "",
  hospitalEmail: "",
  language: "en",
  caregiverMode: false,
  alarmSound: true,
  // NO hardcoded medical defaults for sugar ranges; caregiver enters doctor's limits.
  ranges: {
    redLow: null,
    greenMin: null,
    greenMax: null,
    redHigh: null
  },
  sugarReminderTimes: {
    fasting: "07:30",
    afterBreakfast: "10:30",
    afterLunchDinner: "15:00",
    bedtime: "22:00"
  },
  // Smart meal flow settings
  mealTimes: {
    Breakfast: "08:30",
    Lunch: "13:00",
    Dinner: "20:00"
  },
  postMealGapMinutes: 120,
  trackingStartDate: "2026-12-12",
  adminPinHash: null,
  lastBackupAt: null,
  lastBackupReminderAt: null
};

/**
 * Migrates v1 (or partial) settings to v2 without overwriting existing user data.
 */
export function migrateSettings(saved) {
  if (!saved || typeof saved !== "object") {
    return structuredClone(DEFAULT_SETTINGS);
  }
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    ...saved,
    id: "app",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ranges: {
      ...DEFAULT_SETTINGS.ranges,
      ...(saved.ranges || {})
    },
    sugarReminderTimes: {
      ...DEFAULT_SETTINGS.sugarReminderTimes,
      ...(saved.sugarReminderTimes || {})
    },
    mealTimes: {
      ...DEFAULT_SETTINGS.mealTimes,
      ...(saved.mealTimes || {})
    },
    postMealGapMinutes:
      typeof saved.postMealGapMinutes === "number" && saved.postMealGapMinutes > 0
        ? saved.postMealGapMinutes
        : DEFAULT_SETTINGS.postMealGapMinutes,
    trackingStartDate:
      typeof saved.trackingStartDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(saved.trackingStartDate)
        ? saved.trackingStartDate
        : DEFAULT_SETTINGS.trackingStartDate
  };
}

export function normalizeFoodLog(item) {
  if (!item) return item;
  return {
    ...item,
    status: item.status || "eaten"
  };
}

export function evaluateSugarStatus(value, ranges) {
  if (!ranges || typeof value !== "number" || Number.isNaN(value)) {
    return "neutral";
  }
  const { redLow, greenMin, greenMax, redHigh } = ranges;
  const hasAny =
    redLow !== null || greenMin !== null || greenMax !== null || redHigh !== null;
  if (!hasAny) return "neutral";

  if (redLow !== null && value < redLow) return "red";
  if (redHigh !== null && value > redHigh) return "red";

  if (greenMin !== null && greenMax !== null) {
    return value >= greenMin && value <= greenMax ? "green" : "yellow";
  }
  if (greenMin !== null) {
    return value >= greenMin ? "green" : "yellow";
  }
  if (greenMax !== null) {
    return value <= greenMax ? "green" : "yellow";
  }
  return "neutral";
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      const tx = event.target.transaction;
      const oldVersion = event.oldVersion || 0;

      if (!db.objectStoreNames.contains("sugarLogs")) {
        const s = db.createObjectStore("sugarLogs", { keyPath: "id" });
        s.createIndex("dateKey", "dateKey", { unique: false });
      }
      if (!db.objectStoreNames.contains("foodLogs")) {
        const s = db.createObjectStore("foodLogs", { keyPath: "id" });
        s.createIndex("dateKey", "dateKey", { unique: false });
      }
      if (!db.objectStoreNames.contains("medicines")) {
        db.createObjectStore("medicines", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("medicineLogs")) {
        const s = db.createObjectStore("medicineLogs", { keyPath: "id" });
        s.createIndex("dateKey", "dateKey", { unique: false });
      }
      if (!db.objectStoreNames.contains("settings")) {
        db.createObjectStore("settings", { keyPath: "id" });
      }
      // v2 store for smart meal prompts & dynamic post-meal sugar checks
      if (!db.objectStoreNames.contains("mealPrompts")) {
        const s = db.createObjectStore("mealPrompts", { keyPath: "id" });
        s.createIndex("dateKey", "dateKey", { unique: false });
      }

      // Migrate v1 -> v2 settings in-place without losing any data
      if (oldVersion > 0 && oldVersion < 2 && tx) {
        const settingsStore = tx.objectStore("settings");
        const getReq = settingsStore.get("app");
        getReq.onsuccess = () => {
          if (getReq.result) {
            settingsStore.put(migrateSettings(getReq.result));
          }
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const result = fn(store);
    tx.oncomplete = () => {
      db.close();
      resolve(result?.result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function getAll(storeName) {
  const db = await openDb();
  try {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const rows = await reqToPromise(store.getAll());
    return storeName === "foodLogs" ? rows.map(normalizeFoodLog) : rows;
  } finally {
    db.close();
  }
}

export async function getByDate(storeName, dateKey) {
  const db = await openDb();
  try {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const idx = store.index("dateKey");
    const rows = await reqToPromise(idx.getAll(dateKey));
    return storeName === "foodLogs" ? rows.map(normalizeFoodLog) : rows;
  } finally {
    db.close();
  }
}

export async function putItem(storeName, item) {
  const res = await withStore(storeName, "readwrite", (store) => store.put(item));
  cloudHooks.onPut?.(storeName, item).catch((err) => console.warn("Cloud put sync failed:", err));
  return res;
}

export async function deleteItem(storeName, id) {
  const res = await withStore(storeName, "readwrite", (store) => store.delete(id));
  cloudHooks.onDelete?.(storeName, id).catch((err) => console.warn("Cloud delete sync failed:", err));
  return res;
}

export async function replaceStoreItems(storeName, items) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      store.clear();
      for (const item of items || []) {
        if (item && item.id) {
          store.put(storeName === "foodLogs" ? normalizeFoodLog(item) : item);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

let cloudHooks = {};

export function registerCloudHooks(hooks) {
  cloudHooks = hooks || {};
}

export async function getSettings() {
  const db = await openDb();
  try {
    const tx = db.transaction("settings", "readonly");
    const store = tx.objectStore("settings");
    const saved = await reqToPromise(store.get("app"));
    return migrateSettings(saved);
  } finally {
    db.close();
  }
}

export async function putLocalSettings(settings) {
  return withStore("settings", "readwrite", (store) => store.put(migrateSettings(settings)));
}

export async function saveSettings(settings) {
  const migrated = migrateSettings(settings);
  const res = await putLocalSettings(migrated);
  cloudHooks.onSaveSettings?.(migrated).catch((err) => console.warn("Cloud settings sync failed:", err));
  return res;
}

export async function exportAllData() {
  const [sugarLogs, foodLogs, medicines, medicineLogs, mealPrompts, settings] = await Promise.all([
    getAll("sugarLogs"),
    getAll("foodLogs"),
    getAll("medicines"),
    getAll("medicineLogs"),
    getAll("mealPrompts"),
    getSettings()
  ]);
  return {
    exportedAt: new Date().toISOString(),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    version: CURRENT_SCHEMA_VERSION,
    data: { sugarLogs, foodLogs, medicines, medicineLogs, mealPrompts, settings }
  };
}

export async function importAllData(payload) {
  const data = payload?.data || payload;
  if (!data || typeof data !== "object") {
    throw new Error("Invalid backup file.");
  }
  const stores = ["sugarLogs", "foodLogs", "medicines", "medicineLogs", "mealPrompts"];
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction([...stores, "settings"], "readwrite");
      for (const s of stores) {
        const os = tx.objectStore(s);
        os.clear();
        const items = Array.isArray(data[s]) ? data[s] : [];
        for (const item of items) {
          if (item && item.id) {
            os.put(s === "foodLogs" ? normalizeFoodLog(item) : item);
          }
        }
      }
      if (data.settings) {
        tx.objectStore("settings").put(migrateSettings(data.settings));
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function requestPersistentStorage() {
  try {
    if (typeof navigator !== "undefined" && navigator.storage && navigator.storage.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // ignore
  }
  return false;
}
