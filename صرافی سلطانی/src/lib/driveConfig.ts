/**
 * تنظیمات Google Drive برای برنامه.
 *
 * Client ID (نوع Desktop app) مخفی نیست. دو راه برای تعیینش وجود دارد:
 * ۱) داخل برنامه: Settings → بکاپ → Google Drive → فیلد «شناسهٔ کلاینت» (ذخیره روی همین کامپیوتر).
 * ۲) در کد: مقدار GOOGLE_CLIENT_ID پایین فایل (برای نسخه‌ای که از قبل آماده است).
 * کلید مخفی (Client secret) هرگز در برنامه یا مخزن نیست؛ برنامه با PKCE بدون آن کار می‌کند.
 * راهنمای ساخت: deploy/drive/SETUP-GOOGLE.md
 */
export const GOOGLE_CLIENT_ID = "";

/** نام پوشه‌ای که بکاپ‌ها داخل Drive مشتری در آن ذخیره می‌شوند. */
export const DRIVE_FOLDER_NAME = "Sarafi-Backups";

const CLIENT_ID_KEY = "sarafi.drive.clientId.v1";
const CLIENT_ID_RE = /^[0-9A-Za-z-]+\.apps\.googleusercontent\.com$/;

/** شناسهٔ معتبر Google (پایان‌یافته به apps.googleusercontent.com) یا null. */
export function validateClientId(value: string): string | null {
  const v = value.trim();
  return CLIENT_ID_RE.test(v) && v.length <= 200 ? v : null;
}

/** شناسهٔ ذخیره‌شده در همین کامپیوتر، وگرنه مقدار ثابت در کد. */
export function getGoogleClientId(): string {
  try {
    const saved = localStorage.getItem(CLIENT_ID_KEY);
    if (saved && validateClientId(saved)) return validateClientId(saved)!;
  } catch {
    /* بدون localStorage همان مقدار کد استفاده می‌شود */
  }
  return validateClientId(GOOGLE_CLIENT_ID) ?? "";
}

/** ذخیرهٔ Client ID وارد شده در برنامه. مقدار نامعتبر رد می‌شود. */
export function saveGoogleClientId(value: string): { ok: boolean; message: string } {
  const v = validateClientId(value);
  if (!v) return { ok: false, message: "شناسهٔ کلاینت باید به «.apps.googleusercontent.com» ختم شود." };
  localStorage.setItem(CLIENT_ID_KEY, v);
  return { ok: true, message: "شناسهٔ کلاینت ذخیره شد." };
}

export function clearGoogleClientId(): void {
  try { localStorage.removeItem(CLIENT_ID_KEY); } catch { /* noop */ }
}

export function isDriveConfigured(): boolean {
  return getGoogleClientId().length > 0;
}

/* ---------- وضعیت حساب و اتصال (فقط اطلاعات نمایشی؛ هیچ توکنی اینجا نیست) ---------- */

const ACCOUNT_KEY = "sarafi.drive.account.v1";
const NEEDS_RECONNECT_KEY = "sarafi.drive.needsReconnect.v1";

export function getSavedDriveAccount(): { email: string; name: string } | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveDriveAccount(account: { email: string; name: string } | null): void {
  try {
    if (account) localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch { /* noop */ }
}

export function getNeedsReconnect(): boolean {
  try { return localStorage.getItem(NEEDS_RECONNECT_KEY) === "1"; } catch { return false; }
}

export function setNeedsReconnect(value: boolean): void {
  try {
    if (value) localStorage.setItem(NEEDS_RECONNECT_KEY, "1");
    else localStorage.removeItem(NEEDS_RECONNECT_KEY);
  } catch { /* noop */ }
}
