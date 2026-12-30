/**
 * همگام‌سازی بیلانس با سایت ناظران (فقط نسخهٔ دسکتاپ).
 *
 * سه مسیر مستقل، هر کدام با روشن/خاموش و فاصلهٔ خودکار و دکمهٔ دستی خودش:
 *   - local      : نوشتن فایل‌های رمزشده در پوشهٔ سایت (برای آپلود دستی روی هر هاستی).
 *   - github     : نوشتن در پوشه + ارسال داده به مخزن GitHub. GitHub Pages با push خودکار منتشر می‌شود.
 *   - cloudflare : نوشتن در پوشه + انتشار مستقیم Worker از برنامه با API کلودفلر (بدون GitHub).
 *
 * قواعد:
 * - رمز ناظر فقط در حافظهٔ همین اجرای برنامه است؛ روی دیسک یا در تنظیمات نیست.
 * - ارسال خودکار فقط وقتی کار می‌کند که مسیر روشن باشد و رمز در این نشست ثبت شده باشد.
 * - ارسال خودکار فقط وقتی داده تغییر کرده باشد انجام می‌شود (هش محتوا، بدون زمان ساخت و نمک).
 * - دستی همیشه ارسال می‌کند. دستی یا خودکار، زمان‌بند همان مسیر از نو شروع می‌شود.
 * - اجرای هم‌زمان ممنوع است. خطا گزارش می‌شود و فایل قبلی دست‌نخورده می‌ماند.
 * - توکن GitHub را gh نگه می‌دارد. توکن Cloudflare فقط در Credential Manager است و از آن‌جا خوانده می‌شود.
 */
import { isTauri } from "../db/database";
import {
  buildSupervisorSnapshot,
  encryptSnapshot,
  renderSiteFiles,
  MIN_PASSPHRASE_LENGTH,
} from "./supervisor";

/** فاصله‌های مجاز ارسال خودکار (دقیقه). */
import { deployCloudflareWorker, getCloudflareAccountId, verifyWorkerPublished } from "./cloudflareDeploy";

export const INTERVAL_OPTIONS_MIN = [1, 2, 5, 10, 15, 30, 60] as const;
export const DEFAULT_INTERVAL_MIN = 5;
export const PUBLISH_INTERVAL_MS = DEFAULT_INTERVAL_MIN * 60 * 1000;

/** مقدار نامعتبر را به نزدیک‌ترین فاصلهٔ مجاز می‌برد. */
export function normalizeIntervalMin(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_INTERVAL_MIN;
  return INTERVAL_OPTIONS_MIN.includes(n as any) ? n : DEFAULT_INTERVAL_MIN;
}

const CONFIG_KEY = "sarafi.supervisor.config.v2";
/** کلید نسخهٔ قبلی؛ فقط برای مهاجرت خوانده می‌شود. */
const LEGACY_CONFIG_KEY = "sarafi.supervisor.config.v1";
const LAST_KEY = "sarafi.supervisor.last.v1";
const GH_HASH_KEY = "sarafi.supervisor.githubHash.v1";
const GH_LAST_KEY = "sarafi.supervisor.githubLast.v1";
const CF_HASH_KEY = "sarafi.supervisor.cloudflareHash.v1";
const CF_LAST_KEY = "sarafi.supervisor.cloudflareLast.v1";

/** آدرس عمومی سایت ناظران (GitHub Pages). */
export const SITE_URL = "https://mahdawee.github.io/Sarafi/";
/** آدرس Worker در Cloudflare. */
export const WORKER_URL = "https://soltani.aqeel2.workers.dev/";
/** مخزن و شاخه‌ای که GitHub Pages و workflow ها از آن منتشر می‌کنند. */
export const GH_REPO = "Mahdawee/Sarafi";
export const GH_BRANCH = "arena/0ffe69f1-sarafi";
export const PAGES_WORKFLOW = "supervisor-pages.yml";

export type SyncJob = "local" | "github" | "cloudflare";
export const JOB_LABEL: Record<SyncJob, string> = {
  local: "پوشهٔ محلی",
  github: "GitHub Pages",
  cloudflare: "Cloudflare Worker",
};

export interface JobConfig {
  /** فقط برای github و cloudflare معنی دارد؛ پوشهٔ محلی همیشه فعال است. */
  enabled: boolean;
  intervalMin: number;
}

export interface SupervisorConfig {
  folder: string;
  local: JobConfig;
  github: JobConfig;
  cloudflare: JobConfig;
}

export interface SupervisorLast {
  at: string;
  ok: boolean;
  message: string;
  customers?: number;
}

export interface JobStatus {
  enabled: boolean;
  /** آیا زمان‌بند این مسیر در این نشست در حال کار است. */
  auto: boolean;
  intervalMin: number;
  next: string | null;
  last: SupervisorLast | null;
}

export interface SupervisorStatus {
  config: SupervisorConfig;
  hasPassphrase: boolean;
  busy: boolean;
  activeJob: SyncJob | null;
  jobs: Record<SyncJob, JobStatus>;
}

type Listener = (s: SupervisorStatus) => void;

let passphrase: string | null = null;
const timers: Partial<Record<SyncJob, ReturnType<typeof setInterval>>> = {};
const nextAt: Partial<Record<SyncJob, number>> = {};
let busy = false;
let activeJob: SyncJob | null = null;
const listeners = new Set<Listener>();

const LAST_KEYS: Record<SyncJob, string> = { local: LAST_KEY, github: GH_LAST_KEY, cloudflare: CF_LAST_KEY };

/* ------------------------------------------------------------------ */
/* تنظیمات                                                              */
/* ------------------------------------------------------------------ */

function defaultConfig(): SupervisorConfig {
  const job = (enabled: boolean): JobConfig => ({ enabled, intervalMin: DEFAULT_INTERVAL_MIN });
  return { folder: "", local: job(true), github: job(false), cloudflare: job(false) };
}

/** خواندن امن تنظیمات؛ شکل قدیمی (github بولی و intervalMin مشترک) به شکل جدید تبدیل می‌شود. */
export function migrateSupervisorConfig(raw: unknown): SupervisorConfig {
  const base = defaultConfig();
  if (!raw || typeof raw !== "object") return base;
  const v = raw as Record<string, any>;
  const folder = String(v.folder ?? "");

  const readJob = (x: unknown, fallback: JobConfig): JobConfig => {
    if (!x || typeof x !== "object") return fallback;
    const o = x as Record<string, any>;
    return { enabled: !!o.enabled, intervalMin: normalizeIntervalMin(o.intervalMin) };
  };

  if (typeof v.github === "object" && v.github !== null) {
    return {
      folder,
      local: readJob(v.local, base.local),
      github: readJob(v.github, base.github),
      cloudflare: readJob(v.cloudflare, base.cloudflare),
    };
  }

  // نسخهٔ قبلی: github بولی بود و Cloudflare با هر انتشار GitHub همراه بود.
  const legacyGithub = !!v.github;
  const interval = normalizeIntervalMin(v.intervalMin);
  return {
    folder,
    local: { enabled: true, intervalMin: interval },
    github: { enabled: legacyGithub, intervalMin: interval },
    cloudflare: { enabled: legacyGithub, intervalMin: interval },
  };
}

export function getSupervisorConfig(): SupervisorConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY) ?? localStorage.getItem(LEGACY_CONFIG_KEY);
    return migrateSupervisorConfig(raw ? JSON.parse(raw) : null);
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

export function getJobLast(job: SyncJob): SupervisorLast | null {
  try {
    const raw = localStorage.getItem(LAST_KEYS[job]);
    return raw ? (JSON.parse(raw) as SupervisorLast) : null;
  } catch {
    return null;
  }
}

/** نتیجهٔ آخرین نوشتن محلی. */
export function getSupervisorLast(): SupervisorLast | null {
  return getJobLast("local");
}

/** نتیجهٔ آخرین ارسال به GitHub Pages. */
export function getGithubLast(): SupervisorLast | null {
  return getJobLast("github");
}

/* ------------------------------------------------------------------ */
/* وضعیت و اشتراک                                                       */
/* ------------------------------------------------------------------ */

function jobStatus(job: SyncJob, cfg: SupervisorConfig): JobStatus {
  const c = cfg[job];
  const at = nextAt[job];
  return {
    enabled: c.enabled,
    auto: timers[job] !== undefined,
    intervalMin: c.intervalMin,
    next: at ? new Date(at).toISOString() : null,
    last: getJobLast(job),
  };
}

function buildStatus(): SupervisorStatus {
  const config = getSupervisorConfig();
  return {
    config,
    hasPassphrase: passphrase !== null,
    busy,
    activeJob,
    jobs: {
      local: jobStatus("local", config),
      github: jobStatus("github", config),
      cloudflare: jobStatus("cloudflare", config),
    },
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

/* ------------------------------------------------------------------ */
/* اجرای یک مسیر                                                        */
/* ------------------------------------------------------------------ */

/** هش داده‌های واقعی (بدون زمان ساخت). برای تشخیص تغییر، نه برای امنیت. */
async function hashContent(snapshot: { currencies: unknown; customers: unknown }): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify({ c: snapshot.currencies, u: snapshot.customers }));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** ارسال دو فایل به مخزن؛ فقط اگر داده تغییر کرده باشد (یا دستی باشد). */
async function pushDataToGithub(
  files: { js: string; json: string },
  contentHash: string,
  force: boolean,
): Promise<{ changed: boolean; message: string }> {
  if (!force && contentHash === localStorage.getItem(GH_HASH_KEY)) {
    return { changed: false, message: "تغییری برای GitHub نبود" };
  }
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
    return { changed: true, message: out };
  } catch (ghErr: any) {
    const text = String(ghErr?.message ?? ghErr ?? "خطای ناشناخته");
    throw new Error(`فایل محلی نوشته شد، ولی ارسال به GitHub ناموفق بود: ${text}`);
  }
}

/**
 * یک دور کامل برای یک مسیر. هرگز پرتاب نمی‌کند (جز لغو کاربر)؛ نتیجه را برمی‌گرداند.
 * signal فقط تا قبل از اولین نوشتن روی فایل‌ها بررسی می‌شود. بعد از آن، ارسال تا پایان می‌رود.
 */
async function runJob(job: SyncJob, opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<SupervisorLast> {
  if (!isSupervisorSupported()) return fail("این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند.");
  const cfg = getSupervisorConfig();
  if (!cfg.folder) return fail("ابتدا پوشهٔ سایت را انتخاب کنید.");
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) return fail("رمز ناظر در این نشست ثبت نشده است.");
  if (job !== "local" && !cfg[job].enabled) return fail(`${JOB_LABEL[job]} در تنظیمات روشن نیست.`);
  if (busy) return fail("همگام‌سازی قبلی هنوز در حال انجام است.");

  busy = true;
  activeJob = job;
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

    if (job === "github") {
      const contentHash = await hashContent(snapshot);
      const pushed = await pushDataToGithub(files, contentHash, !!opts.force);
      message += `؛ ${pushed.message}`;
    }

    if (job === "cloudflare") {
      // انتشار مستقیم از برنامه؛ بدون GitHub و بدون push. فقط وقتی داده عوض شده یا دستی باشد.
      const contentHash = await hashContent(snapshot);
      if (opts.force || contentHash !== localStorage.getItem(CF_HASH_KEY)) {
        const { invoke } = await import("@tauri-apps/api/core");
        const token: string | null = await invoke("cloudflare_token_load");
        if (!token) throw new Error("توکن API کلودفلر ذخیره نشده است. آن را در بخش Cloudflare وارد کنید.");
        const accountId = getCloudflareAccountId();
        const { readFile } = await import("@tauri-apps/plugin-fs");
        const out = await deployCloudflareWorker({
          folder: cfg.folder,
          token,
          accountId,
          readFile,
          join: joinPath,
          exists,
          signal: opts.signal,
        });
        // فقط وقتی آدرس واقعاً محتوا نشان می‌دهد، انتشار موفق ثبت می‌شود.
        const seen = await verifyWorkerPublished(WORKER_URL, { signal: opts.signal });
        if (!seen.ok) throw new Error(`${out.message}؛ ${seen.message}`);
        localStorage.setItem(CF_HASH_KEY, contentHash);
        message += `؛ ${out.message}؛ ${seen.message}`;
      } else {
        message += "؛ Worker از آخرین داده به‌روز است";
      }
    }

    result = { at: new Date().toISOString(), ok: true, message, customers: snapshot.customers.length };
  } catch (err: any) {
    if (err?.name === "AbortError") {
      // لغو کاربر: خطا نیست و نتیجهٔ قبلی دست‌نخورده می‌ماند.
      busy = false;
      activeJob = null;
      emit();
      throw err;
    }
    result = fail(String(err?.message ?? err ?? "خطای ناشناخته"));
  } finally {
    busy = false;
    activeJob = null;
  }
  localStorage.setItem(LAST_KEYS[job], JSON.stringify(result));
  emit();
  return result;
}

/** نوشتن فایل‌ها در پوشهٔ محلی (بدون ارسال). نگه‌داشته شده برای سازگاری. */
export function publishSupervisorOnce(opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<SupervisorLast> {
  return runJob("local", opts);
}

/* ------------------------------------------------------------------ */
/* زمان‌بند و کنترل‌ها                                                    */
/* ------------------------------------------------------------------ */

function stopTimer(job: SyncJob) {
  const t = timers[job];
  if (t !== undefined) clearInterval(t);
  delete timers[job];
  delete nextAt[job];
}

function startTimer(job: SyncJob) {
  stopTimer(job);
  const ms = getSupervisorConfig()[job].intervalMin * 60 * 1000;
  nextAt[job] = Date.now() + ms;
  timers[job] = setInterval(() => {
    nextAt[job] = Date.now() + ms;
    void runJob(job);
  }, ms);
  emit();
}

/** روشن کردن ارسال خودکار یک مسیر. بلافاصله یک دور اجرا می‌شود. */
export function startAutoSync(job: SyncJob = "local"): { ok: boolean; message: string } {
  if (!isSupervisorSupported()) return { ok: false, message: "این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند." };
  const cfg = getSupervisorConfig();
  if (!cfg.folder) return { ok: false, message: "ابتدا پوشهٔ سایت را انتخاب کنید." };
  if (!passphrase) return { ok: false, message: "ابتدا رمز ناظر را برای این نشست ثبت کنید." };
  if (job !== "local" && !cfg[job].enabled) {
    return { ok: false, message: `${JOB_LABEL[job]} را اول در همین بخش روشن کنید.` };
  }
  startTimer(job);
  void runJob(job);
  return { ok: true, message: `${JOB_LABEL[job]}: ارسال خودکار هر ${cfg[job].intervalMin} دقیقه روشن شد.` };
}

export function stopAutoSync(job: SyncJob = "local"): void {
  stopTimer(job);
  emit();
}

/** تغییر فاصلهٔ یک مسیر؛ اگر زمان‌بندش روشن است، از نو شروع می‌شود. */
export function setAutoInterval(job: SyncJob, min: number): SupervisorConfig {
  const cfg = getSupervisorConfig();
  const next = saveSupervisorConfig({ [job]: { ...cfg[job], intervalMin: normalizeIntervalMin(min) } } as Partial<SupervisorConfig>);
  if (timers[job] !== undefined) startTimer(job);
  return next;
}

/** روشن/خاموش کردن یک مسیر. خاموش کردن، زمان‌بند همان مسیر را هم متوقف می‌کند. */
export function setTargetEnabled(job: Exclude<SyncJob, "local">, on: boolean): SupervisorConfig {
  if (!on) stopTimer(job);
  const cfg = getSupervisorConfig();
  const next = saveSupervisorConfig({ [job]: { ...cfg[job], enabled: on } } as Partial<SupervisorConfig>);
  emit();
  return next;
}

/**
 * همگام‌سازی دستی یک مسیر (همیشه ارسال می‌کند). اگر زمان‌بند همان مسیر روشن است،
 * شمارش از این لحظه دوباره شروع می‌شود تا ارسال پشت سرهم نیاید.
 */
export async function manualSync(job: SyncJob = "local", signal?: AbortSignal): Promise<SupervisorLast> {
  try {
    return await runJob(job, { force: true, signal });
  } finally {
    if (timers[job] !== undefined) startTimer(job);
  }
}

/** ثبت رمز ناظر برای همین نشست. */
export function setSessionPassphrase(pass: string): { ok: boolean; message: string } {
  if (!isSupervisorSupported()) return { ok: false, message: "این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند." };
  if (pass.length < MIN_PASSPHRASE_LENGTH) {
    return { ok: false, message: `رمز ناظر باید حداقل ${MIN_PASSPHRASE_LENGTH} نویسه باشد.` };
  }
  passphrase = pass;
  emit();
  return { ok: true, message: "رمز ناظر برای این نشست ثبت شد." };
}

/** پاک کردن رمز از حافظه و توقف همهٔ ارسال‌های خودکار. */
export function clearSessionPassphrase(): void {
  (Object.keys(timers) as SyncJob[]).forEach(stopTimer);
  passphrase = null;
  emit();
}

/* ------------------------------------------------------------------ */
/* وضعیت از GitHub Actions                                              */
/* ------------------------------------------------------------------ */

export interface RemoteRun {
  status: string;
  conclusion: string | null;
  createdAt: string;
  updatedAt: string;
  url: string;
  headSha: string;
  event: string;
}

/** آخرین اجرای workflow سایت GitHub Pages در GitHub Actions. null یعنی هنوز اجرایی نبوده. */
export async function readRemoteRun(
  _job: "github",
): Promise<{ ok: true; run: RemoteRun | null } | { ok: false; message: string }> {
  if (!isSupervisorSupported()) return { ok: false, message: "این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند." };
  const workflow = PAGES_WORKFLOW;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const raw: string = await invoke("supervisor_gh_workflow_status", { workflow, branch: GH_BRANCH });
    const list = JSON.parse(raw);
    return { ok: true, run: Array.isArray(list) && list[0] ? (list[0] as RemoteRun) : null };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e ?? "خطای ناشناخته") };
  }
}
