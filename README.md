# Daily Sugar & Medicine Log (Offline PWA)

A simple, mobile-first Progressive Web App (PWA) designed for elderly diabetic patients and family caregivers.
- **100% local & offline**: Data is stored in IndexedDB on the device. No login, no backend.
- **High contrast & large text**: Minimum 20px text, large tap targets, and color-coded readings.
- **No hardcoded medical defaults**: Caregivers enter the exact sugar limits and medicines prescribed by the doctor.

> **Disclaimer:** This app only records information. Follow your doctor's instructions for all medicines and doses.

---

## Step 1: Deploy for Free (Required for Phone Installation & Offline PWA)

PWAs require HTTPS to install on a phone and run the Service Worker. Choose either free option below:

### Option A: Netlify Drop (Fastest — No Git Needed)
1. Go to [https://app.netlify.com/drop](https://app.netlify.com/drop) in your computer browser.
2. Drag and drop this entire project folder (`d:\Mine\dad's`) onto the page.
3. Netlify will immediately give you a free `https://....netlify.app` link.
4. (Optional) Sign up for a free Netlify account so the link stays permanent.

### Option B: GitHub Pages
1. Create a free repository on [https://github.com](https://github.com) and upload all files from this folder (`index.html`, `manifest.json`, `sw.js`, `css/`, `js/`, `icons/`).
2. In your GitHub repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, choose **Deploy from a branch**, select `main` and `/ (root)`, and click **Save**.
4. Wait ~1 minute; GitHub will show your live `https://<username>.github.io/<repo-name>/` URL.

---

## Step 2: Install on the Phone Home Screen

### On Android (Google Chrome)
1. Open the deployed `https://...` link in **Chrome**.
2. Tap the **⋮ (3 dots)** menu in the top-right corner.
3. Tap **Install app** (or **Add to Home screen**).
4. Confirm **Install**. The **Sugar Log** icon will appear on the home screen and open full-screen even without internet.

### On iPhone / iPad (Safari)
1. Open the deployed `https://...` link in **Safari** (must be Safari, not Chrome on iOS).
2. Tap the **Share** button (square with an upward arrow at the bottom).
3. Scroll down and tap **Add to Home Screen**.
4. Tap **Add**. The **Sugar Log** icon will appear on the home screen.

---

## Step 3: Caregiver First-Time Setup on the Phone
1. Open **Settings** (bottom-right tab).
2. Enter **Patient Name**, **Hospital WhatsApp Number** (with country code, e.g. `919876543210`), and **Hospital Email**.
3. Turn on **Caregiver Mode**.
4. Enter **Doctor's Sugar Ranges** (Too Low, In Range From/Up To, Too High).
5. Tap **Enable Browser Notifications** and **Save Settings**.
6. Go to **Today → Manage** (Medicines) to add prescribed tablets/insulin and reminder times.

---

## Customizing Language or Report Format
- **Add Hindi or another language**: Edit [js/i18n.js](./js/i18n.js) — copy the `en` object, translate the strings, and add the language to `AVAILABLE_LANGUAGES`.
- **Edit the Daily Report format**: Edit [js/reportTemplate.js](./js/reportTemplate.js).

## Running Tests Locally
```bash
node --test tests/run-tests.mjs
```
