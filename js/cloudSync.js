/**
 * Cloud sync layer using Firebase Auth (one shared family login)
 * and Cloud Firestore with offline persistence.
 *
 * All data lives under: families/{uid}/{collection}/{docId}
 */
import { FIREBASE_CONFIG } from "./firebaseConfig.js";

const FIREBASE_CDN_BASE = "https://www.gstatic.com/firebasejs/11.4.0";
const SYNCED_STORES = ["sugarLogs", "foodLogs", "medicines", "medicineLogs", "mealPrompts"];
const LOCAL_DEVICE_PREFS_KEY = "sugarlog_device_prefs";

let fb = null; // { app, auth, db, fns }
let currentUser = null;
let unsubscribers = [];
let syncCallbacks = null;
let applyingRemote = false;

export function getDevicePrefs() {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(LOCAL_DEVICE_PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveDevicePrefs(prefs) {
  try {
    if (typeof localStorage === "undefined") return;
    const prev = getDevicePrefs();
    localStorage.setItem(LOCAL_DEVICE_PREFS_KEY, JSON.stringify({ ...prev, ...prefs }));
  } catch {
    // ignore
  }
}

export function extractSharedSettings(settings) {
  const { alarmSound, language, caregiverMode, ...shared } = settings || {};
  return {
    ...shared,
    id: "app"
  };
}

export function mergeWithDevicePrefs(sharedSettings) {
  const prefs = getDevicePrefs();
  return {
    ...sharedSettings,
    ...(typeof prefs.alarmSound === "boolean" ? { alarmSound: prefs.alarmSound } : {}),
    ...(prefs.language ? { language: prefs.language } : {})
  };
}

async function ensureFirebase() {
  if (fb) return fb;
  const [appMod, authMod, fsMod] = await Promise.all([
    import(`${FIREBASE_CDN_BASE}/firebase-app.js`),
    import(`${FIREBASE_CDN_BASE}/firebase-auth.js`),
    import(`${FIREBASE_CDN_BASE}/firebase-firestore.js`)
  ]);

  const app = appMod.getApps().length
    ? appMod.getApp()
    : appMod.initializeApp(FIREBASE_CONFIG);

  const auth = authMod.getAuth(app);
  let db;
  try {
    db = fsMod.initializeFirestore(app, {
      localCache: fsMod.persistentLocalCache({
        tabManager: fsMod.persistentMultipleTabManager()
      })
    });
  } catch {
    db = fsMod.getFirestore(app);
  }

  fb = {
    app,
    auth,
    db,
    fns: {
      ...authMod,
      ...fsMod
    }
  };
  return fb;
}

function stopListeners() {
  for (const unsub of unsubscribers) {
    try {
      unsub();
    } catch {
      // ignore
    }
  }
  unsubscribers = [];
}

function startListeners(uid) {
  stopListeners();
  if (!fb || !uid || !syncCallbacks) return;
  const { db, fns } = fb;

  for (const storeName of SYNCED_STORES) {
    const colRef = fns.collection(db, "families", uid, storeName);
    const unsub = fns.onSnapshot(
      colRef,
      async (snapshot) => {
        const items = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          if (data && data.id) items.push(data);
        });
        applyingRemote = true;
        try {
          await syncCallbacks.replaceStoreItems(storeName, items);
        } finally {
          applyingRemote = false;
        }
        syncCallbacks.onRemoteUpdate?.(storeName);
      },
      (err) => {
        console.warn(`Firestore listener error (${storeName}):`, err);
      }
    );
    unsubscribers.push(unsub);
  }

  const settingsRef = fns.doc(db, "families", uid, "settings", "app");
  const unsubSettings = fns.onSnapshot(
    settingsRef,
    async (docSnap) => {
      if (!docSnap.exists()) return;
      const remoteSettings = mergeWithDevicePrefs(docSnap.data());
      applyingRemote = true;
      try {
        await syncCallbacks.putLocalSettings(remoteSettings);
      } finally {
        applyingRemote = false;
      }
      syncCallbacks.onRemoteUpdate?.("settings");
    },
    (err) => {
      console.warn("Firestore listener error (settings):", err);
    }
  );
  unsubscribers.push(unsubSettings);
}

export async function initCloudSync(callbacks, onAuthChanged) {
  syncCallbacks = callbacks;
  const { auth, fns } = await ensureFirebase();
  return fns.onAuthStateChanged(auth, (user) => {
    currentUser = user || null;
    if (currentUser) {
      startListeners(currentUser.uid);
    } else {
      stopListeners();
    }
    onAuthChanged?.(currentUser);
  });
}

export function getCloudUser() {
  return currentUser;
}

export async function signInFamily(email, password) {
  const { auth, fns } = await ensureFirebase();
  const cred = await fns.signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function signOutFamily() {
  stopListeners();
  const { auth, fns } = await ensureFirebase();
  await fns.signOut(auth);
  currentUser = null;
}

export async function pushItemToCloud(storeName, item) {
  if (applyingRemote || !currentUser || !fb) return;
  if (!SYNCED_STORES.includes(storeName) || !item?.id) return;
  const { db, fns } = fb;
  const ref = fns.doc(db, "families", currentUser.uid, storeName, String(item.id));
  await fns.setDoc(ref, item, { merge: true });
}

export async function deleteItemFromCloud(storeName, id) {
  if (applyingRemote || !currentUser || !fb) return;
  if (!SYNCED_STORES.includes(storeName) || !id) return;
  const { db, fns } = fb;
  const ref = fns.doc(db, "families", currentUser.uid, storeName, String(id));
  await fns.deleteDoc(ref);
}

export async function pushSettingsToCloud(settings) {
  if (!settings) return;
  // Save device-local preferences regardless of cloud auth
  saveDevicePrefs({
    alarmSound: Boolean(settings.alarmSound),
    language: settings.language || "en"
  });
  if (applyingRemote || !currentUser || !fb) return;
  const { db, fns } = fb;
  const ref = fns.doc(db, "families", currentUser.uid, "settings", "app");
  await fns.setDoc(ref, extractSharedSettings(settings), { merge: true });
}

export async function uploadLocalDataToCloud(allData) {
  if (!currentUser || !fb) {
    throw new Error("Please sign in to Family Sync first.");
  }
  const { db, fns } = fb;
  const uid = currentUser.uid;
  const ops = [];

  for (const storeName of SYNCED_STORES) {
    const items = Array.isArray(allData?.[storeName]) ? allData[storeName] : [];
    for (const item of items) {
      if (item && item.id) {
        ops.push({
          ref: fns.doc(db, "families", uid, storeName, String(item.id)),
          data: item
        });
      }
    }
  }
  if (allData?.settings) {
    ops.push({
      ref: fns.doc(db, "families", uid, "settings", "app"),
      data: extractSharedSettings(allData.settings)
    });
  }

  // Commit in chunks of 400 (Firestore batch limit is 500)
  for (let i = 0; i < ops.length; i += 400) {
    const batch = fns.writeBatch(db);
    for (const op of ops.slice(i, i + 400)) {
      batch.set(op.ref, op.data, { merge: true });
    }
    await batch.commit();
  }

  return ops.length;
}
