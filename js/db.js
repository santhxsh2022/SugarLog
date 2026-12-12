/**
 * Local-only IndexedDB storage layer.
 * No backend, no login. All data stays on the user's device.
 */

const DB_NAME = "elderly_diabetes_pwa_db";
const DB_VERSION = 1;

export const DEFAULT_SETTINGS = {
  id: "app",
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
  }
};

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
    return await reqToPromise(store.getAll());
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
    return await reqToPromise(idx.getAll(dateKey));
  } finally {
    db.close();
  }
}

export async function putItem(storeName, item) {
  return withStore(storeName, "readwrite", (store) => store.put(item));
}

export async function deleteItem(storeName, id) {
  return withStore(storeName, "readwrite", (store) => store.delete(id));
}

export async function getSettings() {
  const db = await openDb();
  try {
    const tx = db.transaction("settings", "readonly");
    const store = tx.objectStore("settings");
    const saved = await reqToPromise(store.get("app"));
    if (!saved) {
      return structuredClone(DEFAULT_SETTINGS);
    }
    return {
      ...structuredClone(DEFAULT_SETTINGS),
      ...saved,
      ranges: {
        ...DEFAULT_SETTINGS.ranges,
        ...(saved.ranges || {})
      },
      sugarReminderTimes: {
        ...DEFAULT_SETTINGS.sugarReminderTimes,
        ...(saved.sugarReminderTimes || {})
      }
    };
  } finally {
    db.close();
  }
}

export async function saveSettings(settings) {
  return putItem("settings", { ...settings, id: "app" });
}

export async function exportAllData() {
  const [sugarLogs, foodLogs, medicines, medicineLogs, settings] = await Promise.all([
    getAll("sugarLogs"),
    getAll("foodLogs"),
    getAll("medicines"),
    getAll("medicineLogs"),
    getSettings()
  ]);
  return {
    exportedAt: new Date().toISOString(),
    version: 1,
    data: { sugarLogs, foodLogs, medicines, medicineLogs, settings }
  };
}

export async function importAllData(payload) {
  const data = payload?.data || payload;
  if (!data || typeof data !== "object") {
    throw new Error("Invalid backup file.");
  }
  const stores = ["sugarLogs", "foodLogs", "medicines", "medicineLogs"];
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction([...stores, "settings"], "readwrite");
      for (const s of stores) {
        const os = tx.objectStore(s);
        os.clear();
        const items = Array.isArray(data[s]) ? data[s] : [];
        for (const item of items) {
          if (item && item.id) os.put(item);
        }
      }
      if (data.settings) {
        tx.objectStore("settings").put({ ...data.settings, id: "app" });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
