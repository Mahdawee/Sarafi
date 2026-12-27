/**
 * زمان‌بند ارسال بیلانس برای سایت ناظران (فقط نسخهٔ دسکتاپ).
 *
 * - هر ۵ دقیقه یک بار، تا وقتی برنامه باز است و رمز ناظر در همین نشست وارد شده.
 * - رمز ناظر هرگز روی دیسک یا در تنظیمات ذخیره نمی‌شود؛ فقط در حافظهٔ همین اجرا است.
 * - مسیر پوشهٔ سایت و روشن/خاموش بودن در localStorage ذخیره می‌شود (محرمانه نیست).
 * - نوشتن فقط در data/balances.enc.js و data/balances.enc.json داخل پوشهٔ انتخابی انجام می‌شود.
 * - اجرای هم‌زمان ممنوع است؛ اگر دور قبلی هنوز تمام نشده، دور جدید رد می‌شود.
 * - آپلود به هاست بعد از این مرحله دستی است؛ برنامه به هیچ سرور بیرونی وصل نمی‌شود.
 */
import { isTauri } from "../db/database";
import {
  buildSupervisorSnapshot,
  encryptSnapshot,
  renderSiteFiles,
  MIN_PASSPHRASE_LENGTH,
} from "./supervisor";

export const PUBLISH_INTERVAL_MS = 5 * 60 * 1000;
const CONFIG_KEY = "sarafi.supervisor.config.v1";
const LAST_KEY = "sarafi.supervisor.last.v1";

export interface SupervisorConfig {
  folder: string;
  enabled: boolean;
}

export interface SupervisorLast {
  at: string;
  ok: boolean;
  message: string;
  customers?: number;
}

export interface SupervisorStatus {
  /** آیا زمان‌بند در همین اجرا فعال است */
  running: boolean;
  /** آیا رمز ناظر در همین نشست وارد شده */
  hasPassphrase: boolean;
  busy: boolean;
  next: string | null;
  last: SupervisorLast | null;
}

type Listener = (s: SupervisorStatus) => void;

let passphrase: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
let nextAt: number | null = null;
const listeners = new Set<Listener>();

export function isSupervisorSupported(): boolean {
  if (!isTauri()) return false;
  // اندروید از این قابلیت پشتیبانی نمی‌کند (نوشتن در پوشهٔ دلخواه روی گوشی لازم نیست).
  if (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent)) return false;
  return true;
}

export function getSupervisorConfig(): SupervisorConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return { folder: "", enabled: false };
    const v = JSON.parse(raw);
    return { folder: String(v.folder ?? ""), enabled: !!v.enabled };
  } catch {
    return { folder: "", enabled: false };
  }
}

export function saveSupervisorConfig(patch: Partial<SupervisorConfig>): SupervisorConfig {
  const next = { ...getSupervisorConfig(), ...patch };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
  emit();
  return next;
}

export function getSupervisorLast(): SupervisorLast | null {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    return raw ? (JSON.parse(raw) as SupervisorLast) : null;
  } catch {
    return null;
  }
}

function setLast(v: SupervisorLast) {
  localStorage.setItem(LAST_KEY, JSON.stringify(v));
}

export function getSupervisorStatus(): SupervisorStatus {
  return {
    running: timer !== null,
    hasPassphrase: passphrase !== null,
    busy,
    next: nextAt ? new Date(nextAt).toISOString() : null,
    last: getSupervisorLast(),
  };
}

export function subscribeSupervisor(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function emit() {
  const s = getSupervisorStatus();
  listeners.forEach((fn) => fn(s));
}

/** اتصال بخش‌های مسیر با جداکنندهٔ مناسب سیستم‌عامل (ویندوز: \\ ، بقیه: /). */
export function joinPath(folder: string, ...parts: string[]): string {
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return [folder.replace(/[\\/]+$/, ""), ...parts].join(sep);
}

/** مسیر فایل داخل پوشهٔ data سایت. */
export function siteFilePath(folder: string, name: string): string {
  return joinPath(folder, "data", name);
}

/** یک دور کامل: ساخت، رمزنگاری و نوشتن. خطا را برمی‌گرداند؛ هیچ‌گاه پرتاب نمی‌کند. */
export async function publishSupervisorOnce(): Promise<SupervisorLast> {
  if (!isSupervisorSupported()) {
    return { at: new Date().toISOString(), ok: false, message: "این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند." };
  }
  const cfg = getSupervisorConfig();
  if (!cfg.folder) {
    return { at: new Date().toISOString(), ok: false, message: "ابتدا پوشهٔ سایت را انتخاب کنید." };
  }
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return { at: new Date().toISOString(), ok: false, message: "رمز ناظر وارد نشده است." };
  }
  if (busy) {
    return { at: new Date().toISOString(), ok: false, message: "دور قبلی هنوز در حال اجراست." };
  }

  busy = true;
  emit();
  let result: SupervisorLast;
  try {
    const { writeFile, exists, mkdir } = await import("@tauri-apps/plugin-fs");
    const snapshot = await buildSupervisorSnapshot();
    const doc = await encryptSnapshot(snapshot, passphrase);
    const files = renderSiteFiles(doc);

    // محافظ: فقط پوشه‌ای که واقعاً سایت ناظران است (index.html دارد) پذیرفته می‌شود.
    if (!(await exists(cfg.folder))) {
      throw new Error("پوشهٔ سایت پیدا نشد. دوباره انتخابش کنید.");
    }
    if (!(await exists(joinPath(cfg.folder, "index.html")))) {
      throw new Error("در این پوشه index.html پیدا نشد. پوشهٔ درست سایت ناظران را انتخاب کنید.");
    }
    await mkdir(joinPath(cfg.folder, "data"), { recursive: true });
    const enc = new TextEncoder();
    // نوشتن مستقیم: فایل کوچک است (چند کیلوبایت) و سایت کل فایل را یک‌جا می‌خواند.
    await writeFile(siteFilePath(cfg.folder, "balances.enc.js"), enc.encode(files.js));
    await writeFile(siteFilePath(cfg.folder, "balances.enc.json"), enc.encode(files.json));

    result = {
      at: new Date().toISOString(),
      ok: true,
      message: `${snapshot.customers.length} مشتری ارسال شد`,
      customers: snapshot.customers.length,
    };
  } catch (err: any) {
    result = {
      at: new Date().toISOString(),
      ok: false,
      message: String(err?.message ?? err ?? "خطای ناشناخته"),
    };
  } finally {
    busy = false;
  }
  setLast(result);
  emit();
  return result;
}

function scheduleNext() {
  nextAt = Date.now() + PUBLISH_INTERVAL_MS;
}

/** روشن کردن زمان‌بند با رمز ناظر وارد شده در همین نشست. */
export function startSupervisor(pass: string): { ok: boolean; message: string } {
  if (!isSupervisorSupported()) return { ok: false, message: "این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند." };
  if (pass.length < MIN_PASSPHRASE_LENGTH) {
    return { ok: false, message: `رمز ناظر باید حداقل ${MIN_PASSPHRASE_LENGTH} نویسه باشد.` };
  }
  if (!getSupervisorConfig().folder) return { ok: false, message: "ابتدا پوشهٔ سایت را انتخاب کنید." };
  passphrase = pass;
  saveSupervisorConfig({ enabled: true });
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    scheduleNext();
    void publishSupervisorOnce();
  }, PUBLISH_INTERVAL_MS);
  scheduleNext();
  emit();
  void publishSupervisorOnce();
  return { ok: true, message: "ارسال خودکار روشن شد." };
}

/** توقف زمان‌بند و پاک کردن رمز از حافظه. */
export function stopSupervisor(): void {
  if (timer) clearInterval(timer);
  timer = null;
  nextAt = null;
  passphrase = null;
  saveSupervisorConfig({ enabled: false });
  emit();
}
