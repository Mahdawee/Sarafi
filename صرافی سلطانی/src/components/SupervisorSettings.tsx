import { useEffect, useState, useSyncExternalStore } from "react";
import { FolderOpen, Play, RefreshCw, ShieldCheck, Square } from "lucide-react";
import { Field, Notice, useToast } from "./ui";
import { MIN_PASSPHRASE_LENGTH } from "../lib/supervisor";
import {
  getSupervisorConfig, getSupervisorLast, getSupervisorStatus, isSupervisorSupported,
  publishSupervisorOnce, saveSupervisorConfig, startSupervisor, stopSupervisor,
  subscribeSupervisor, PUBLISH_INTERVAL_MS,
} from "../lib/supervisorPublisher";

/** تب «ناظران» در تنظیمات: پوشهٔ سایت، رمز ناظر، روشن/خاموش و وضعیت آخرین ارسال. */
export function SupervisorTab() {
  const toast = useToast();
  const supported = isSupervisorSupported();
  const status = useSyncExternalStore(subscribeSupervisor, getSupervisorStatus, getSupervisorStatus);
  const [cfg, setCfg] = useState(getSupervisorConfig);
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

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

  function start() {
    if (pass !== pass2) { toast.push("دو رمز یکسان نیستند", "error"); return; }
    const res = startSupervisor(pass);
    if (!res.ok) { toast.push(res.message, "error"); return; }
    setPass(""); setPass2("");
    setCfg(getSupervisorConfig());
    toast.push(res.message);
  }

  function stop() {
    stopSupervisor();
    setCfg(getSupervisorConfig());
    toast.push("ارسال خودکار متوقف شد");
  }

  async function sendNow() {
    setBusy(true);
    const r = await publishSupervisorOnce();
    setBusy(false);
    toast.push(r.message, r.ok ? "success" : "error");
  }

  const last = status.last ?? getSupervisorLast();
  const secondsLeft = status.next ? Math.max(0, Math.round((new Date(status.next).getTime() - now) / 1000)) : null;
  const mm = secondsLeft !== null ? Math.floor(secondsLeft / 60) : 0;
  const ss = secondsLeft !== null ? String(secondsLeft % 60).padStart(2, "0") : "";

  if (!supported) {
    return (
      <div className="card">
        <div className="card-head"><div><h3>سایت ناظران</h3><div className="sub">ارسال بیلانس برای ناظران</div></div></div>
        <Notice kind="info" title="فقط در نسخهٔ دسکتاپ">
          این قابلیت فقط در نسخهٔ دسکتاپ کار می‌کند. در اندروید یا مرورگر در دسترس نیست.
        </Notice>
      </div>
    );
  }

  return (
    <>
      <div className="card">
        <div className="card-head">
          <div><h3>وضعیت ارسال</h3><div className="sub">هر ۵ دقیقه، تا وقتی برنامه باز است</div></div>
          <span className={`chip ${status.running ? "green" : "gray"}`}>{status.running ? "فعال" : "خاموش"}</span>
        </div>
        <div className="grid-3" style={{ gap: 12 }}>
          <div><div className="sub">آخرین ارسال</div><div>{last ? new Date(last.at).toLocaleString("fa-AF") : "هنوز ارسال نشده"}</div></div>
          <div><div className="sub">نتیجه</div><div>{last ? (last.ok ? "موفق" : "ناموفق") : "—"}{last?.message ? ` · ${last.message}` : ""}</div></div>
          <div><div className="sub">ارسال بعدی</div><div className="ltr">{status.running && secondsLeft !== null ? `${mm}:${ss}` : "—"}</div></div>
        </div>
        {last && !last.ok && <div style={{ marginTop: 10 }}><Notice kind="danger" title="ارسال ناموفق بود">{last.message}</Notice></div>}
      </div>

      <div className="card">
        <div className="card-head"><div><h3>پوشهٔ سایت</h3><div className="sub">پوشه‌ای که فایل‌های سایت ناظران در آن است (کنار index.html)</div></div></div>
        <Field label="مسیر پوشه">
          <div style={{ display: "flex", gap: 8 }}>
            <input className="input ltr" readOnly value={cfg.folder} placeholder="هنوز انتخاب نشده" style={{ flex: 1 }} />
            <button className="btn" onClick={pickFolder}><FolderOpen size={14} /> انتخاب پوشه</button>
          </div>
        </Field>
      </div>

      <div className="card">
        <div className="card-head">
          <div><h3>رمز ناظر</h3><div className="sub">همان رمزی که به ناظران می‌دهید. در فایل ذخیره نمی‌شود و با بستن برنامه پاک می‌شود.</div></div>
        </div>
        {status.hasPassphrase ? (
          <Notice kind="ok" title="ارسال خودکار روشن است">رمز در همین نشست وارد شده است.</Notice>
        ) : (
          <>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="رمز ناظر" hint={"حداقل " + MIN_PASSPHRASE_LENGTH + " نویسه"}>
                <input className="input ltr" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
              </Field>
              <Field label="تکرار رمز">
                <input className="input ltr" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
              </Field>
            </div>
            <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn btn-primary" onClick={start} disabled={!cfg.folder || pass.length < MIN_PASSPHRASE_LENGTH}>
                <Play size={14} /> روشن کردن ارسال خودکار
              </button>
            </div>
          </>
        )}
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn" onClick={sendNow} disabled={busy || !cfg.folder || !status.hasPassphrase}>
            <RefreshCw size={14} /> {busy ? "در حال ارسال…" : "ارسال همین حالا"}
          </button>
          {status.hasPassphrase && <button className="btn btn-danger" onClick={stop}><Square size={14} /> توقف</button>}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><div><h3>بعد از ارسال</h3></div></div>
        <Notice kind="info" title="آپلود به هاست با شماست">
          <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
            <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              برنامه فقط فایل‌ها را در پوشهٔ انتخابی می‌نویسد. برای این که ناظران داده‌ی تازه ببینند، همان پوشه را روی هاست آپلود کنید (راهنما: supervisor-site/README.md). هیچ داده‌ای به اینترنت ارسال نمی‌شود.
            </span>
          </div>
        </Notice>
      </div>
    </>
  );
}
