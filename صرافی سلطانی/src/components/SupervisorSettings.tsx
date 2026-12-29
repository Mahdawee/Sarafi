import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink, FolderOpen, Lock, RefreshCw, ShieldCheck, Unlock } from "lucide-react";
import { Field, Notice, useToast } from "./ui";
import { MIN_PASSPHRASE_LENGTH } from "../lib/supervisor";
import { useBackgroundTasks } from "../state/tasks";
import { t } from "../i18n/runtime";
import {
  clearSessionPassphrase, getGithubLast, getSupervisorConfig, SITE_URL, getSupervisorStatus, isSupervisorSupported,
  INTERVAL_OPTIONS_MIN, manualSync, saveSupervisorConfig, setAutoInterval, setSessionPassphrase,
  startAutoSync, stopAutoSync, subscribeSupervisor,
} from "../lib/supervisorPublisher";

/** تب «سایت ناظران» در تنظیمات (فقط دسکتاپ). */
export function SupervisorTab() {
  const toast = useToast();
  const { startTask } = useBackgroundTasks();
  const status = useSyncExternalStore(subscribeSupervisor, getSupervisorStatus, getSupervisorStatus);
  const [cfg, setCfg] = useState(getSupervisorConfig);
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [now, setNow] = useState(Date.now());
  const [diag, setDiag] = useState<string | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);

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

  async function pickFolder() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: false, title: "پوشهٔ سایت ناظران را انتخاب کنید" });
      if (typeof picked !== "string") return;
      setCfg(saveSupervisorConfig({ folder: picked }));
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
    setCfg(getSupervisorConfig());
    toast.push("رمز از این نشست پاک شد و ارسال خودکار متوقف شد");
  }

  function toggleAuto(on: boolean) {
    if (on) {
      const res = startAutoSync();
      if (!res.ok) { toast.push(res.message, "error"); return; }
      toast.push(res.message);
    } else {
      stopAutoSync();
      toast.push("ارسال خودکار متوقف شد");
    }
    setCfg(getSupervisorConfig());
  }

  async function syncNow() {
    // اجرا در پس‌زمینه با دکمهٔ لغو؛ اگر کاربر لغو کند، نتیجه‌ای نیست و پیامی نمایش داده نمی‌شود.
    const r = await startTask({
      id: "supervisor-sync",
      title: t("همگام‌سازی سایت ناظران"),
      cancellable: true,
      run: (report, signal) => {
        report({ percent: 10, message: t("ساخت و رمزگذاری داده‌ها…") });
        return manualSync(signal);
      },
    });
    if (r) toast.push(r.message, r.ok ? "success" : "error");
  }

  async function toggleGithub(on: boolean) {
    setCfg(saveSupervisorConfig({ github: on }));
    if (!on) {
      toast.push("ارسال به GitHub خاموش شد");
      return;
    }
    if (cfg.folder && status.hasPassphrase && !status.busy) {
      // روشن شدن گزینه بلافاصله یک ارسال کامل انجام می‌دهد تا سایت فوراً به‌روز شود.
      const r = await manualSync();
      toast.push(r.message, r.ok ? "success" : "error");
    } else {
      toast.push("ارسال به GitHub روشن شد. برای ارسال، پوشهٔ سایت را انتخاب و رمز ناظر را ثبت کنید.");
    }
    setCfg(getSupervisorConfig());
  }

  async function openSite() {
    try {
      await invoke("open_supervisor_site", { url: SITE_URL });
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    }
  }

  async function runDiagnose() {
    setDiagBusy(true);
    try {
      const text = await invoke<string>("supervisor_gh_diagnose");
      setDiag(text);
      toast.push(text.includes("نتیجه: موفق") ? "GitHub CLI درست است" : "مشکل پیدا شد؛ گزارش را ببینید", text.includes("نتیجه: موفق") ? "success" : "error");
    } catch (e: any) {
      setDiag(String(e?.message || e));
    } finally {
      setDiagBusy(false);
    }
  }

  const last = status.last;
  const secondsLeft = status.next ? Math.max(0, Math.round((new Date(status.next).getTime() - now) / 1000)) : null;
  const countdown = secondsLeft !== null && status.autoRunning
    ? `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`
    : "—";
  const canSync = !!cfg.folder && status.hasPassphrase && !status.busy;

  return (
    <>
      <div className="card">
        <div className="card-head">
          <div><h3>وضعیت</h3><div className="sub">آخرین همگام‌سازی و زمان ارسال بعدی</div></div>
          <span className={`chip ${status.autoRunning ? "green" : "gray"}`}>{status.autoRunning ? "ارسال خودکار روشن" : "ارسال خودکار خاموش"}</span>
        </div>
        <div className="grid-3" style={{ gap: 12 }}>
          <div><div className="sub">آخرین همگام‌سازی</div><div>{last ? new Date(last.at).toLocaleString("fa-AF") : "هنوز انجام نشده"}</div></div>
          <div><div className="sub">نتیجه</div><div>{last ? (last.ok ? "موفق" : "ناموفق") : "—"}{last?.message ? ` · ${last.message}` : ""}</div></div>
          <div><div className="sub">همگام‌سازی بعدی خودکار</div><div className="ltr">{countdown}</div></div>
        </div>
        {last && !last.ok && <div style={{ marginTop: 10 }}><Notice kind="danger" title="همگام‌سازی ناموفق بود">{last.message}</Notice></div>}
      </div>

      <div className="card">
        <div className="card-head"><div><h3>پوشهٔ سایت</h3><div className="sub">پوشه‌ای که index.html سایت در آن است؛ داده در همین پوشه نوشته می‌شود</div></div></div>
        <Field label="مسیر پوشه">
          <div style={{ display: "flex", gap: 8 }}>
            <input className="input ltr" readOnly value={cfg.folder} placeholder="هنوز انتخاب نشده" style={{ flex: 1 }} />
            <button className="btn" onClick={pickFolder} disabled={status.busy}><FolderOpen size={14} /> انتخاب پوشه</button>
          </div>
        </Field>
      </div>

      <div className="card">
        <div className="card-head">
          <div><h3>رمز ناظر</h3><div className="sub">همان رمزی که به ناظران می‌دهید. در فایل ذخیره نمی‌شود و با بستن برنامه پاک می‌شود.</div></div>
          {status.hasPassphrase && <span className="chip green">ثبت شده در این نشست</span>}
        </div>
        {!status.hasPassphrase ? (
          <>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="رمز ناظر" hint={"حداقل " + MIN_PASSPHRASE_LENGTH + " نویسه"}>
                <input className="input ltr" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
              </Field>
              <Field label="تکرار رمز">
                <input className="input ltr" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
              </Field>
            </div>
            <div style={{ marginTop: 12 }}>
              <button className="btn btn-primary" onClick={unlock} disabled={pass.length < MIN_PASSPHRASE_LENGTH}>
                <Unlock size={14} /> ثبت رمز برای این نشست
              </button>
            </div>
          </>
        ) : (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-danger" onClick={lock}><Lock size={14} /> پاک کردن رمز از این نشست</button>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-head"><div><h3>همگام‌سازی</h3><div className="sub">هر وقت لازم بود، همین حالا داده‌ی تازه را بنویسید.</div></div></div>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn btn-primary" onClick={syncNow} disabled={!canSync} style={{ minWidth: 220 }}>
            <RefreshCw size={14} /> {status.busy ? "در حال همگام‌سازی…" : "همگام‌سازی همین حالا"}
          </button>
          <label className="check">
            <input
              type="checkbox"
              checked={status.autoRunning}
              disabled={!cfg.folder || !status.hasPassphrase}
              onChange={(e) => toggleAuto(e.target.checked)}
            />
            ارسال خودکار هر
          </label>
          <select
            className="input ltr"
            style={{ width: 120 }}
            value={cfg.intervalMin}
            disabled={status.busy}
            onChange={(e) => { setCfg(setAutoInterval(Number(e.target.value))); toast.push("فاصلهٔ ارسال ذخیره شد"); }}
            aria-label="فاصلهٔ ارسال خودکار"
          >
            {INTERVAL_OPTIONS_MIN.map((m) => (
              <option key={m} value={m}>{m} دقیقه</option>
            ))}
          </select>
        </div>
        {(!cfg.folder || !status.hasPassphrase) && (
          <p className="sub" style={{ marginTop: 8 }}>
            برای همگام‌سازی، اول پوشهٔ سایت را انتخاب کنید و رمز ناظر را برای این نشست ثبت کنید.
          </p>
        )}
      </div>

      <div className="card">
        <div className="card-head"><div><h3>انتشار روی اینترنت</h3><div className="sub">سایت: mahdawee.github.io/Sarafi</div></div></div>
        <label className="check">
          <input
            type="checkbox"
            checked={cfg.github}
            disabled={status.busy}
            onChange={(e) => void toggleGithub(e.target.checked)}
          />
          ارسال خودکار به GitHub Pages (فقط وقتی داده تغییر کرده باشد)
        </label>
        <div className="sub" style={{ marginTop: 8 }}>
          آخرین ارسال به GitHub: {getGithubLast() ? `${new Date(getGithubLast()!.at).toLocaleString("fa-AF")} — ${getGithubLast()!.ok ? "موفق" : "ناموفق"}` : "هنوز انجام نشده"}
        </div>
        {getGithubLast() && !getGithubLast()!.ok && (
          <div style={{ marginTop: 6 }}><Notice kind="danger" title="ارسال به GitHub ناموفق بود">{getGithubLast()!.message}</Notice></div>
        )}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <button className="btn" onClick={runDiagnose} disabled={diagBusy || status.busy}>
            <RefreshCw size={14} /> {diagBusy ? "در حال بررسی…" : "بررسی GitHub CLI"}
          </button>
          <button className="btn" onClick={openSite}>
            <ExternalLink size={14} /> باز کردن سایت ناظران
          </button>
        </div>
        {diag && (
          <pre className="ltr" style={{ marginTop: 10, whiteSpace: "pre-wrap", userSelect: "text", fontSize: 12 }}>{diag}</pre>
        )}
        <Notice kind="info" title="پیش‌نیاز">
          <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
            <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>GitHub CLI (gh) باید روی این کامپیوتر نصب و یک‌بار با «gh auth login» وارد شده باشد. توکن در برنامه ذخیره یا وارد نمی‌شود. اگر این گزینه خاموش باشد، داده فقط در پوشهٔ انتخابی نوشته می‌شود.</span>
          </div>
        </Notice>
      </div>
    </>
  );
}
