import { useEffect, useState } from "react";
import { FolderOpen, ShieldCheck, Loader2, RotateCcw } from "lucide-react";
import { DriveCard } from "./DriveCard";
import { OneClickRestore } from "./OneClickRestore";
import { BACKUP_MIN_PASSPHRASE } from "../lib/backupCrypto";
import { useBackgroundTasks } from "../state/tasks";
import {
  getFullBackupConfig,
  saveFullBackupConfig,
  isFullBackupSupported,
  runFullBackup,
  restoreFullBackupToSql,
  setFullBackupSessionPassphrase,
  clearFullBackupSessionPassphrase,
  hasFullBackupSessionPassphrase,
  getFullBackupSessionPassphrase,
  startFullAutoBackup,
  stopFullAutoBackup,
  BACKUP_RETENTION,
  BACKUP_AUTO_INTERVAL_MS,
} from "../lib/fullBackup";

/**
 * بخش «بکاپ رمزشده» در تنظیمات (فقط نسخهٔ نصبی دسکتاپ).
 * رمز فقط در حافظهٔ همین نشست است؛ با بستن برنامه باید دوباره وارد شود.
 */
export function FullBackupSettings() {
  const { startTask } = useBackgroundTasks();
  const [cfg, setCfg] = useState(getFullBackupConfig);
  const [pass, setPass] = useState("");
  const [sessionOk, setSessionOk] = useState(hasFullBackupSessionPassphrase());
  const [busy, setBusy] = useState<null | "backup" | "restore">(null);
  const [progress, setProgress] = useState<{ message: string; percent: number } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [restoreFile, setRestoreFile] = useState("");
  const [restorePass, setRestorePass] = useState("");
  const [driveOn, setDriveOn] = useState(false);

  useEffect(() => {
    setCfg(getFullBackupConfig());
  }, []);

  if (!isFullBackupSupported()) return null;

  const refresh = () => setCfg(getFullBackupConfig());

  async function pickFolder() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true, multiple: false, title: "پوشهٔ بکاپ رمزشده" });
    if (typeof dir === "string" && dir) {
      saveFullBackupConfig({ folder: dir });
      refresh();
    }
  }

  function registerSession(): boolean {
    const r = setFullBackupSessionPassphrase(pass);
    if (!r.ok) { setNotice({ ok: false, text: r.message }); return false; }
    setSessionOk(true);
    return true;
  }

  function toggleAuto(on: boolean) {
    if (on) {
      if (!cfg.folder) { setNotice({ ok: false, text: "ابتدا پوشهٔ بکاپ را انتخاب کنید." }); return; }
      if (!hasFullBackupSessionPassphrase() && !registerSession()) return;
      saveFullBackupConfig({ autoEnabled: true });
      startFullAutoBackup();
      setNotice({ ok: true, text: `بکاپ خودکار روشن شد (هر ۲۴ ساعت، ${BACKUP_RETENTION} نسخهٔ آخر نگه داشته می‌شود).` });
    } else {
      saveFullBackupConfig({ autoEnabled: false });
      stopFullAutoBackup();
      setNotice({ ok: true, text: "بکاپ خودکار خاموش شد." });
    }
    refresh();
  }

  async function backupNow() {
    if (!cfg.folder) { setNotice({ ok: false, text: "ابتدا پوشهٔ بکاپ را انتخاب کنید." }); return; }
    // رمز وارد شده در کادر اولویت دارد؛ اگر خالی باشد، رمز ثبت‌شدهٔ همین نشست استفاده می‌شود.
    const passToUse = pass || getFullBackupSessionPassphrase() || "";
    if (!passToUse) { setNotice({ ok: false, text: "رمز بکاپ را وارد و ثبت کنید." }); return; }
    setBusy("backup"); setNotice(null);
    // بکاپ در نوار کارهای پس‌زمینه اجرا می‌شود: با رفتن به صفحهٔ دیگر متوقف نمی‌شود و قابل لغو است.
    let failure = "";
    try {
      const r = await startTask({
        id: "full-backup-now",
        title: "بکاپ رمزشده",
        cancellable: true,
        run: async (report, signal) => {
          try {
            return await runFullBackup(passToUse, (message, percent) => {
              setProgress({ message, percent });
              report({ percent, message });
            }, signal);
          } catch (e: any) {
            failure = e?.name === "AbortError" ? "بکاپ توسط کاربر لغو شد" : (e?.message ?? String(e));
            throw e;
          }
        },
      });
      if (r) setNotice({ ok: true, text: `بکاپ رمزشده ذخیره شد: ${r.path}` });
      else setNotice({ ok: false, text: failure || "بکاپ انجام نشد" });
    } finally {
      setBusy(null); setProgress(null); refresh();
    }
  }

  async function pickRestoreFile() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const f = await open({ multiple: false, filters: [{ name: "بکاپ رمزشده", extensions: ["sbk"] }] });
    if (typeof f === "string") setRestoreFile(f);
  }

  async function restoreNow() {
    if (!restoreFile) { setNotice({ ok: false, text: "فایل بکاپ را انتخاب کنید." }); return; }
    if (restorePass.length < BACKUP_MIN_PASSPHRASE) { setNotice({ ok: false, text: "رمز بکاپ را وارد کنید." }); return; }
    const { save } = await import("@tauri-apps/plugin-dialog");
    const out = await save({
      defaultPath: "sarafi-restored.sql",
      filters: [{ name: "SQL", extensions: ["sql"] }],
    });
    if (!out) return;
    setBusy("restore"); setNotice(null);
    try {
      const r = await restoreFullBackupToSql(restoreFile, restorePass, out);
      setNotice({
        ok: true,
        text: `فایل SQL بازیابی شد (${r.chunks} تکه): ${out}. این فایل داده‌های مشتری را به‌صورت ساده دارد؛ بعد از وارد کردنش در بخش بازیابی برنامه، آن را حذف کنید.`,
      });
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message ?? String(e) });
    } finally {
      setBusy(null);
    }
  }


  const due = cfg.lastAt ? new Date(Date.parse(cfg.lastAt) + BACKUP_AUTO_INTERVAL_MS).toLocaleString("fa-IR") : "—";

  return (
    <div className="card">
      <div className="card-head">
        <div><h3>بکاپ رمزشده (دستی و خودکار)</h3><div className="sub">فایل رمزشده با رمز شما؛ بدون رمز قابل خواندن نیست</div></div>
      </div>
      <div className="card-body">
        <p className="muted-note" style={{ marginTop: 0 }}>
          هر بکاپ کل دیتابیس را رمزنگاری می‌کند (AES-GCM با کلید PBKDF2) و در پوشهٔ انتخابی می‌گذارد.
          رمز در فایل ذخیره نمی‌شود. اگر رمز را گم کنید، بکاپ قابل بازیابی نیست.
        </p>

        <div className="grid" style={{ gap: 8 }}>
          <div><strong>پوشهٔ بکاپ:</strong> <span className="muted-note">{cfg.folder || "انتخاب نشده"}</span></div>
          <button className="btn" disabled={!!busy} onClick={pickFolder}><FolderOpen size={16} /> انتخاب پوشه</button>

          <label>رمز بکاپ (حداقل {BACKUP_MIN_PASSPHRASE} نویسه)
            <input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} disabled={!!busy} />
          </label>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button className="btn" disabled={!!busy || pass.length < BACKUP_MIN_PASSPHRASE} onClick={registerSession}>
              <ShieldCheck size={16} /> ثبت رمز برای این نشست
            </button>
            {sessionOk && <button className="btn" onClick={() => { clearFullBackupSessionPassphrase(); setSessionOk(false); }}>پاک کردن رمز از این نشست</button>}
          </div>

          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={cfg.autoEnabled} disabled={!!busy} onChange={(e) => toggleAuto(e.target.checked)} />
            بکاپ خودکار (هر ۲۴ ساعت، {BACKUP_RETENTION} نسخهٔ آخر)
          </label>
          <div className="muted-note">آخرین بکاپ: {cfg.lastAt ? new Date(cfg.lastAt).toLocaleString("fa-IR") : "هنوز نه"} — {cfg.lastMessage || ""}</div>
          <div className="muted-note">بکاپ بعدی خودکار (تقریبی): {due}</div>

          <button className="btn btn-primary" disabled={!!busy} onClick={backupNow}>
            {busy === "backup" ? <Loader2 className="spin" size={16} /> : null} بکاپ الان
          </button>
          {busy === "backup" && progress && (
            <div>
              <div className="progress-meta"><span>{progress.message}</span><span>{progress.percent}٪</span></div>
              <div className="progress"><i style={{ width: `${Math.max(2, progress.percent)}%` }} /></div>
            </div>
          )}
        </div>

        <hr style={{ margin: "16px 0", opacity: 0.3 }} />

        <hr style={{ margin: "16px 0", opacity: 0.3 }} />
        <DriveCard onConnectionChange={setDriveOn} />
        <OneClickRestore />

        <details style={{ marginTop: 12 }}>
          <summary style={{ cursor: "pointer" }}>ابزار پیشرفته: فقط تولید فایل SQL از بکاپ</summary>
          <div style={{ marginTop: 12 }}>
        <h4 style={{ margin: "0 0 8px" }}>بازیابی از بکاپ رمزشده</h4>
        <div className="grid" style={{ gap: 8 }}>
          <button className="btn" disabled={!!busy} onClick={pickRestoreFile}><FolderOpen size={16} /> انتخاب فایل .sbk</button>
          {restoreFile && <div className="muted-note">{restoreFile}</div>}
          <label>رمز همین بکاپ
            <input type="password" autoComplete="off" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} disabled={!!busy} />
          </label>
          <button className="btn" disabled={!!busy} onClick={restoreNow}>
            {busy === "restore" ? <Loader2 className="spin" size={16} /> : <RotateCcw size={16} />} بازیابی به فایل SQL
          </button>
        </div>

          </div>
        </details>

        {notice && (
          <p className={notice.ok ? "muted-note" : "error-note"} style={{ marginTop: 12 }}>{notice.text}</p>
        )}
      </div>
    </div>
  );
}
