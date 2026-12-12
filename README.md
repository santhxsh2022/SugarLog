# Daily Sugar & Medicine Log (Offline PWA)

A simple, mobile-first Progressive Web App (PWA) designed for elderly diabetic patients and family caregivers.
- **100% local & offline**: Data is stored in IndexedDB (`elderly_diabetes_pwa_db`, schema v2) on the device. No login, no backend, no data sent to any server.
- **High contrast, large text & auto light/dark mode**: Minimum 20px text, large tap targets, calm teal accent, and `prefers-reduced-motion` support.
- **No hardcoded medical defaults**: Caregivers enter the exact sugar limits and medicines prescribed by the doctor.

> **Disclaimer:** This app only records information. Follow your doctor's instructions for all medicines and doses.

---

## Step 1: Deploy for Free

### Option A: Netlify Drop (Fastest)
1. Go to [https://app.netlify.com/drop](https://app.netlify.com/drop).
2. Drag and drop the `SugarLog` folder onto the page.
3. Netlify gives you a free `https://....netlify.app` link (sign in to keep it permanent).

### Option B: GitHub Pages
1. Upload the contents of `SugarLog` to a GitHub repository.
2. Open **Settings → Pages → Deploy from a branch (`main` / `/root`)**.
3. Your app is live at `https://<username>.github.io/<repo-name>/`.

---

## How to Redeploy to the Same URL (Without Losing Phone Data)

Because all patient data lives in IndexedDB on the phone (tied to the website URL), redeploying to the **same URL** keeps all existing readings, medicines, and settings intact:

1. **Netlify**:
   - Open your site in the Netlify dashboard → **Deploys** tab.
   - Drag and drop the updated `SugarLog` folder into the **Need to update your site?** box at the bottom.
2. **GitHub Pages**:
   - Push or upload the updated files to the same repository and `main` branch.
3. **On the Patient's Phone**:
   - Open the app once while online.
   - A banner **"Update available, tap to refresh"** will appear at the top — tap it to load the new version without losing any data.
   - *(Tip: Use **Settings → One-Tap Backup** before major updates just for extra peace of mind.)*

---

## Install on the Phone Home Screen
- **Android (Chrome)**: Open the URL → tap **⋮** → **Install app**.
- **iPhone / iPad (Safari)**: Open the URL → tap **Share** → **Add to Home Screen** → **Add**.

## Running Tests Locally
```bash
node --test SugarLog/tests/run-tests.mjs
```
