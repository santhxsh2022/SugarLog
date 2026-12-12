/**
 * Admin PIN lock for protecting Medicines & Settings edits.
 * Default PIN is 7516 (stored as SHA-256 hash when customized).
 */

export const DEFAULT_ADMIN_PIN = "7516";
const SESSION_KEY = "sugarlog_admin_unlocked";

let memoryUnlocked = false;

function getSessionStore() {
  try {
    if (typeof sessionStorage !== "undefined") return sessionStorage;
  } catch {
    // ignore
  }
  return null;
}

export async function hashPin(pin) {
  const normalized = String(pin || "").trim();
  if (typeof crypto !== "undefined" && crypto.subtle && typeof TextEncoder !== "undefined") {
    const bytes = new TextEncoder().encode(`sugarlog_pin_v1:${normalized}`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Deterministic fallback if WebCrypto is unavailable in a test environment
  let h = 2166136261;
  const s = `sugarlog_pin_v1:${normalized}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv_${(h >>> 0).toString(16)}`;
}

export async function verifyAdminPin(pin, storedHash) {
  const candidate = String(pin || "").trim();
  if (!candidate) return false;
  const candidateHash = await hashPin(candidate);
  const expectedHash = storedHash || (await hashPin(DEFAULT_ADMIN_PIN));
  return candidateHash === expectedHash;
}

export function isAdminUnlocked() {
  const ss = getSessionStore();
  if (ss) {
    return ss.getItem(SESSION_KEY) === "1";
  }
  return memoryUnlocked;
}

export function setAdminUnlocked(unlocked) {
  memoryUnlocked = Boolean(unlocked);
  const ss = getSessionStore();
  if (ss) {
    if (unlocked) {
      ss.setItem(SESSION_KEY, "1");
    } else {
      ss.removeItem(SESSION_KEY);
    }
  }
}
