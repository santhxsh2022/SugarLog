/**
 * Simple Internationalization (i18n) module.
 * To add Hindi (or any language):
 * 1. Copy the `en` object below into a new key (e.g., `hi`).
 * 2. Translate the values (keep `{placeholder}` tokens intact).
 * 3. Add the language code and label to `AVAILABLE_LANGUAGES`.
 */

export const AVAILABLE_LANGUAGES = [
  { code: "en", label: "English" }
  // Example to enable Hindi later:
  // { code: "hi", label: "हिन्दी (Hindi)" }
];

export const TRANSLATIONS = {
  en: {
    appTitle: "Sugar & Medicine Log",
    offlineBadge: "Offline",
    navToday: "Today",
    navFood: "Food",
    navHistory: "History",
    navReport: "Report",
    navSettings: "Settings",

    // Sugar slots
    slotFasting: "Fasting",
    slotAfterBreakfast: "After Breakfast",
    slotAfterLunchDinner: "After Lunch / Dinner",
    slotBedtime: "Bedtime",

    // Home
    todaySugarTitle: "Today's Sugar",
    addBtn: "Add",
    editBtn: "Edit",
    todayMedsTitle: "Today's Medicines",
    noMedsYet: "No medicines added yet. A caregiver can add them in Settings -> Caregiver Mode.",
    takenBtn: "Taken",
    takenAt: "Taken at {time}",
    dueNow: "Due now",
    missed: "Missed",
    upcoming: "Scheduled {time}",
    sendTodayReport: "Send Today's Report",
    rangesNotSetBanner: "Doctor's sugar ranges are not set yet. Ask a caregiver to enter them in Settings.",

    // Add Sugar
    addSugarTitle: "Add Sugar Reading",
    sugarValueLabel: "Sugar Reading (mg/dL)",
    sugarSlotLabel: "Time Slot",
    dateTimeLabel: "Date & Time",
    noteLabel: "Optional Note",
    notePlaceholder: "e.g., felt dizzy, ate late",
    saveReadingBtn: "Save Reading",
    cancelBtn: "Cancel",
    contactDoctorAlert: "Please contact your doctor.",
    statusGreen: "In range",
    statusYellow: "Slightly out of range",
    statusRed: "Too high or too low",
    statusNeutral: "Saved (ranges not set)",

    // Food
    foodTitle: "Food Log",
    mealTypeLabel: "Meal Type",
    mealBreakfast: "Breakfast",
    mealLunch: "Lunch",
    mealDinner: "Dinner",
    mealSnack: "Snack",
    mealTimeLabel: "Time",
    mealDescLabel: "What did you eat?",
    mealDescPlaceholder: "e.g., 2 rotis, dal, vegetables",
    mealPhotoLabel: "Photo (Optional)",
    takePhotoBtn: "Take / Choose Photo",
    saveFoodBtn: "Save Meal",
    todayMealsTitle: "Today's Meals",
    noMealsToday: "No meals logged today.",

    // Medicines
    medsTitle: "Medicines",
    caregiverLockedMsg: "Turn on Caregiver Mode in Settings to add or edit medicines.",
    openSettingsBtn: "Go to Settings",
    addMedTitle: "Add Prescribed Medicine",
    medNameLabel: "Medicine Name",
    medTypeLabel: "Type",
    medTypeTablet: "Tablet",
    medTypeInsulin: "Insulin",
    medDoseLabel: "Exact Prescribed Dose",
    medDosePlaceholder: "e.g., 1 tablet or 10 units",
    medTimesPerDayLabel: "Times Per Day",
    medTimeSlotLabel: "Dose {n} Time",
    saveMedBtn: "Save Medicine",
    deleteBtn: "Delete",

    // History
    historyTitle: "History",
    last7Days: "Last 7 Days",
    last30Days: "Last 30 Days",
    viewByDayTitle: "View Entries by Day",
    noHistoryData: "No readings in this period yet.",

    // Report
    reportTitle: "Daily Report",
    reportDateLabel: "Report Date",
    shareWhatsApp: "Share on WhatsApp",
    sendEmail: "Send by Email",
    copyText: "Copy Text",
    downloadPdf: "Download PDF",
    copiedToast: "Report copied!",

    // Settings
    settingsTitle: "Settings",
    patientNameLabel: "Patient Name",
    hospitalWhatsAppLabel: "Hospital WhatsApp Number (with country code)",
    hospitalEmailLabel: "Hospital Email",
    languageLabel: "Language",
    caregiverModeLabel: "Caregiver Mode (allow editing medicines & ranges)",
    sugarRangesTitle: "Doctor's Sugar Ranges (mg/dL)",
    sugarRangesHelp: "Enter the exact limits your doctor gave. Leave blank if not used. No medical defaults are pre-filled.",
    redLowLabel: "Too Low (Red) below",
    greenMinLabel: "In Range (Green) from",
    greenMaxLabel: "In Range (Green) up to",
    redHighLabel: "Too High (Red) above",
    remindersTitle: "Reminders & Alarm",
    enableNotifBtn: "Enable Browser Notifications",
    notifGranted: "Notifications are enabled.",
    notifDenied: "Notifications are blocked in your browser. To enable them, open your browser/phone site settings and allow Notifications. In-app reminders and alarm sound will still work while the app is open.",
    notifUnsupported: "Browser notifications are not supported on this device. In-app reminders will still work while the app is open.",
    alarmSoundLabel: "Play in-app alarm sound",
    testSoundBtn: "Test Alarm Sound",
    testReminderBtn: "Test Reminder Popup",
    sugarReminderTimesTitle: "Sugar Check Reminder Times",
    backupTitle: "Backup & Restore (JSON)",
    exportJsonBtn: "Export Backup (JSON)",
    importJsonLabel: "Import Backup (JSON)",
    saveSettingsBtn: "Save Settings",
    settingsSavedToast: "Settings saved!",
    disclaimerText: "This app only records information. Follow your doctor's instructions for all medicines and doses.",

    // Reminder Modal
    reminderTitle: "Reminder",
    snoozeBtn: "Snooze 10 min",
    dismissBtn: "OK / Done"
  }
};

let currentLang = "en";

export function setLanguage(langCode) {
  if (TRANSLATIONS[langCode]) {
    currentLang = langCode;
  } else {
    currentLang = "en";
  }
}

export function getLanguage() {
  return currentLang;
}

export function t(key, vars = {}) {
  const dict = TRANSLATIONS[currentLang] || TRANSLATIONS.en;
  let str = dict[key] ?? TRANSLATIONS.en[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}
