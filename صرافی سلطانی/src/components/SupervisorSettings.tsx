import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, Cloud, ExternalLink, FolderOpen, Github, Lock, RefreshCw, ShieldCheck, Unlock, Workflow } from "lucide-react";
import { Field, Notice, useToast } from "./ui";
import { MIN_PASSPHRASE_LENGTH } from "../lib/supervisor";
import { getCloudflareAccountId, isValidAccountId, setCloudflareAccountId, verifyWorkerPublished } from "../lib/cloudflareDeploy";
import { useBackgroundTasks } from "../state/tasks";
import { t } from "../i18n/runtime";
import {
  INTERVAL_OPTIONS_MIN, JOB_LABEL, SITE_URL, WORKER_URL, clearSessionPassphrase, getSupervisorStatus,
  isSupervisorSupported, manualSync, readRemoteRun, saveSupervisorConfig, setAutoInterval, setSessionPassphrase, setTargetEnabled,
  startAutoSync, stopAutoSync, subscribeSupervisor, type RemoteRun, type SupervisorLast, type SyncJob,
} from "../lib/supervisorPublisher";

type RemoteJob = Exclude<SyncJob, "local">;
type Tone = "ok" | "warn" | "danger" | "info";
interface RemoteView { loading: boolean; text: string; tone?: Tone; url?: string }

const SECTIONS_KEY = "sarafi.supervisor.sections.v1";

function readSections(): Record<RemoteJob, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(SECTIONS_KEY) || "{}");
    return { github: v.github !== false, cloudflare: v.cloudflare !== false };
  } catch {
    return { github: true, cloudflare: true };
  }
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString("fa-AF");
}

function countdown(next: string | null, now: number, auto: boolean): string {
  if (!next || !auto) return "—";
  const secs = Math.max(0, Math.round((new Date(next).getTime() - now) / 1000));
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

/** خلاصهٔ یک اجرای GitHub Actions به زبان ساده. */
function describeRun(run: RemoteRun | null): { text: string; tone: Tone } {
  if (!run) return { text: "هنوز اجرایی ثبت نشده است", tone: "info" };
  const when = fmtTime(run.createdAt);
  if (run.status !== "completed") return { text: `در حال اجرا (شروع: ${when})`, tone: "info" };
  if (run.conclusion === "success") return { text: `موفق · ${when}`, tone: "ok" };
  if (run.conclusion === "cancelled") return { text: `لغو شد · ${when}`, tone: "warn" };
  return { text: `ناموفق (${run.conclusion ?? "نامشخص"}) · ${when}`, tone: "danger" };
}

/** جمع‌شونده با انیمیشن نرم؛ محتوای بسته از فوکوس و خوانش خارج می‌شود. */
function Collapsible({
  id, title, sub, icon, open, onToggle, badges, children,
}: {
  id: string; title: string; sub: string; icon: ReactNode; open: boolean; onToggle: () => void;
  badges: ReactNode; children: ReactNode;
}) {
  return (
    <section className={`sup-section ${open ? "open" : ""}`}>
      <button
        type="button"
        className="sup-head"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        onClick={onToggle}
      >
        <span className="sup-icon">{icon}</span>
        <span className="sup-title">
          <b>{title}</b>
          <small>{sub}</small>
        </span>
        <span className="sup-badges">{badges}</span>
        <ChevronDown size={16} className="sup-chevron" aria-hidden="true" />
      </button>
      <div className="sup-collapse" id={`${id}-body`} aria-hidden={!open}>
        <div className="sup-collapse-inner">
          <div className="sup-body">{children}</div>
        </div>
      </div>
    </section>
  );
}

function Switch({ checked, disabled, onChange, label }: {
  checked: boolean; disabled?: boolean; onChange: (on: boolean) => void; label: string;
}) {
  return (
    <label className={`sup-switch ${disabled ? "disabled" : ""}`}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span className="sup-track" aria-hidden="true"><i /></span>
    </label>
  );
}

/** تب «سایت ناظران» در تنظیمات (فقط دسکتاپ). */
export function SupervisorTab() {
  const toast = useToast();
  const { startTask } = useBackgroundTasks();
  const status = useSyncExternalStore(subscribeSupervisor, getSupervisorStatus, getSupervisorStatus);
  const cfg = status.config;
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [now, setNow] = useState(Date.now());
  const [diag, setDiag] = useState<string | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [remote, setRemote] = useState<Partial<Record<RemoteJob, RemoteView>>>({});
  const [sections, setSections] = useState<Record<RemoteJob, boolean>>(readSections);
  const [cfAccount, setCfAccount] = useState(getCloudflareAccountId);
  const [cfToken, setCfToken] = useState("");
  const [cfHasToken, setCfHasToken] = useState<boolean | null>(null);
  const [cfChecking, setCfChecking] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  if (!isSupervisorSupported()) {
    return (
      <div className="card">
        <div className="card-head"><div><h3>سایت ناظران</h3><div className="sub">نمایش بیلانس برای ناظران</div></div></div>
        <Notice kind="info" title="فقط در نسخهٔ دسکتاپ">
          این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند. در اندروید یا مرورگر در دسترس نیست.
        </Notice>
      </div>
    );
  }

  const hasFolder = !!cfg.folder;
  const hasPass = status.hasPassphrase;
  const ready = hasFolder && hasPass;

  function toggleSection(key: RemoteJob) {
    setSections((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(next)); } catch { /* حافظه پر یا محدود */ }
      return next;
    });
  }

  async function pickFolder() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: false, title: "پوشهٔ سایت ناظران را انتخاب کنید" });
      if (typeof picked !== "string") return;
      saveSupervisorConfig({ folder: picked });
      toast.push("پوشه ثبت شد");
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    }
  }

  function unlock() {
    if (pass !== pass2) { toast.push("دو رمز یکسان نیستند", "error"); return; }
    const res = setSessionPassphrase(pass);
    if (!res.ok) { toast.push(res.message, "error"); return; }
    setPass(""); setPass2("");
    toast.push(res.message);
  }

  function lock() {
    clearSessionPassphrase();
    toast.push("رمز از این نشست پاک شد و همهٔ ارسال‌های خودکار متوقف شدند");
  }

  function toggleEnabled(job: RemoteJob, on: boolean) {
    setTargetEnabled(job, on);
    toast.push(on ? `${JOB_LABEL[job]} در همگام‌سازی روشن شد` : `${JOB_LABEL[job]} خاموش شد و ارسال خودکارش متوقف است`);
  }

  function toggleAuto(job: SyncJob, on: boolean) {
    if (on) {
      const res = startAutoSync(job);
      toast.push(res.message, res.ok ? "success" : "error");
    } else {
      stopAutoSync(job);
      toast.push(`${JOB_LABEL[job]}: ارسال خودکار متوقف شد`);
    }
  }

  async function syncJob(job: SyncJob) {
    // اجرا در پس‌زمینه با دکمهٔ لغو؛ اگر کاربر لغو کند، پیامی نمایش داده نمی‌شود.
    const titles: Record<SyncJob, string> = {
      local: "نوشتن در پوشهٔ سایت",
      github: "همگام‌سازی GitHub Pages",
      cloudflare: "انتشار Cloudflare Worker",
    };
    const r = await startTask({
      id: `supervisor-${job}`,
      title: t(titles[job]),
      cancellable: true,
      run: (report, signal) => {
        report({ percent: 10, message: t("ساخت و رمزگذاری داده‌ها…") });
        return manualSync(job, signal);
      },
    });
    if (r) toast.push(r.message, r.ok ? "success" : "error");
  }

  useEffect(() => {
    if (!isSupervisorSupported()) return;
    invoke<string | null>("cloudflare_token_load")
      .then((tok) => setCfHasToken(!!tok))
      .catch(() => setCfHasToken(false));
  }, []);

  async function saveCloudflareCredentials() {
    const acc = cfAccount.trim();
    if (!isValidAccountId(acc)) {
      toast.push("شناسهٔ حساب Cloudflare باید ۳۲ کاراکتر هگزادسیمال باشد", "error");
      return;
    }
    setCloudflareAccountId(acc);
    if (cfToken.trim()) {
      try {
        await invoke("cloudflare_token_save", { token: cfToken.trim() });
        setCfToken("");
        setCfHasToken(true);
      } catch (e: any) {
        toast.push(String(e?.message ?? e), "error");
        return;
      }
    }
    toast.push("مشخصات Cloudflare ذخیره شد", "success");
  }

  async function checkWorkerNow() {
    setCfChecking(true);
    try {
      const r = await verifyWorkerPublished(WORKER_URL, { attempts: 1 });
      toast.push(r.message, r.ok ? "success" : "error");
    } finally {
      setCfChecking(false);
    }
  }

  async function clearCloudflareToken() {
    try {
      await invoke("cloudflare_token_clear");
      setCfHasToken(false);
      toast.push("توکن Cloudflare حذف شد", "success");
    } catch (e: any) {
      toast.push(String(e?.message ?? e), "error");
    }
  }

  async function checkRemote(job: RemoteJob) {
    if (job !== "github") return; // Cloudflare منتشر می‌کند بدون GitHub Actions
    setRemote((p) => ({ ...p, [job]: { loading: true, text: "در حال خواندن از GitHub…" } }));
    const r = await readRemoteRun(job);
    if (!r.ok) {
      setRemote((p) => ({ ...p, [job]: { loading: false, text: r.message, tone: "danger" } }));
      return;
    }
    const d = describeRun(r.run);
    setRemote((p) => ({ ...p, [job]: { loading: false, text: d.text, tone: d.tone, url: r.run?.url } }));
  }

  async function openUrl(url: string) {
    try {
      await invoke("open_supervisor_site", { url });
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    }
  }

  async function runDiagnose() {
    setDiagBusy(true);
    try {
      const text = await invoke<string>("supervisor_gh_diagnose");
      setDiag(text);
      const ok = text.includes("نتیجه: موفق");
      toast.push(ok ? "GitHub CLI درست است" : "مشکل پیدا شد؛ گزارش را ببینید", ok ? "success" : "error");
    } catch (e: any) {
      setDiag(String(e?.message || e));
    } finally {
      setDiagBusy(false);
    }
  }

  const local = status.jobs.local;
  const busyAny = status.busy;

  /** ردیف‌های مشترک یک مسیر GitHub/Cloudflare. */
  function renderRemoteJob(job: RemoteJob, opts: {
    subscriptionNote: string;
    siteUrl: string;
    siteLabel: string;
    manualLabel: string;
    remoteLabel: string;
    /** فقط برای GitHub Pages: وضعیت اجرای GitHub Actions را نشان می‌دهد. */
    remoteCheck?: boolean;
    extra?: ReactNode;
  }) {
    const js = status.jobs[job];
    const r = remote[job];
    const last: SupervisorLast | null = js.last;
    const autoDisabled = !js.enabled || !ready;
    return (
      <>
        <div className="sup-rows">
          <div className="sup-row">
            <div className="sup-row-text">
              <b>فعال در همگام‌سازی</b>
              <small>{opts.subscriptionNote}</small>
            </div>
            <Switch
              checked={js.enabled}
              disabled={busyAny}
              label={`فعال‌سازی ${JOB_LABEL[job]}`}
              onChange={(on) => toggleEnabled(job, on)}
            />
          </div>
          <div className="sup-row">
            <div className="sup-row-text">
              <b>ارسال خودکار</b>
              <small>
                {js.enabled ? (js.auto ? `روشن · بعدی: ${countdown(js.next, now, js.auto)}` : "خاموش") : "ابتدا مسیر را روشن کنید"}
                {" · فقط وقتی داده تغییر کرده باشد"}
              </small>
            </div>
            <div className="sup-inline">
              <select
                className="input ltr sup-select"
                value={js.intervalMin}
                disabled={busyAny}
                aria-label={`فاصلهٔ ارسال خودکار ${JOB_LABEL[job]}`}
                onChange={(e) => { setAutoInterval(job, Number(e.target.value)); toast.push("فاصلهٔ ارسال ذخیره شد"); }}
              >
                {INTERVAL_OPTIONS_MIN.map((m) => <option key={m} value={m}>{m} دقیقه</option>)}
              </select>
              <Switch
                checked={js.auto}
                disabled={autoDisabled || busyAny}
                label={`ارسال خودکار ${JOB_LABEL[job]}`}
                onChange={(on) => toggleAuto(job, on)}
              />
            </div>
          </div>
          <div className="sup-row">
            <div className="sup-row-text">
              <b>آخرین ارسال از برنامه</b>
              <small>{last ? fmtTime(last.at) : "هنوز انجام نشده"}</small>
            </div>
            {last
              ? <span className={`sup-pill ${last.ok ? "ok" : "danger"}`}>{last.ok ? "موفق" : "ناموفق"}</span>
              : <span className="sup-pill">—</span>}
          </div>
          {last && !last.ok && (
            <Notice kind="danger" title="همگام‌سازی ناموفق بود">{last.message}</Notice>
          )}
          {last?.ok && <p className="sup-note">{last.message}</p>}
          {opts.remoteCheck && <div className="sup-row">
            <div className="sup-row-text">
              <b>وضعیت در GitHub Actions</b>
              <small className={r?.tone ? `tone-${r.tone}` : ""}>{r?.text ?? "برای خواندن وضعیت واقعی اجرا، دکمهٔ بررسی را بزنید"}</small>
            </div>
            {r?.url && <button type="button" className="btn btn-sm" onClick={() => void openUrl(r.url!)}><ExternalLink size={13} /> جزئیات</button>}
          </div>}
          {opts.extra}
        </div>
        <div className="sup-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ready || !js.enabled || busyAny}
            onClick={() => void syncJob(job)}
          >
            <RefreshCw size={14} /> {status.activeJob === job ? "در حال انجام…" : opts.manualLabel}
          </button>
          {opts.remoteCheck && (
            <button type="button" className="btn" disabled={!!r?.loading} onClick={() => void checkRemote(job)}>
              <Workflow size={14} /> {r?.loading ? "در حال بررسی…" : opts.remoteLabel}
            </button>
          )}
          <button type="button" className="btn" onClick={() => void openUrl(opts.siteUrl)}>
            <ExternalLink size={14} /> {opts.siteLabel}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="sup-page">
      {/* وضعیت کلی */}
      <div className="card">
        <div className="card-head">
          <div><h3>وضعیت</h3><div className="sub">رمز، پوشه و آخرین نوشتن محلی</div></div>
          <span className={`chip ${busyAny ? "amber" : hasPass && hasFolder ? "green" : "gray"}`}>
            {busyAny ? "در حال همگام‌سازی" : hasPass && hasFolder ? "آماده" : "نیاز به تنظیم"}
          </span>
        </div>
        <div className="sup-stats">
          <div><span>پوشهٔ سایت</span><b className={hasFolder ? "" : "muted"}>{hasFolder ? "انتخاب شده" : "هنوز نه"}</b></div>
          <div><span>رمز ناظر</span><b className={hasPass ? "" : "muted"}>{hasPass ? "ثبت شده (این نشست)" : "ثبت نشده"}</b></div>
          <div><span>آخرین نوشتن محلی</span><b>{local.last ? fmtTime(local.last.at) : "هنوز نه"}</b></div>
        </div>
        {local.last && !local.last.ok && (
          <div style={{ marginTop: 10 }}><Notice kind="danger" title="آخرین نوشتن ناموفق بود">{local.last.message}</Notice></div>
        )}
      </div>

      {/* پوشه و نوشتن محلی */}
      <div className="card">
        <div className="card-head">
          <div><h3>پوشهٔ سایت و نوشتن محلی</h3><div className="sub">فایل‌های رمزشده همیشه اینجا نوشته می‌شوند؛ برای آپلود دستی روی هر هاستی هم استفاده می‌شوند</div></div>
        </div>
        <div className="sup-body">
          <Field label="مسیر پوشه">
            <div style={{ display: "flex", gap: 8 }}>
              <input className="input ltr" readOnly value={cfg.folder} placeholder="هنوز انتخاب نشده" style={{ flex: 1 }} />
              <button type="button" className="btn" onClick={pickFolder} disabled={busyAny}><FolderOpen size={14} /> انتخاب پوشه</button>
            </div>
          </Field>
          <div className="sup-rows" style={{ marginTop: 12 }}>
            <div className="sup-row">
              <div className="sup-row-text">
                <b>ارسال خودکار به پوشهٔ محلی</b>
                <small>{local.auto ? `روشن · بعدی: ${countdown(local.next, now, local.auto)}` : "خاموش"}</small>
              </div>
              <div className="sup-inline">
                <select
                  className="input ltr sup-select"
                  value={local.intervalMin}
                  disabled={busyAny}
                  aria-label="فاصلهٔ نوشتن محلی"
                  onChange={(e) => { setAutoInterval("local", Number(e.target.value)); toast.push("فاصلهٔ ذخیره شد"); }}
                >
                  {INTERVAL_OPTIONS_MIN.map((m) => <option key={m} value={m}>{m} دقیقه</option>)}
                </select>
                <Switch
                  checked={local.auto}
                  disabled={!ready || busyAny}
                  label="ارسال خودکار به پوشهٔ محلی"
                  onChange={(on) => toggleAuto("local", on)}
                />
              </div>
            </div>
          </div>
          <div className="sup-actions">
            <button type="button" className="btn btn-primary" disabled={!ready || busyAny} onClick={() => void syncJob("local")}>
              <RefreshCw size={14} /> نوشتن همین حالا
            </button>
          </div>
          {!ready && (
            <p className="sub" style={{ marginTop: 8 }}>
              برای همگام‌سازی، اول پوشهٔ سایت را انتخاب کنید و رمز ناظر را برای این نشست ثبت کنید.
            </p>
          )}
        </div>
      </div>

      {/* رمز */}
      <div className="card">
        <div className="card-head">
          <div><h3>رمز ناظر</h3><div className="sub">همان رمزی که به ناظران می‌دهید. در فایل ذخیره نمی‌شود و با بستن برنامه پاک می‌شود.</div></div>
          {hasPass && <span className="chip green">ثبت شده در این نشست</span>}
        </div>
        {!hasPass ? (
          <div className="sup-body">
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="رمز ناظر" hint={"حداقل " + MIN_PASSPHRASE_LENGTH + " نویسه"}>
                <input className="input ltr" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
              </Field>
              <Field label="تکرار رمز">
                <input className="input ltr" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
              </Field>
            </div>
            <div style={{ marginTop: 12 }}>
              <button type="button" className="btn btn-primary" onClick={unlock} disabled={pass.length < MIN_PASSPHRASE_LENGTH}>
                <Unlock size={14} /> ثبت رمز برای این نشست
              </button>
            </div>
          </div>
        ) : (
          <div className="sup-body">
            <button type="button" className="btn btn-danger" onClick={lock}><Lock size={14} /> پاک کردن رمز از این نشست</button>
          </div>
        )}
      </div>

      {/* GitHub Pages */}
      <Collapsible
        id="sup-github"
        title="GitHub Pages"
        sub="mahdawee.github.io/Sarafi · ارسال داده به مخزن؛ سایت خودکار منتشر می‌شود"
        icon={<Github size={18} />}
        open={sections.github}
        onToggle={() => toggleSection("github")}
        badges={<>
          <span className={`sup-pill ${status.jobs.github.enabled ? "ok" : ""}`}>{status.jobs.github.enabled ? "فعال" : "خاموش"}</span>
          {status.jobs.github.auto && <span className="sup-pill info">خودکار</span>}
        </>}
      >
        {renderRemoteJob("github", {
          subscriptionNote: "داده‌های رمزشده را به مخزن می‌فرستد؛ GitHub Pages با هر تغییر، سایت را به‌روز می‌کند",
          siteUrl: SITE_URL,
          siteLabel: "باز کردن سایت",
          manualLabel: "همگام‌سازی همین حالا",
          remoteLabel: "بررسی انتشار",
          extra: null,
        })}
        <div className="sup-diag">
          <button type="button" className="btn btn-sm" onClick={runDiagnose} disabled={diagBusy || busyAny}>
            <ShieldCheck size={13} /> {diagBusy ? "در حال بررسی…" : "بررسی GitHub CLI"}
          </button>
          {diag && <pre className="ltr sup-pre">{diag}</pre>}
        </div>
      </Collapsible>

      {/* Cloudflare */}
      <Collapsible
        id="sup-cloudflare"
        title="Cloudflare Worker"
        sub="soltani.aqeel2.workers.dev · انتشار مستقیم از برنامه"
        icon={<Cloud size={18} />}
        open={sections.cloudflare}
        onToggle={() => toggleSection("cloudflare")}
        badges={<>
          <span className={`sup-pill ${status.jobs.cloudflare.enabled ? "ok" : ""}`}>{status.jobs.cloudflare.enabled ? "فعال" : "خاموش"}</span>
          {status.jobs.cloudflare.auto && <span className="sup-pill info">خودکار</span>}
        </>}
      >
        {renderRemoteJob("cloudflare", {
          subscriptionNote: "Worker «soltani» را مستقیم از همین برنامه منتشر می‌کند؛ بدون GitHub",
          siteUrl: WORKER_URL,
          siteLabel: "باز کردن Worker",
          manualLabel: "انتشار همین حالا",
          remoteLabel: "",
          remoteCheck: false,
          extra: (
            <div className="sup-cf">
              <Field label="شناسهٔ حساب Cloudflare" hint="Dashboard → Workers & Pages → Account ID">
                <input
                  className="input ltr"
                  value={cfAccount}
                  placeholder="32 کاراکتر"
                  spellCheck={false}
                  onChange={(e) => setCfAccount(e.target.value)}
                />
              </Field>
              <Field
                label="توکن API"
                hint={cfHasToken ? "توکن ذخیره شده است؛ برای تغییر، مقدار جدید وارد کنید" : "توکن با دسترسی Workers Scripts: Edit و Workers Assets: Edit"}
              >
                <input
                  className="input ltr"
                  type="password"
                  autoComplete="off"
                  value={cfToken}
                  placeholder={cfHasToken ? "••••••••" : ""}
                  onChange={(e) => setCfToken(e.target.value)}
                />
              </Field>
              <div className="sup-actions">
                <button type="button" className="btn btn-primary" onClick={() => void saveCloudflareCredentials()}>
                  <ShieldCheck size={14} /> ذخیرهٔ مشخصات
                </button>
                <button type="button" className="btn" disabled={cfChecking} onClick={() => void checkWorkerNow()}>
                  <ExternalLink size={14} /> {cfChecking ? "در حال بررسی…" : "بررسی آدرس"}
                </button>
                {cfHasToken && (
                  <button type="button" className="btn" onClick={() => void clearCloudflareToken()}>
                    حذف توکن
                  </button>
                )}
              </div>
              <p className="sup-note">
                توکن فقط در Credential Manager ویندوز ذخیره می‌شود و هرگز در تنظیمات یا فایل‌ها نوشته نمی‌شود.
              </p>
            </div>
          ),
        })}
      </Collapsible>

      <Notice kind="info" title="پیش‌نیاز">
        <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
          <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            برای GitHub Pages، GitHub CLI (gh) باید نصب و با «gh auth login» وارد شده باشد. برای Cloudflare فقط توکن API و شناسهٔ حساب لازم است؛ هیچ‌کدام به GitHub Secrets نیاز ندارند.
          </span>
        </div>
      </Notice>
    </div>
  );
}
