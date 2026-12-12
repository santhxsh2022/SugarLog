/**
 * Service Worker Update Controller.
 * Detects updates on startup, foreground return, online return, and manual check.
 * Never touches IndexedDB or localStorage.
 */

export function createSwUpdateController({
  serviceWorker = typeof navigator !== "undefined" ? navigator.serviceWorker : null,
  doc = typeof document !== "undefined" ? document : null,
  win = typeof window !== "undefined" ? window : null,
  isOnline = () => (typeof navigator !== "undefined" ? navigator.onLine : true),
  onUpdateReady = () => {},
  onReload = () => {
    if (typeof window !== "undefined" && window.location) {
      window.location.reload();
    }
  },
  onNotifAction = () => {}
} = {}) {
  let registration = null;
  let waitingWorker = null;
  let reloading = false;
  let listenersAttached = false;

  function notifyWaiting(worker) {
    if (!worker) return;
    waitingWorker = worker;
    onUpdateReady(worker);
  }

  function watchInstalling(worker) {
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && serviceWorker?.controller) {
        notifyWaiting(worker);
      }
    });
  }

  function attachRegistration(reg) {
    registration = reg;
    if (!reg) return;

    if (reg.waiting) {
      notifyWaiting(reg.waiting);
    }
    if (reg.installing) {
      watchInstalling(reg.installing);
    }
    reg.addEventListener("updatefound", () => {
      watchInstalling(reg.installing);
    });
  }

  function attachGlobalListeners() {
    if (listenersAttached) return;
    listenersAttached = true;

    if (serviceWorker) {
      serviceWorker.addEventListener("controllerchange", () => {
        if (reloading) return;
        reloading = true;
        onReload();
      });

      serviceWorker.addEventListener("message", (event) => {
        if (event.data && event.data.type === "NOTIF_ACTION") {
          onNotifAction(event.data);
        }
      });
    }

    if (doc) {
      doc.addEventListener("visibilitychange", () => {
        if (doc.visibilityState === "visible") {
          checkForUpdates();
        }
      });
    }

    if (win) {
      win.addEventListener("online", () => {
        checkForUpdates();
      });
    }
  }

  async function init(swUrl = "./sw.js") {
    if (!serviceWorker || typeof serviceWorker.register !== "function") {
      return { supported: false };
    }
    attachGlobalListeners();
    try {
      const reg = await serviceWorker.register(swUrl, { updateViaCache: "none" });
      attachRegistration(reg);
      // Proactively check on startup
      if (isOnline() && typeof reg.update === "function") {
        reg.update().catch(() => {});
      }
      return { supported: true, registration: reg };
    } catch (err) {
      return { supported: true, error: err };
    }
  }

  async function checkForUpdates() {
    if (!serviceWorker) {
      return { status: "unsupported", message: "Service Worker is not supported on this browser." };
    }
    if (!isOnline()) {
      return { status: "offline", message: "Offline: connect to the internet to check for updates." };
    }
    try {
      if (!registration && typeof serviceWorker.getRegistration === "function") {
        const existing = await serviceWorker.getRegistration();
        if (existing) attachRegistration(existing);
      }
      if (!registration || typeof registration.update !== "function") {
        return { status: "no-registration", message: "App is not registered for offline updates yet." };
      }

      await registration.update();

      if (registration.waiting) {
        notifyWaiting(registration.waiting);
        return { status: "update-available", message: "New update available – Tap to update." };
      }
      if (registration.installing) {
        watchInstalling(registration.installing);
        return { status: "installing", message: "Downloading update..." };
      }
      return { status: "up-to-date", message: "You are using the latest version." };
    } catch (err) {
      return {
        status: "error",
        message: `Could not check for updates: ${err?.message || "Unknown error"}`
      };
    }
  }

  function applyUpdate() {
    const target = waitingWorker || registration?.waiting;
    if (target && typeof target.postMessage === "function") {
      target.postMessage({ type: "SKIP_WAITING" });
      return true;
    }
    return false;
  }

  return {
    init,
    attachRegistration,
    checkForUpdates,
    applyUpdate,
    getWaitingWorker: () => waitingWorker || registration?.waiting || null
  };
}
