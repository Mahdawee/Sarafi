/**
 * بازیابی یک‌کلیکی بکاپ رمزشده (فقط نسخهٔ نصبی دسکتاپ).
 *
 * ترتیب امن کار — هر مرحله فقط وقتی اجرا می‌شود که مرحلهٔ قبلی موفق بوده باشد:
 *   ۱) دانلود از Drive (اگر لازم باشد) و رمزگشایی کامل در حافظه.
 *      رمز اشتباه یا فایل ناقص همین‌جا خطا می‌دهد و هیچ داده‌ای تغییر نمی‌کند.
 *   ۲) بکاپ امنیتی از داده‌های فعلی (با همین رمز). اگر این مرحله شکست بخورد، بازیابی متوقف می‌شود.
 *   ۳) وارد کردن SQL در یک تراکنش. اگر وسط کار خطا رخ دهد، همه‌چیز برمی‌گردد.
 *   ۴) تنظیم‌های پس‌ازورود مثل import تنظیمات موجود (کاربر مدیر، شمارش ردیف‌ها).
 */
import { importSqlFile, type ImportResult } from "../db/sql-import";
import { scalar, setMeta } from "../db/database";
import { ensureDefaultAdmin } from "../db/auth";
import { BACKUP_MIN_PASSPHRASE } from "./backupCrypto";
import {
  getFullBackupConfig,
  isFullBackupSupported,
  isFullBackupRunning,
  runFullBackup,
  decryptBackupToFile,
  downloadDriveBackupToLocal,
  restoreTempPath,
  setFullRestoreActive,
} from "./fullBackup";

export type RestoreSource =
  | { kind: "local"; path: string; label: string }
  | { kind: "drive"; fileId: string; name: string };

export type RestoreMode = "merge" | "replace";

/** کلمهٔ تأیید برای «جایگزینی کامل». */
export const RESTORE_CONFIRM_WORD = "بازیابی";

export interface RestoreRequest {
  source: RestoreSource;
  passphrase: string;
  mode: RestoreMode;
  confirmText: string;
}

export interface RestoreProgress {
  /** ۱ بررسی، ۲ بکاپ امنیتی، ۳ وارد کردن، ۴ پایان */
  step: 1 | 2 | 3 | 4;
  message: string;
  percent: number;
}

export interface RestoreOutcome {
  rows: number;
  sourceRows: number;
  errors: string[];
  counts: Record<string, number>;
  safetyPath: string;
}

/** بررسی ورودی‌ها پیش از هر کاری؛ اگر مشکلی باشد متن فارسی برمی‌گرداند. */
export function validateRestoreRequest(req: RestoreRequest, folder: string): string | null {
  if (!isFullBackupSupported()) return "بازیابی یک‌کلیکی فقط در نسخهٔ نصبی دسکتاپ در دسترس است.";
  if (!folder) return "ابتدا پوشهٔ بکاپ را انتخاب کنید؛ بکاپ امنیتی قبل از بازیابی به همان پوشه می‌رود.";
  if (req.source.kind === "local" && !req.source.path) return "فایل بکاپ را انتخاب کنید.";
  if (req.source.kind === "drive" && !req.source.fileId) return "نسخهٔ Drive را انتخاب کنید.";
  if (req.passphrase.length < BACKUP_MIN_PASSPHRASE) {
    return `رمز بکاپ باید حداقل ${BACKUP_MIN_PASSPHRASE} نویسه باشد.`;
  }
  if (req.mode === "replace" && req.confirmText.trim() !== RESTORE_CONFIRM_WORD) {
    return `برای جایگزینی کامل، کلمهٔ «${RESTORE_CONFIRM_WORD}» را دقیقاً تایپ کنید.`;
  }
  return null;
}

const COUNT_TABLES = [
  "customers", "currencies", "journal", "statement", "transactions",
  "sent_hawala", "recieved_hawala", "exchange", "cheques", "expenses",
];

async function countRows(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of COUNT_TABLES) {
    try { out[t] = Number((await scalar<number>(`SELECT COUNT(*) FROM "${t}"`)) ?? 0); } catch { out[t] = 0; }
  }
  return out;
}

async function removeQuietly(path: string): Promise<void> {
  try {
    const { remove, exists } = await import("@tauri-apps/plugin-fs");
    if (await exists(path)) await remove(path);
  } catch { /* فایل موقت؛ خطای حذف بازیابی را خراب نمی‌کند */ }
}

/**
 * لغو تا قبل از ورود داده‌ها ممکن است: در آن مرحله هیچ داده‌ای تغییر نکرده است.
 * از لحظهٔ ورود (مرحلهٔ ۳) لغو پذیرفته نمی‌شود تا پایگاه‌داده نیمه‌کاره نماند.
 */
export async function runOneClickRestore(
  req: RestoreRequest,
  onProgress: (p: RestoreProgress) => void,
  signal?: AbortSignal,
): Promise<RestoreOutcome> {
  const cfg = getFullBackupConfig();
  const problem = validateRestoreRequest(req, cfg.folder);
  if (problem) throw new Error(problem);
  if (isFullBackupRunning()) throw new Error("یک بکاپ دیگر در حال اجراست. کمی صبر کنید.");

  const tmp = req.source.kind === "drive" ? restoreTempPath() : null;
  if (req.source.kind === "drive" && !tmp) throw new Error("پوشهٔ بکاپ مشخص نیست.");
  setFullRestoreActive(true);
  try {
    // ۱) دانلود (در صورت نیاز) و رمزگشایی در حافظه
    let backupPath: string;
    if (req.source.kind === "drive") {
      onProgress({ step: 1, message: "دانلود نسخه از Google Drive…", percent: 4 });
      backupPath = tmp as string;
      await downloadDriveBackupToLocal(req.source.fileId, backupPath, signal);
      signal?.throwIfAborted();
    } else {
      backupPath = req.source.path;
    }
    onProgress({ step: 1, message: "بررسی رمز و کامل بودن فایل…", percent: 12 });
    const { file } = await decryptBackupToFile(backupPath, req.passphrase);

    // ۲) بکاپ امنیتی از وضعیت فعلی (اگر شکست بخورد، هیچ‌چیز تغییر نمی‌کند)
    onProgress({ step: 2, message: "ساخت بکاپ امنیتی از داده‌های فعلی…", percent: 20 });
    const safety = await runFullBackup(req.passphrase, (message, p) =>
      onProgress({ step: 2, message, percent: 20 + Math.round(p * 0.2) }),
      signal,
    );
    // اگر کاربر در حین بکاپ امنیتی لغو کرده باشد، پیش از ورود داده‌ها متوقف می‌شویم.
    signal?.throwIfAborted();

    // ۳) وارد کردن در یک تراکنش
    onProgress({ step: 3, message: "وارد کردن داده‌ها…", percent: 42 });
    const res: ImportResult = await importSqlFile(file, {
      replace: req.mode === "replace",
      onProgress: (p) => onProgress({ step: 3, message: p.message, percent: 42 + Math.round(p.percent * 0.5) }),
    });

    // ۴) تنظیم‌های پس‌ازورود (همان کاری که وارد کردن دستی در تنظیمات انجام می‌دهد)
    onProgress({ step: 4, message: "بررسی نهایی…", percent: 96 });
    await setMeta("demo_seeded", "0");
    await setMeta("blank_start", "1");
    await ensureDefaultAdmin();
    const counts = await countRows();
    const errors = [...res.errors];
    if (!counts.customers) errors.push("هیچ مشتری‌ای وارد نشد — ساختار فایل با برنامه سازگار نبود.");
    if (res.sourceRows && res.rows < res.sourceRows) {
      errors.push(`از ${res.sourceRows} ردیف داخل فایل، ${res.rows} ردیف وارد شد.`);
    }
    onProgress({ step: 4, message: "بازیابی تمام شد", percent: 100 });
    return {
      rows: res.rows,
      sourceRows: res.sourceRows ?? 0,
      errors,
      counts,
      safetyPath: safety.path,
    };
  } finally {
    setFullRestoreActive(false);
    if (tmp) await removeQuietly(tmp);
  }
}
