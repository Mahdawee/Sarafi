/**
 * بکاپ کامل رمزشده از داخل برنامه (فقط نسخهٔ نصبی دسکتاپ).
 *
 * - گرفتن بکاپ: دامپ SQL تکه‌تکه → رمزنگاری هر تکه (backupCrypto) → نوشتن در پوشهٔ انتخابی.
 *   نوشتن با همان دستورهای بومی backup_begin/chunk/finish انجام می‌شود (بدون تغییر Rust).
 * - نگهداری: فقط ۷ نسخهٔ آخر در پوشه می‌ماند. حذف قدیمی‌ترها بهترین تلاش است.
 * - خودکار: هر ۶۰ ثانیه بررسی می‌شود؛ اگر از آخرین بکاپ ۲۴ ساعت گذشته باشد، بکاپ جدید گرفته می‌شود.
 *   رمز فقط در حافظهٔ همین اجرای برنامه است؛ بعد از بستن برنامه باید دوباره وارد شود.
 * - بازیابی: فایل رمزشده به‌صورت جریانی خوانده و به یک فایل SQL ساده در مسیر انتخابی نوشته می‌شود.
 *   آن فایل SQL ساده داده‌های مشتری را دارد؛ بعد از بازیابی باید حذف شود.
 */
import { isTauri } from "../db/database";
import { isDriveConnected, ensureBackupFolder, uploadResumable, listDriveBackups, deleteDriveFile } from "./driveSync";
import { sqlDumpChunks } from "../db/export";
import {
  createBackupEncoder,
  decryptBackupStream,
  BACKUP_MIN_PASSPHRASE,
} from "./backupCrypto";

export const BACKUP_RETENTION = 7;
export const BACKUP_AUTO_INTERVAL_MS = 24 * 60 * 60 * 1000;
const CONFIG_KEY = "sarafi.fullbackup.config.v1";
const FILE_RE = /^sarafi-backup-\d{8}-\d{6}\.sbk$/;

export interface FullBackupConfig {
  folder: string;
  /** بعد از هر بکاپ محلی، یک نسخه در Google Drive مشتری هم ذخیره شود. */
  driveUpload: boolean;
  /** آخرین آپلود موفق به Drive و آخرین خطای Drive (برای نمایش وضعیت). */
  driveLastAt: string | null;
  driveLastError: string | null;
  autoEnabled: boolean;
  lastAt: string | null;
  lastOk: boolean | null;
  lastMessage: string;
}

export interface FullBackupResult {
  path: string;
  chunks: number;
  pruned: number;
  pruneError: string | null;
  driveFileId: string | null;
  driveError: string | null;
}

function defaultConfig(): FullBackupConfig {
  return {
    folder: "", driveUpload: false, driveLastAt: null, driveLastError: null,
    autoEnabled: false, lastAt: null, lastOk: null, lastMessage: "",
  };
}

export function getFullBackupConfig(): FullBackupConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    return raw ? { ...defaultConfig(), ...JSON.parse(raw) } : defaultConfig();
  } catch {
    return defaultConfig();
  }
}

export function saveFullBackupConfig(patch: Partial<FullBackupConfig>): FullBackupConfig {
  const next = { ...getFullBackupConfig(), ...patch };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
  return next;
}

export function isFullBackupSupported(): boolean {
  if (!isTauri()) return false;
  if (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent)) return false;
  return true;
}

/** نام فایل بکاپ بر اساس زمان محلی؛ به‌صورت رشتهٔ مرتب‌شدنی است. */
export function backupFileName(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `sarafi-backup-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.sbk`;
}

function joinFolder(folder: string, name: string): string {
  const sep = folder.includes("\\") ? "\\" : "/";
  return folder.endsWith(sep) ? folder + name : folder + sep + name;
}

/** فقط فایل‌های همین برنامه را به ترتیب زمان (جدید به قدیم) برمی‌گرداند. */
export async function listBackupFiles(folder: string): Promise<string[]> {
  const { readDir } = await import("@tauri-apps/plugin-fs");
  const entries = await readDir(folder);
  return entries
    .filter((e) => e.isFile && FILE_RE.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse();
}

/** حذف نسخه‌های قدیمی‌تر از BACKUP_RETENTION. خطاها برنمی‌گردد، فقط گزارش می‌شود. */
export async function pruneBackups(folder: string, keep = BACKUP_RETENTION): Promise<{ removed: number; error: string | null }> {
  try {
    const names = await listBackupFiles(folder);
    const old = names.slice(keep);
    if (!old.length) return { removed: 0, error: null };
    const { remove } = await import("@tauri-apps/plugin-fs");
    let removed = 0;
    for (const name of old) {
      await remove(joinFolder(folder, name));
      removed++;
    }
    return { removed, error: null };
  } catch (e: any) {
    return { removed: 0, error: String(e?.message ?? e) };
  }
}

let running = false;
export function isFullBackupRunning(): boolean {
  return running;
}

/** گرفتن بکاپ کامل رمزشده در پوشهٔ تنظیمات. */
export async function runFullBackup(
  passphrase: string,
  onProgress?: (message: string, percent: number) => void,
  signal?: AbortSignal
): Promise<FullBackupResult> {
  if (!isFullBackupSupported()) throw new Error("بکاپ کامل فقط در نسخهٔ نصبی دسکتاپ در دسترس است.");
  if (running) throw new Error("یک بکاپ دیگر در حال اجراست.");
  const cfg = getFullBackupConfig();
  if (!cfg.folder) throw new Error("ابتدا پوشهٔ بکاپ را انتخاب کنید.");
  if (passphrase.length < BACKUP_MIN_PASSPHRASE) {
    throw new Error(`رمز بکاپ باید حداقل ${BACKUP_MIN_PASSPHRASE} نویسه باشد.`);
  }

  running = true;
  const { invoke } = await import("@tauri-apps/api/core");
  const fileName = backupFileName();
  const path = joinFolder(cfg.folder, fileName);
  let id: string | null = null;
  try {
    onProgress?.("آماده‌سازی رمزنگاری…", 1);
    const enc = await createBackupEncoder(passphrase);
    id = await invoke<string>("backup_begin", { path });
    await invoke("backup_chunk", { id, text: enc.headerLine });

    let chunks = 0;
    for await (const sqlPart of sqlDumpChunks()) {
      // لغو کاربر: خطا به catch پایین می‌رسد و backup_abort فایل ناقص را پاک می‌کند.
      signal?.throwIfAborted();
      await invoke("backup_chunk", { id, text: await enc.encodeChunk(sqlPart) });
      chunks++;
      if (chunks % 50 === 0) onProgress?.(`رمزنگاری و نوشتن… ${chunks} تکه`, 50);
    }
    await invoke("backup_chunk", { id, text: await enc.finish() });
    const size = Number(await invoke<number>("backup_finish", { id }));
    id = null;

    // ۲) نسخهٔ Drive (اختیاری): خطای Drive بکاپ محلی را خراب نمی‌کند.
    let driveFileId: string | null = null;
    let driveError: string | null = null;
    let driveMsg = "";
    let driveStatusPatch: Partial<FullBackupConfig> = {};
    if (cfg.driveUpload && (await isDriveConnected())) {
      try {
        onProgress?.("آپلود به Google Drive…", 90);
        const folderId = await ensureBackupFolder();
        const { open } = await import("@tauri-apps/plugin-fs");
        const handle = await open(path, { read: true });
        try {
          // خواندن ترتیبی (بدون seek، چون مجوز seek در برنامه تعریف نشده است).
          let position = 0;
          driveFileId = await uploadResumable({
            // همان نام فایل محلی؛ اگر دوباره نام ساخته شود، ممکن است با نسخهٔ محلی فرق کند.
            name: fileName,
            size,
            folderId,
            readRange: async (start, length) => {
              signal?.throwIfAborted();
              if (start !== position) throw new Error("ترتیب خواندن فایل بکاپ درست نیست.");
              const buf = new Uint8Array(new ArrayBuffer(length));
              let got = 0;
              while (got < length) {
                const n = await handle.read(buf.subarray(got));
                if (n === null || n === 0) break;
                got += n;
              }
              if (got !== length) throw new Error("فایل بکاپ کوتاه‌تر از حجم ثبت‌شده است.");
              position += length;
              return buf;
            },
          });
          const remote = await listDriveBackups(folderId);
          const old = remote.slice(BACKUP_RETENTION);
          for (const f of old) await deleteDriveFile(f.id);
          driveMsg = ` — در Drive ذخیره شد${old.length ? `، ${old.length} نسخهٔ قدیمی حذف شد` : ""}`;
          driveStatusPatch = { driveLastAt: new Date().toISOString(), driveLastError: null };
        } finally {
          await handle.close().catch(() => undefined);
        }
      } catch (e: any) {
        driveError = String(e?.message ?? e);
        driveMsg = ` — آپلود به Drive ناموفق: ${driveError}`;
        driveStatusPatch = { driveLastError: driveError };
      }
    }

    onProgress?.("پاک‌سازی نسخه‌های قدیمی…", 98);
    const pruned = await pruneBackups(cfg.folder);
    const msg = `بکاپ رمزشده ذخیره شد (${chunks} تکه)${driveMsg}` +
      (pruned.error ? ` — پاک‌سازی نسخه‌های قدیمی انجام نشد: ${pruned.error}` : pruned.removed ? ` — ${pruned.removed} نسخهٔ قدیمی حذف شد` : "");
    saveFullBackupConfig({ lastAt: new Date().toISOString(), lastOk: true, lastMessage: msg, ...driveStatusPatch });
    onProgress?.("بکاپ کامل شد", 100);
    return { path, chunks, pruned: pruned.removed, pruneError: pruned.error, driveFileId, driveError };
  } catch (e: any) {
    if (id) {
      try { await invoke("backup_abort", { id }); } catch { /* noop */ }
    }
    const cancelled = signal?.aborted || e?.name === "AbortError";
    const msg = cancelled ? "بکاپ توسط کاربر لغو شد" : `بکاپ ناموفق: ${e?.message ?? e}`;
    saveFullBackupConfig({ lastAt: new Date().toISOString(), lastOk: false, lastMessage: msg });
    throw e;
  } finally {
    running = false;
  }
}

/** بازیابی: فایل رمزشده → فایل SQL ساده در مسیر خروجی (جریانی). */
export async function restoreFullBackupToSql(
  backupPath: string,
  passphrase: string,
  outSqlPath: string
): Promise<{ chunks: number }> {
  if (!isFullBackupSupported()) throw new Error("بازیابی بکاپ کامل فقط در نسخهٔ نصبی دسکتاپ در دسترس است.");
  const { open } = await import("@tauri-apps/plugin-fs");
  const { invoke } = await import("@tauri-apps/api/core");
  const handle = await open(backupPath, { read: true });
  async function* readBytes(): AsyncGenerator<Uint8Array> {
    const buf = new Uint8Array(new ArrayBuffer(1024 * 1024));
    try {
      while (true) {
        const n = await handle.read(buf);
        if (n === null || n === 0) break;
        yield buf.slice(0, n);
      }
    } finally {
      try { await handle.close(); } catch { /* بستن فایل خطای اصلی را پنهان نکند */ }
    }
  }
  const id = await invoke<string>("backup_begin", { path: outSqlPath });
  try {
    const res = await decryptBackupStream(readBytes(), passphrase, async (sql) => {
      await invoke("backup_chunk", { id, text: sql });
    });
    await invoke("backup_finish", { id });
    return res;
  } catch (e) {
    try { await invoke("backup_abort", { id }); } catch { /* noop */ }
    throw e;
  }
}

/* ---------- زمان‌بندی خودکار (فقط وقتی رمز در همین نشست ثبت شده) ---------- */

let sessionPassphrase: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

export function setFullBackupSessionPassphrase(pass: string): { ok: boolean; message: string } {
  if (pass.length < BACKUP_MIN_PASSPHRASE) {
    return { ok: false, message: `رمز بکاپ باید حداقل ${BACKUP_MIN_PASSPHRASE} نویسه باشد.` };
  }
  sessionPassphrase = pass;
  return { ok: true, message: "رمز برای این نشست ثبت شد." };
}

export function clearFullBackupSessionPassphrase(): void {
  sessionPassphrase = null;
}

export function getFullBackupSessionPassphrase(): string | null {
  return sessionPassphrase;
}

export function hasFullBackupSessionPassphrase(): boolean {
  return sessionPassphrase !== null;
}

/** آیا بکاپ خودکار الان سررسید است؟ (تابع خالص برای آزمون) */
export function isBackupDue(lastAt: string | null, now: number): boolean {
  if (!lastAt) return true;
  const t = Date.parse(lastAt);
  if (!Number.isFinite(t)) return true;
  return now - t >= BACKUP_AUTO_INTERVAL_MS;
}

let restoring = false;
/** وقتی بازیابی در جریان است، بکاپ خودکار شروع نمی‌شود. */
export function setFullRestoreActive(active: boolean): void {
  restoring = active;
}

async function tick(): Promise<void> {
  const cfg = getFullBackupConfig();
  if (!cfg.autoEnabled || !cfg.folder || !sessionPassphrase || running || restoring) return;
  if (!isBackupDue(cfg.lastAt, Date.now())) return;
  try {
    await runFullBackup(sessionPassphrase);
  } catch {
    // خطا در تنظیمات ثبت می‌شود. بعد از خطا تا ۲۴ ساعت دیگر خودکار تلاش نمی‌شود؛ دکمهٔ «بکاپ الان» همیشه فعال است.
  }
}

export function startFullAutoBackup(): void {
  if (timer || !isFullBackupSupported()) return;
  timer = setInterval(() => { void tick(); }, 60_000);
}

export function stopFullAutoBackup(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** نام موقت برای دانلود نسخهٔ Drive (رمزشده) داخل پوشهٔ بکاپ؛ در پایان حذف می‌شود. */
export function restoreTempPath(): string | null {
  const cfg = getFullBackupConfig();
  return cfg.folder ? joinFolder(cfg.folder, "sarafi-restore-download.sbk") : null;
}

/**
 * رمزگشایی جریانی بایت‌های یک بکاپ به یک File در حافظه.
 * SQL ساده هرگز روی دیسک نوشته نمی‌شود. اگر رمز اشتباه باشد یا فایل ناقص باشد، خطا می‌دهد
 * و هیچ داده‌ای تغییر نمی‌کند (چون هنوز چیزی وارد دیتابیس نشده است).
 */
export async function decryptBackupBytesToFile(
  source: AsyncIterable<Uint8Array>,
  passphrase: string
): Promise<{ file: File; chunks: number }> {
  const parts: string[] = [];
  const res = await decryptBackupStream(source, passphrase, (sql) => {
    parts.push(sql);
  });
  return { file: new File(parts, "sarafi-restore.sql", { type: "application/sql" }), chunks: res.chunks };
}

/** خواندن یک فایل .sbk محلی و تبدیل آن به File SQL در حافظه. */
export async function decryptBackupToFile(
  backupPath: string,
  passphrase: string
): Promise<{ file: File; chunks: number }> {
  if (!isFullBackupSupported()) throw new Error("بازیابی بکاپ کامل فقط در نسخهٔ نصبی دسکتاپ در دسترس است.");
  const { open } = await import("@tauri-apps/plugin-fs");
  const handle = await open(backupPath, { read: true });
  async function* readBytes(): AsyncGenerator<Uint8Array> {
    const buf = new Uint8Array(new ArrayBuffer(1024 * 1024));
    try {
      while (true) {
        const n = await handle.read(buf);
        if (n === null || n === 0) break;
        yield buf.slice(0, n);
      }
    } finally {
      try { await handle.close(); } catch { /* بستن فایل خطای اصلی را پنهان نکند */ }
    }
  }
  return decryptBackupBytesToFile(readBytes(), passphrase);
}

/** دانلود یک بکاپ از Drive به مسیر محلی (برای بازیابی). */
export async function downloadDriveBackupToLocal(fileId: string, localPath: string, signal?: AbortSignal): Promise<number> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { downloadDriveFile } = await import("./driveSync");
  const id = await invoke<string>("backup_begin", { path: localPath });
  try {
    const bytes = await downloadDriveFile(fileId, async (text) => {
      await invoke("backup_chunk", { id, text });
    }, signal);
    await invoke("backup_finish", { id });
    return bytes;
  } catch (e) {
    try { await invoke("backup_abort", { id }); } catch { /* noop */ }
    throw e;
  }
}
