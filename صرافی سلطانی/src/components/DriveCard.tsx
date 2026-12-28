import { useEffect, useState } from "react";
import { CheckCircle2, Circle, AlertTriangle, Cloud, ExternalLink, LogIn, RefreshCw, Unplug, KeyRound, Loader2 } from "lucide-react";
import {
  isDriveConfigured, saveGoogleClientId, clearGoogleClientId,
  getSavedDriveAccount, saveDriveAccount, getNeedsReconnect, setNeedsReconnect,
} from "../lib/driveConfig";
import { saveFullBackupConfig, getFullBackupConfig } from "../lib/fullBackup";
import {
  connectDrive, disconnectDrive, isDriveConnected, fetchDriveAccount,
  hasClientSecret, saveClientSecret, clearClientSecret,
} from "../lib/driveSync";
import { isTauri } from "../db/database";

const CONSOLE_URL = "https://console.cloud.google.com/cloud-resource-manager";
const CREDENTIALS_URL = "https://console.cloud.google.com/apis/credentials";
const DRIVE_SEARCH_URL = "https://drive.google.com/drive/search?q=Sarafi-Backups";

async function openExternal(url: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("drive_open_url", { url });
}

/**
 * کارت وضعیت Google Drive: مراحل، وضعیت حساب، آخرین آپلود، و دکمه‌های اقدام.
 * توکن‌ها اینجا نمایش داده نمی‌شوند؛ فقط ایمیل حساب و وضعیت.
 */
export function DriveCard({ onConnectionChange }: { onConnectionChange: (connected: boolean) => void }) {
  const [configured, setConfigured] = useState(isDriveConfigured());
  const [connected, setConnected] = useState(false);
  const [needsReconnect, setNeeds] = useState(getNeedsReconnect());
  const [account, setAccount] = useState(getSavedDriveAccount());
  const [cfg, setCfg] = useState(getFullBackupConfig());
  const [clientInput, setClientInput] = useState("");
  const [secretInput, setSecretInput] = useState("");
  const [secretSaved, setSecretSaved] = useState(false);
  const [editingSecret, setEditingSecret] = useState(false);
  const [busy, setBusy] = useState<null | "connect" | "check" | "disconnect">(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  function sync() {
    setConfigured(isDriveConfigured());
    setNeeds(getNeedsReconnect());
    setAccount(getSavedDriveAccount());
    setCfg(getFullBackupConfig());
  }

  useEffect(() => {
    let alive = true;
    void isDriveConnected().then((c) => {
      if (!alive) return;
      setConnected(c);
      onConnectionChange(c);
    });
    void hasClientSecret().then((h) => { if (alive) setSecretSaved(h); });
    sync();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ready = connected && !needsReconnect;
  const step1 = configured;
  const step2 = ready;
  const step3 = !!cfg.driveLastAt && !cfg.driveLastError;

  function saveClient() {
    const r = saveGoogleClientId(clientInput);
    setNotice({ ok: r.ok, text: r.message });
    if (r.ok) { setClientInput(""); sync(); }
  }

  async function saveSecret() {
    try {
      await saveClientSecret(secretInput);
      setSecretInput("");
      setSecretSaved(true);
      setNotice({ ok: true, text: "کلید مخفی روی این کامپیوتر ذخیره شد. حالا دوباره وارد شوید." });
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  async function removeSecret() {
    try {
      await clearClientSecret();
      setSecretSaved(false);
      setNotice({ ok: true, text: "کلید مخفی حذف شد." });
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  async function changeClient() {
    setBusy("disconnect"); setNotice(null);
    try {
      // توکن قبلی متعلق به کلاینت قبلی است؛ اگر وصل بود، ابتدا قطعش می‌کنیم.
      if (connected) {
        try { await disconnectDrive(); } catch { /* اگر Google در دسترس نبود، توکن محلی هم پاک می‌شود */ }
      }
      clearGoogleClientId();
      setConnected(false);
      onConnectionChange(false);
      saveFullBackupConfig({ driveUpload: false });
      setEditingSecret(false);
      sync();
      setNotice({ ok: true, text: "شناسهٔ قبلی حذف شد. شناسهٔ جدید را وارد کنید. اگر کلاینت جدید است، کلید مخفی قبلی را هم عوض کنید." });
    } finally {
      setBusy(null);
    }
  }

  async function saveSecretAndClose() {
    await saveSecret();
    setEditingSecret(false);
  }

  async function signIn() {
    setBusy("connect"); setNotice(null);
    try {
      await connectDrive();
      setConnected(true);
      onConnectionChange(true);
      saveFullBackupConfig({ driveUpload: true, driveLastError: null });
      sync();
      setNotice({ ok: true, text: "ورود به Google Drive انجام شد. از این به بعد بکاپ‌ها در Drive هم ذخیره می‌شوند." });
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message ?? String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function checkConnection() {
    setBusy("check"); setNotice(null);
    try {
      const acc = await fetchDriveAccount();
      saveDriveAccount(acc);
      setNeedsReconnect(false);
      sync();
      setNotice({ ok: true, text: "اتصال سالم است و حساب تأیید شد." });
    } catch (e: any) {
      if (e?.needsReconnect) setNeedsReconnect(true);
      sync();
      setNotice({ ok: false, text: e?.message ?? String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function signOut() {
    setBusy("disconnect"); setNotice(null);
    try {
      await disconnectDrive();
      setConnected(false);
      onConnectionChange(false);
      saveFullBackupConfig({ driveUpload: false });
      sync();
      setNotice({ ok: true, text: "اتصال Google Drive قطع شد و توکن در Google لغو شد. فایل‌های داخل Drive حذف نشدند." });
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message ?? String(e) });
    } finally {
      setBusy(null);
    }
  }

  if (!isTauri()) return null;

  const badge = !configured
    ? { cls: "warn", text: "نیاز به تنظیم" }
    : needsReconnect
      ? { cls: "danger", text: "نیاز به ورود دوباره" }
      : ready
        ? { cls: "ok", text: "متصل" }
        : { cls: "muted", text: "وصل نشده" };

  const Step = ({ done, label }: { done: boolean; label: string }) => (
    <div className="row" style={{ gap: 6, alignItems: "center" }}>
      {done ? <CheckCircle2 size={16} color="var(--success, #16a34a)" /> : <Circle size={16} opacity={0.5} />}
      <span style={{ opacity: done ? 1 : 0.75 }}>{label}</span>
    </div>
  );

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="card-head">
        <div>
          <h3><Cloud size={18} style={{ verticalAlign: "-3px" }} /> Google Drive</h3>
          <div className="sub">بکاپ رمزشده در پوشهٔ Sarafi-Backups داخل Drive خود شما</div>
        </div>
        <span className={`badge badge-${badge.cls}`} aria-live="polite">{badge.text}</span>
      </div>
      <div className="card-body">
        <div className="grid" style={{ gap: 6, marginBottom: 12 }}>
          <Step done={step1} label="۱. شناسهٔ کلاینت Google ثبت شده" />
          <Step done={step2} label="۲. ورود به حساب Google انجام شده" />
          <Step done={step3} label="۳. اولین بکاپ در Drive ذخیره شده" />
        </div>

        {ready && account && (
          <div className="muted-note" style={{ marginBottom: 10 }}>
            حساب متصل: <strong>{account.name || "—"}</strong> — <span dir="ltr">{account.email || "ایمیل نامشخص"}</span>
          </div>
        )}
        {cfg.driveLastAt && (
          <div className="muted-note" style={{ marginBottom: 10 }}>
            آخرین آپلود موفق: {new Date(cfg.driveLastAt).toLocaleString("fa-IR")}
          </div>
        )}
        {cfg.driveLastError && (
          <p className="error-note" style={{ marginBottom: 10 }}><AlertTriangle size={14} /> آخرین خطای Drive: {cfg.driveLastError}</p>
        )}
        {needsReconnect && (
          <p className="error-note" style={{ marginBottom: 10 }}>
            اجازهٔ Google منقضی یا لغو شده است. دوباره وارد شوید تا بکاپ‌ها ادامه پیدا کنند. داده‌های محلی تغییری نکرده‌اند.
          </p>
        )}

        {!configured && (
          <div className="grid" style={{ gap: 8 }}>
            <p className="muted-note" style={{ margin: 0 }}>
              اگر قبلاً پروژه یا کلاینت ساخته‌اید، همان‌ها را انتخاب کنید و دوباره نسازید. فقط اگر چیزی وجود ندارد، یک پروژه و یک کلاینت از نوع «Desktop app» بسازید. کلید مخفی را هرگز در چت وارد نکنید.
            </p>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <button className="btn" disabled={!!busy} onClick={() => openExternal(CONSOLE_URL)}><ExternalLink size={16} /> ۱) انتخاب پروژهٔ موجود (یا ساخت در صورت نبودن)</button>
              <button className="btn" disabled={!!busy} onClick={() => openExternal(CREDENTIALS_URL)}><ExternalLink size={16} /> ۲) انتخاب کلاینت Desktop موجود (یا ساخت در صورت نبودن)</button>
            </div>
            <label>شناسهٔ کلاینت (پایان‌یافته به apps.googleusercontent.com)
              <input type="text" dir="ltr" value={clientInput} onChange={(e) => setClientInput(e.target.value)} placeholder="123456789-abc.apps.googleusercontent.com" />
            </label>
            <div><button className="btn btn-primary" disabled={!!busy || !clientInput.trim()} onClick={saveClient}><KeyRound size={16} /> ذخیرهٔ شناسه</button></div>
            <p className="muted-note" style={{ margin: 0 }}>راهنمای کامل: deploy/drive/SETUP-GOOGLE.md</p>
          </div>
        )}

        {configured && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <p className="muted-note" style={{ margin: 0 }}>
              {secretSaved
                ? "کلید مخفی کلاینت روی این کامپیوتر ذخیره شده است."
                : "اگر Google هنگام ورود خطای «client_secret is missing» داد، کلید مخفی کلاینت را اینجا وارد کنید. فقط روی همین کامپیوتر ذخیره می‌شود و هرگز در چت یا فایل‌ها نوشته نمی‌شود."}
            </p>
            {(!secretSaved || editingSecret) && (
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <input type="password" dir="ltr" value={secretInput} onChange={(e) => setSecretInput(e.target.value)} placeholder="Client secret" />
                <button className="btn" disabled={!!busy || !secretInput.trim()} onClick={saveSecretAndClose}><KeyRound size={16} /> ذخیرهٔ کلید مخفی</button>
                {editingSecret && <button className="btn" onClick={() => { setEditingSecret(false); setSecretInput(""); }}>انصراف</button>}
              </div>
            )}
            {secretSaved && !editingSecret && (
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button className="btn" disabled={!!busy} onClick={() => setEditingSecret(true)}><KeyRound size={16} /> تغییر کلید مخفی</button>
                <button className="btn" disabled={!!busy} onClick={removeSecret}>حذف کلید مخفی</button>
              </div>
            )}
          </div>
        )}

        {configured && !ready && (
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary" disabled={!!busy} onClick={signIn}>
              {busy === "connect" ? <Loader2 className="spin" size={16} /> : <LogIn size={16} />}
              {needsReconnect ? " ورود دوباره به Google" : " ورود به حساب Google"}
            </button>
            <button className="btn" disabled={!!busy} onClick={changeClient}>تغییر شناسهٔ کلاینت</button>
          </div>
        )}

        {ready && (
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button className="btn" disabled={!!busy} onClick={signIn}>
              {busy === "connect" ? <Loader2 className="spin" size={16} /> : <LogIn size={16} />} ورود دوباره (تغییر حساب)
            </button>
            <button className="btn" disabled={!!busy} onClick={changeClient}>تغییر شناسهٔ کلاینت</button>
            <button className="btn" disabled={!!busy} onClick={checkConnection}>
              {busy === "check" ? <Loader2 className="spin" size={16} /> : <RefreshCw size={16} />} بررسی اتصال
            </button>
            <button className="btn" disabled={!!busy} onClick={() => openExternal(DRIVE_SEARCH_URL)}><ExternalLink size={16} /> باز کردن پوشهٔ بکاپ در Drive</button>
            <button className="btn" disabled={!!busy} onClick={signOut}>
              {busy === "disconnect" ? <Loader2 className="spin" size={16} /> : <Unplug size={16} />} قطع اتصال
            </button>
          </div>
        )}

        {ready && (
          <div className="grid" style={{ gap: 8, marginTop: 12 }}>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={cfg.driveUpload} disabled={!!busy} onChange={(e) => { saveFullBackupConfig({ driveUpload: e.target.checked }); sync(); }} />
              بعد از هر بکاپ، نسخه‌ای هم در Drive ذخیره شود
            </label>
            <div className="muted-note">مرحلهٔ ۳: دکمهٔ «بکاپ الان» را بزنید. اگر همه‌چیز درست باشد، فایل در Drive ظاهر می‌شود.</div>
          </div>
        )}

        {notice && <p className={notice.ok ? "muted-note" : "error-note"} style={{ marginTop: 12 }}>{notice.text}</p>}
      </div>
    </div>
  );
}

