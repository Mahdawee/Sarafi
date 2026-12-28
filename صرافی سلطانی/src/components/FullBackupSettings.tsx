import { useEffect, useState } from "react";
import { FolderOpen, ShieldCheck, Loader2, RotateCcw, Cloud, CloudOff, Download } from "lucide-react";
import { isDriveConfigured, getGoogleClientId, saveGoogleClientId, clearGoogleClientId } from "../lib/driveConfig";
import { connectDrive, disconnectDrive, isDriveConnected, ensureBackupFolder, listDriveBackups, type DriveBackupFile } from "../lib/driveSync";
import { BACKUP_MIN_PASSPHRASE } from "../lib/backupCrypto";
import {
  getFullBackupConfig,
  saveFullBackupConfig,
  isFullBackupSupported,
  runFullBackup,
  restoreFullBackupToSql,
  downloadDriveBackupToLocal,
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
  const [cfg, setCfg] = useState(getFullBackupConfig);
  const [pass, setPass] = useState("");
  const [sessionOk, setSessionOk] = useState(hasFullBackupSessionPassphrase());
  const [busy, setBusy] = useState<null | "backup" | "restore">(null);
  const [progress, setProgress] = useState<{ message: string; percent: number } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [restoreFile, setRestoreFile] = useState("");
  const [restorePass, setRestorePass] = useState("");
  const [driveOn, setDriveOn] = useState(false);
  const [driveFiles, setDriveFiles] = useState<DriveBackupFile[] | null>(null);
  const [clientInput, setClientInput] = useState("");
  const [clientSaved, setClientSaved] = useState(isDriveConfigured());

  useEffect(() => {
    setCfg(getFullBackupConfig());
    void isDriveConnected().then(setDriveOn);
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
    try {
      const r = await runFullBackup(passToUse, (message, percent) => setProgress({ message, percent }));
      setNotice({ ok: true, text: `بکاپ رمزشده ذخیره شد: ${r.path}` });
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message ?? String(e) });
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

  function saveClientId() {
    const r = saveGoogleClientId(clientInput);
    setNotice({ ok: r.ok, text: r.message });
    if (r.ok) { setClientSaved(true); setClientInput(""); }
  }

  function removeClientId() {
    clearGoogleClientId();
    setClientSaved(false);
    setDriveOn(false);
    setNotice({ ok: true, text: "شناسهٔ کلاینت حذف شد." });
  }

  async function doConnectDrive() {
    setBusy("backup"); setNotice(null);
    try {
      await connectDrive();
      setDriveOn(true);
      saveFullBackupConfig({ driveUpload: true });
      refresh();
      setNotice({ ok: true, text: "Google Drive وصل شد. بکاپ‌ها از این به بعد در Drive هم ذخیره می‌شوند." });
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message ?? String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function doDisconnectDrive() {
    try {
      await disconnectDrive();
      setDriveOn(false);
      setDriveFiles(null);
      saveFullBackupConfig({ driveUpload: false });
      refresh();
      setNotice({ ok: true, text: "اتصال Google Drive از این کامپیوتر حذف شد. فایل‌های داخل Drive دست‌نخورده ماندند." });
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message ?? String(e) });
    }
  }

  async function loadDriveList() {
    setBusy("backup"); setNotice(null);
    try {
      const folder = await ensureBackupFolder();
      setDriveFiles(await listDriveBackups(folder));
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message ?? String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function restoreFromDrive(f: DriveBackupFile) {
    if (restorePass.length < BACKUP_MIN_PASSPHRASE) { setNotice({ ok: false, text: "رمز همین بکاپ را در کادر بازیابی وارد کنید." }); return; }
    const { save } = await import("@tauri-apps/plugin-dialog");
    const localBk = await save({ defaultPath: f.name, filters: [{ name: "بکاپ رمزشده", extensions: ["sbk"] }] });
    if (!localBk) return;
    const outSql = await save({ defaultPath: "sarafi-restored.sql", filters: [{ name: "SQL", extensions: ["sql"] }] });
    if (!outSql) return;
    setBusy("restore"); setNotice(null);
    try {
      await downloadDriveBackupToLocal(f.id, localBk);
      const r = await restoreFullBackupToSql(localBk, restorePass, outSql);
      setNotice({ ok: true, text: `از Drive دانلود و به SQL بازیابی شد (${r.chunks} تکه): ${outSql}. فایل SQL ساده است؛ بعد از وارد کردن حذفش کنید.` });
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

        {(
          <>
            <hr style={{ margin: "16px 0", opacity: 0.3 }} />
            <h4 style={{ margin: "0 0 8px" }}>Google Drive</h4>
            <p className="muted-note" style={{ marginTop: 0 }}>
              بکاپ رمزشده در پوشهٔ Sarafi-Backups داخل Drive خودتان ذخیره می‌شود. برنامه فقط به فایل‌های خودش دسترسی دارد.
            </p>
            <div className="grid" style={{ gap: 8 }}>
              <div className="muted-note">
                <strong>مرحلهٔ ۱ — شناسهٔ کلاینت:</strong> {clientSaved ? `ثبت شده (${getGoogleClientId().slice(0, 12)}…)` : "هنوز ثبت نشده"}
              </div>
              {!clientSaved ? (
                <>
                  <label>شناسهٔ کلاینت Google (پایان‌یافته به apps.googleusercontent.com)
                    <input type="text" dir="ltr" value={clientInput} onChange={(e) => setClientInput(e.target.value)} placeholder="123456789-abc.apps.googleusercontent.com" />
                  </label>
                  <button className="btn" disabled={!!busy || !clientInput.trim()} onClick={saveClientId}>ذخیرهٔ شناسه</button>
                  <p className="muted-note" style={{ margin: 0 }}>
                    راهنمای ساخت این شناسه در فایل deploy/drive/SETUP-GOOGLE.md داخل پوشهٔ برنامه است. فقط شناسهٔ کلاینت را وارد کنید؛ کلید مخفی (Client secret) را هرگز وارد نکنید.
                  </p>
                </>
              ) : (
                <button className="btn" disabled={!!busy || driveOn} onClick={removeClientId}>حذف شناسه (برای تغییر)</button>
              )}
              <div className="muted-note"><strong>مرحلهٔ ۲ — ورود به حساب Google مشتری:</strong> {driveOn ? "وصل است" : "هنوز وصل نشده"}</div>
              {!driveOn ? (
                <button className="btn btn-primary" disabled={!!busy || !clientSaved} onClick={doConnectDrive}>
                  {busy === "backup" ? <Loader2 className="spin" size={16} /> : <Cloud size={16} />} اتصال به Google Drive
                </button>
              ) : (
                <>
                  <label className="row" style={{ gap: 8 }}>
                    <input type="checkbox" checked={cfg.driveUpload} disabled={!!busy} onChange={(e) => { saveFullBackupConfig({ driveUpload: e.target.checked }); refresh(); }} />
                    بعد از هر بکاپ، نسخه‌ای در Drive هم ذخیره شود
                  </label>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <button className="btn" disabled={!!busy} onClick={loadDriveList}><Download size={16} /> فهرست بکاپ‌های Drive</button>
                    <button className="btn" disabled={!!busy} onClick={doDisconnectDrive}><CloudOff size={16} /> قطع اتصال از این کامپیوتر</button>
                  </div>
                  <div className="muted-note"><strong>مرحلهٔ ۳ — تست:</strong> «بکاپ الان» را بزنید؛ اگر همه‌چیز درست باشد، فایل در Drive ظاهر می‌شود.</div>
                </>
              )}
              {driveFiles && driveFiles.length === 0 && <div className="muted-note">هنوز بکاپی در Drive نیست.</div>}
              {driveFiles?.map((f) => (
                <div key={f.id} className="row" style={{ gap: 8, justifyContent: "space-between" }}>
                  <span className="muted-note">{f.name} — {(f.size / 1048576).toFixed(1)} MB</span>
                  <button className="btn" disabled={!!busy} onClick={() => restoreFromDrive(f)}>بازیابی از این نسخه</button>
                </div>
              ))}
            </div>
          </>
        )}

        <hr style={{ margin: "16px 0", opacity: 0.3 }} />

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

        {notice && (
          <p className={notice.ok ? "muted-note" : "error-note"} style={{ marginTop: 12 }}>{notice.text}</p>
        )}
      </div>
    </div>
  );
}
