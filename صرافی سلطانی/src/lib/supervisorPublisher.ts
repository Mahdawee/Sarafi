/**
 * همگام‌سازی بیلانس با سایت ناظران (فقط نسخهٔ دسکتاپ).
 *
 * - رمز ناظر فقط در حافظهٔ همین اجرای برنامه نگه داشته می‌شود؛ روی دیسک یا در تنظیمات نیست.
 * - همگام‌سازی دستی: هر لحظه با رمز ثبت‌شدهٔ همین نشست.
 * - ارسال خودکار: هر ۵ دقیقه، فقط وقتی روشن باشد و رمز ثبت شده باشد.
 *   همگام‌سازی دستی زمان‌بند را از نو شروع می‌کند، پس دو ارسال نزدیک هم پشت سر هم نمی‌آیند.
 * - نوشتن فقط در data/balances.enc.js و data/balances.enc.json داخل پوشهٔ انتخابی،
 *   و فقط اگر index.html در همان پوشه باشد.
 * - اجرای هم‌زمان ممنوع است. خطا گزارش می‌شود و فایل قبلی دست‌نخورده می‌ماند.
 * - ارسال به GitHub (اختیاری): با gh روی همین کامپیوتر، فقط اگر داده‌ها تغییر کرده باشند
 *   (بدون احتساب زمان ساخت و نمک رمزنگاری). توکن در برنامه نیست؛ gh خودش احراز هویت می‌کند.
 * - اگر ارسال به GitHub فعال نباشد، آپلود به هاست دستی است.
 */
import { isTauri } from "../db/database";
import {
  buildSupervisorSnapshot,
  encryptSnapshot,
  renderSiteFiles,
  MIN_PASSPHRASE_LENGTH,
} from "./supervisor";

/** فاصله‌های مجاز ارسال خودکار (دقیقه). پیش‌فرض ۵ دقیقه. */
export const INTERVAL_OPTIONS_MIN = [1, 2, 5, 10, 15, 30, 60] as const;
export const DEFAULT_INTERVAL_MIN = 5;
export const PUBLISH_INTERVAL_MS = DEFAULT_INTERVAL_MIN * 60 * 1000;

/** مقدار نامعتبر را به نزدیک‌ترین فاصلهٔ مجاز می‌برد. */
export function normalizeIntervalMin(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_INTERVAL_MIN;
  return INTERVAL_OPTIONS_MIN.includes(n as any) ? n : DEFAULT_INTERVAL_MIN;
}
const CONFIG_KEY = "sarafi.supervisor.config.v1";
const LAST_KEY = "sarafi.supervisor.last.v1";
const GH_HASH_KEY = "sarafi.supervisor.githubHash.v1";
const GH_LAST_KEY = "sarafi.supervisor.githubLast.v1";
/** آدرس عمومی سایت ناظران (GitHub Pages). */
export const SITE_URL = "https://mahdawee.github.io/Sarafi/";
/** مخزن و شاخه‌ای که GitHub Pages از آن منتشر می‌کند. */
export const GH_REPO = "Mahdawee/Sarafi";
export const GH_BRANCH = "arena/0ffe69f1-sarafi";

export interface SupervisorConfig {
  folder: string;
  /** آیا ارسال خودکار روشن است (با بستن برنامه خاموش می‌شود تا رمز دوباره وارد شود) */
  autoEnabled: boolean;
  /** ارسال به GitHub Pages با gh (فقط وقتی داده تغییر کرده باشد) */
  github: boolean;
  /** فاصلهٔ ارسال خودکار به دقیقه */
  intervalMin: number;
}

export interface SupervisorLast {
  at: string;
  ok: boolean;
  message: string;
  customers?: number;
}

export interface SupervisorStatus {
  hasPassphrase: boolean;
  autoRunning: boolean;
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

function buildStatus(): SupervisorStatus {
  return {
    hasPassphrase: passphrase !== null,
    autoRunning: timer !== null,
    busy,
    next: nextAt ? new Date(nextAt).toISOString() : null,
    last: getSupervisorLast(),
  };
}

// وضعیت کش‌شده: هر فراخوانی باید همان شیء قبلی را برگرداند تا React در حلقه نیفتد.
let current: SupervisorStatus = buildStatus();

function emit() {
  current = buildStatus();
  listeners.forEach((fn) => fn(current));
}

export function isSupervisorSupported(): boolean {
  if (!isTauri()) return false;
  // اندروید از این قابلیت پشتیبانی نمی‌کند.
  if (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent)) return false;
  return true;
}

function defaultConfig(): SupervisorConfig {
  return { folder: "", autoEnabled: false, github: false, intervalMin: DEFAULT_INTERVAL_MIN };
}

export function getSupervisorConfig(): SupervisorConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return defaultConfig();
    const v = JSON.parse(raw);
    return {
      folder: String(v.folder ?? ""),
      autoEnabled: !!v.autoEnabled,
      github: !!v.github,
      intervalMin: normalizeIntervalMin(v.intervalMin),
    };
  } catch {
    return defaultConfig();
  }
}

export function saveSupervisorConfig(patch: Partial<SupervisorConfig>): SupervisorConfig {
  const next = { ...getSupervisorConfig(), ...patch };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
  emit();
  return next;
}

/** آخرین نتیجهٔ ارسال به GitHub (جدا از نتیجهٔ نوشتن محلی). */
export function getGithubLast(): SupervisorLast | null {
  try {
    const raw = localStorage.getItem(GH_LAST_KEY);
    return raw ? (JSON.parse(raw) as SupervisorLast) : null;
  } catch {
    return null;
  }
}

export function getSupervisorLast(): SupervisorLast | null {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    return raw ? (JSON.parse(raw) as SupervisorLast) : null;
  } catch {
    return null;
  }
}

/** وضعیت فعلی؛ شیء ثابت است و فقط هنگام تغییر واقعی عوض می‌شود. */
export function getSupervisorStatus(): SupervisorStatus {
  return current;
}

export function subscribeSupervisor(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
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

function fail(message: string): SupervisorLast {
  return { at: new Date().toISOString(), ok: false, message };
}

/** یک دور کامل: ساخت، رمزنگاری و نوشتن. هرگز پرتاب نمی‌کند؛ نتیجه را برمی‌گرداند. */
/**
 * signal فقط تا قبل از اولین نوشتن روی فایل‌ها بررسی می‌شود. نوشتن دو فایل (js و json)
 * باید کامل باشد؛ پس بعد از آن لغو نمی‌شود و ارسال به GitHub هم ادامه می‌یابد.
 */
export async function publishSupervisorOnce(opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<SupervisorLast> {
  if (!isSupervisorSupported()) return fail("این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند.");
  const cfg = getSupervisorConfig();
  if (!cfg.folder) return fail("ابتدا پوشهٔ سایت را انتخاب کنید.");
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) return fail("رمز ناظر در این نشست ثبت نشده است.");
  if (busy) return fail("همگام‌سازی قبلی هنوز در حال انجام است.");

  busy = true;
  emit();
  let result: SupervisorLast;
  try {
    const { writeFile, exists, mkdir } = await import("@tauri-apps/plugin-fs");
    if (!(await exists(cfg.folder))) throw new Error("پوشهٔ سایت پیدا نشد. دوباره انتخابش کنید.");
    // محافظ: فقط پوشه‌ای که واقعاً سایت ناظران است پذیرفته می‌شود.
    if (!(await exists(joinPath(cfg.folder, "index.html")))) {
      throw new Error("در این پوشه index.html پیدا نشد. پوشهٔ درست سایت ناظران را انتخاب کنید.");
    }

    const snapshot = await buildSupervisorSnapshot();
    const doc = await encryptSnapshot(snapshot, passphrase);
    const files = renderSiteFiles(doc);

    opts.signal?.throwIfAborted();
    await mkdir(joinPath(cfg.folder, "data"), { recursive: true });
    const enc = new TextEncoder();
    await writeFile(siteFilePath(cfg.folder, "balances.enc.js"), enc.encode(files.js));
    await writeFile(siteFilePath(cfg.folder, "balances.enc.json"), enc.encode(files.json));

    let message = `${snapshot.customers.length} حساب در پوشهٔ محلی نوشته شد`;
    if (!cfg.github) {
      message += "؛ ارسال به GitHub خاموش است، پس سایت تغییر نمی‌کند (گزینه را در همین صفحه روشن کنید)";
    } else {
      const contentHash = await hashContent(snapshot);
      if (opts.force || contentHash !== localStorage.getItem(GH_HASH_KEY)) {
        try {
          const { invoke } = await import("@tauri-apps/api/core");
          const out: string = await invoke("supervisor_github_publish", {
            files: [
              { name: "balances.enc.json", content: files.json },
              { name: "balances.enc.js", content: files.js },
            ],
            repo: GH_REPO,
            branch: GH_BRANCH,
          });
          localStorage.setItem(GH_HASH_KEY, contentHash);
          localStorage.setItem(GH_LAST_KEY, JSON.stringify({ at: new Date().toISOString(), ok: true, message: out }));
          message += `؛ ${out}`;
        } catch (ghErr: any) {
          const text = String(ghErr?.message ?? ghErr ?? "خطای ناشناخته");
          localStorage.setItem(GH_LAST_KEY, JSON.stringify({ at: new Date().toISOString(), ok: false, message: text }));
          throw new Error(`فایل محلی نوشته شد، ولی ارسال به GitHub ناموفق بود: ${text}`);
        }
      } else {
        message += "؛ تغییری برای GitHub نبود";
      }
    }

    result = { at: new Date().toISOString(), ok: true, message, customers: snapshot.customers.length };
  } catch (err: any) {
    if (err?.name === "AbortError") {
      // لغو کاربر: خطا نیست و نتیجهٔ قبلی دست‌نخورده می‌ماند.
      busy = false;
      emit();
      throw err;
    }
    result = fail(String(err?.message ?? err ?? "خطای ناشناخته"));
  } finally {
    busy = false;
  }
  localStorage.setItem(LAST_KEY, JSON.stringify(result));
  emit();
  return result;
}

/** هش داده‌های واقعی (بدون زمان ساخت). برای تشخیص تغییر، نه برای امنیت. */
async function hashContent(snapshot: { currencies: unknown; customers: unknown }): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify({ c: snapshot.currencies, u: snapshot.customers }));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function intervalMs(): number {
  return getSupervisorConfig().intervalMin * 60 * 1000;
}

function scheduleNext() {
  nextAt = Date.now() + intervalMs();
}

function stopTimer() {
  if (timer) clearInterval(timer);
  timer = null;
  nextAt = null;
}

function startTimer() {
  stopTimer();
  scheduleNext();
  timer = setInterval(() => {
    scheduleNext();
    void publishSupervisorOnce();
  }, intervalMs());
}

/** ثبت رمز ناظر برای همین نشست (بدون روشن کردن ارسال خودکار). */
export function setSessionPassphrase(pass: string): { ok: boolean; message: string } {
  if (!isSupervisorSupported()) return { ok: false, message: "این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند." };
  if (pass.length < MIN_PASSPHRASE_LENGTH) {
    return { ok: false, message: `رمز ناظر باید حداقل ${MIN_PASSPHRASE_LENGTH} نویسه باشد.` };
  }
  passphrase = pass;
  emit();
  return { ok: true, message: "رمز ناظر برای این نشست ثبت شد." };
}

/** پاک کردن رمز از حافظه و توقف ارسال خودکار. */
export function clearSessionPassphrase(): void {
  stopTimer();
  passphrase = null;
  saveSupervisorConfig({ autoEnabled: false });
  emit();
}

/** روشن کردن ارسال خودکار (هر ۵ دقیقه). نیاز به پوشه و رمز ثبت‌شده در همین نشست دارد. */
export function startAutoSync(): { ok: boolean; message: string } {
  if (!isSupervisorSupported()) return { ok: false, message: "این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند." };
  if (!getSupervisorConfig().folder) return { ok: false, message: "ابتدا پوشهٔ سایت را انتخاب کنید." };
  if (!passphrase) return { ok: false, message: "ابتدا رمز ناظر را برای این نشست ثبت کنید." };
  startTimer();
  saveSupervisorConfig({ autoEnabled: true });
  emit();
  void publishSupervisorOnce();
  return { ok: true, message: "ارسال خودکار روشن شد." };
}

/** تغییر فاصلهٔ ارسال خودکار؛ اگر روشن است، زمان‌بند از نو شروع می‌شود. */
export function setAutoInterval(min: number): SupervisorConfig {
  const cfg = saveSupervisorConfig({ intervalMin: normalizeIntervalMin(min) });
  if (timer) startTimer();
  emit();
  return cfg;
}

export function stopAutoSync(): void {
  stopTimer();
  saveSupervisorConfig({ autoEnabled: false });
  emit();
}

/**
 * همگام‌سازی دستی. اگر ارسال خودکار روشن است، زمان‌بند از این لحظه دوباره شمرده می‌شود
 * تا ارسال پشت سرهم نیاید.
 */
export async function manualSync(signal?: AbortSignal): Promise<SupervisorLast> {
  const r = await publishSupervisorOnce({ force: true, signal });
  if (timer) {
    startTimer();
    emit();
  }
  return r;
}
