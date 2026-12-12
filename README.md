# Daily Sugar & Medicine Log (Offline PWA)

A simple, mobile-first Progressive Web App (PWA) designed for elderly diabetic patients and family caregivers.
- **100% local & offline**: Data is stored in IndexedDB (`elderly_diabetes_pwa_db`, schema v2) on the device. No login, no backend, no data sent to any server.
- **High contrast, large text & auto light/dark mode**: Minimum 20px text, large tap targets, calm teal accent, and `prefers-reduced-motion` support.
- **No hardcoded medical defaults**: Caregivers enter the exact sugar limits and medicines prescribed by the doctor.

> **Disclaimer:** This app only records information. Follow your doctor's instructions for all medicines and doses.

---

## Deploying & Updating on GitHub Pages

1. Push all files from `SugarLog/` to your GitHub repository (`main` branch).
2. Whenever you deploy a new version in the future, bump `CACHE_NAME` in `sw.js` (e.g. `sugar-log-pwa-v4`) so the browser detects a byte-changed `sw.js`.
3. On the patient's phone, the app checks for updates automatically when:
   - The app starts
   - The app returns to the foreground
   - The phone comes back online
   - Or when you tap **Settings → Check for updates**
4. When a new version is ready, tap the **"New update available – Tap to update"** banner. All IndexedDB readings, medicines, food logs, and settings stay intact.

---

## Troubleshooting: Installed PWA / Chrome Still Showing the Old UI

If a phone had the **old v1** `sw.js` installed (before `updateViaCache: "none"` and network-first HTML/JS were added), Chrome may still hold the old `sw.js` in its HTTP cache for up to 24 hours:

1. **Recommended (keeps all data)**:
   - Open `https://santhxsh2022.github.io/SugarLog/` in Chrome.
   - First, tap **Settings → One-Tap Backup** to save a JSON backup just in case.
   - Close all open tabs/windows of the SugarLog PWA (swipe it away from recent apps on Android).
   - Re-open the app once while online, or in Chrome tap **⋮ → Reload** (or **Site settings → Clear & reset** ONLY if you have already saved a JSON backup, then restore the backup).
   - Once the new `sw.js` (`sugar-log-pwa-v3`) is active, **all future GitHub Pages deployments** will automatically show **"New update available – Tap to update"** without needing any manual cache clearing.

---

## Install on the Phone Home Screen
- **Android (Chrome)**: Open `https://santhxsh2022.github.io/SugarLog/` → tap **⋮** → **Install app**.
- **iPhone / iPad (Safari)**: Open the URL in **Safari** → tap **Share** → **Add to Home Screen** → **Add**.

## Running Tests Locally
```bash
node --test SugarLog/tests/run-tests.mjs
```
