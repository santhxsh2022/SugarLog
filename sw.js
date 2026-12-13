const CACHE_PREFIX = "sugar-log-pwa-";
const CACHE_NAME = "sugar-log-pwa-v9";

const ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/styles.css",
  "./fonts/San-Francisco-Pro-Fonts-master/San-Francisco-Pro-Fonts-master/SF-Pro-Text-Regular.otf",
  "./fonts/San-Francisco-Pro-Fonts-master/San-Francisco-Pro-Fonts-master/SF-Pro-Text-Semibold.otf",
  "./fonts/San-Francisco-Pro-Fonts-master/San-Francisco-Pro-Fonts-master/SF-Pro-Display-Semibold.otf",
  "./fonts/San-Francisco-Pro-Fonts-master/San-Francisco-Pro-Fonts-master/SF-Pro-Display-Bold.otf",
  "./js/app.js",
  "./js/db.js",
  "./js/medicines.js",
  "./js/firebaseConfig.js",
  "./js/cloudSync.js",
  "./js/adminLock.js",
  "./js/i18n.js",
  "./js/reportTemplate.js",
  "./js/pdf.js",
  "./js/chart.js",
  "./js/reminders.js",
  "./js/swUpdate.js",
  "./icons/favicon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png"
];

function isAppShellCodeRequest(request, url) {
  const dest = request.destination;
  if (dest === "document" || dest === "script" || dest === "style" || dest === "manifest") {
    return true;
  }
  return /\.(html|js|css|json)$/i.test(url.pathname) || url.pathname.endsWith("/");
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        ASSETS.map(async (asset) => {
          // Bypass HTTP cache so newly deployed GitHub Pages files are fetched fresh
          const req = new Request(asset, { cache: "no-cache" });
          const res = await fetch(req);
          if (res && res.ok) {
            await cache.put(asset, res);
          }
        })
      );
    })
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Never serve sw.js from Cache Storage
  if (url.pathname.endsWith("/sw.js") || url.pathname === "/sw.js") return;

  // Network-first for page navigations with safe offline fallback
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request, { cache: "no-cache" })
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put("./index.html", copy));
          }
          return response;
        })
        .catch(async () => {
          return (await caches.match(event.request)) || (await caches.match("./index.html"));
        })
    );
    return;
  }

  // Network-first for HTML, JS, CSS, JSON so updated code is never overridden by stale cache
  if (isAppShellCodeRequest(event.request, url)) {
    event.respondWith(
      fetch(event.request, { cache: "no-cache" })
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Cache-first for static icons/images
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      });
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  const action = event.action || "open";
  const data = event.notification.data || {};
  event.notification.close();

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      if (clients.length > 0) {
        clients[0].postMessage({ type: "NOTIF_ACTION", action, data });
        return clients[0].focus();
      }
      return self.clients.openWindow("./index.html");
    })
  );
});
