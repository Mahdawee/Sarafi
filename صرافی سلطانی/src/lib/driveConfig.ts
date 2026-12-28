/**
 * تنظیمات Google Drive برای برنامه.
 *
 * GOOGLE_CLIENT_ID: شناسهٔ کلاینت نوع «Desktop app» از Google Cloud (مخفی نیست و در برنامه قرار می‌گیرد).
 * کلید مخفی (Client secret) هرگز در برنامه یا مخزن نگذارید؛ این برنامه با PKCE بدون آن کار می‌کند.
 * راهنمای ساخت: deploy/drive/SETUP-GOOGLE.md
 */
export const GOOGLE_CLIENT_ID = "";

/** نام پوشه‌ای که بکاپ‌ها داخل Drive مشتری در آن ذخیره می‌شوند. */
export const DRIVE_FOLDER_NAME = "Sarafi-Backups";

export function isDriveConfigured(): boolean {
  return GOOGLE_CLIENT_ID.length > 0;
}
