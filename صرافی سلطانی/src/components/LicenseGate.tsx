import { useEffect, useState } from "react";
import { Copy, KeyRound, ShieldCheck } from "lucide-react";
import {
  clearLicenseText,
  clearOwnerActivation,
  currentDeviceCode,
  makeOwnerActivation,
  ownerCodeMatches,
  ownerStoredPayload,
  saveLicenseText,
  saveOwnerActivation,
  storedLicenseText,
  verifyLicense,
  type LicensePayload,
} from "../license/license";
import { quotaStatus, type QuotaStatus } from "../license/quota";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../db/database";
import { deviceSeedId } from "../license/license";

/**
 * دروازهٔ لایسنس — نسخهٔ رایگان:
 *
 * برنامه بدون لایسنس هم باز می‌شود و فقط سقف‌های نسخهٔ رایگان (۵ مشتری،
 * ۵۰ حوالهٔ ارسالی/دریافتی، ۵۰ سند ژورنال، ۵۰ انتقال، ۵۰ چک) اعمال می‌شود.
 * فعال‌سازی لایسنس از «تنظیمات → سیستم → لایسنس برنامه» انجام می‌شود و با
 * لایسنس معتبر همهٔ سقف‌ها برداشته می‌شود.
 *
 * سخت‌سازی: در نسخهٔ دسکتاپ/موبایل گیت نهایی در لایهٔ Rust (db_gate.rs)
 * اعمال می‌شود و دسترسی مستقیم SQL از وب‌ویو بسته شده است.
 */
export function LicenseGate({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

/** کارت اطلاعات، سقف‌ها و فعال‌سازی لایسنس در صفحهٔ تنظیمات. */
export function LicenseInfoCard() {
  const [device, setDevice] = useState("");
  const [payload, setPayload] = useState<LicensePayload | null>(null);
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [quota, setQuota] = useState<QuotaStatus[] | null>(null);
  const [changing, setChanging] = useState(false);
  const [desktopMissing, setDesktopMissing] = useState(false);

  async function load() {
    const code = await currentDeviceCode().catch(() => "");
    setDevice(code);
    if (isTauri()) {
      // دسکتاپ: منبع حقیقت همان فایل فعال‌سازی Rust است که گیت سقف هم از آن می‌خواند.
      // اگر فعال‌سازی فقط در localStorage مانده باشد، کارت نباید «فعال» نشان دهد.
      const st = await invoke<any>("activation_status").catch(() => null);
      const licensedHere = !!st?.licensed;
      setPayload(licensedHere
        ? ({ licensee: st.licensee, edition: st.edition, expiresAt: st.expiresAt ?? null } as LicensePayload)
        : null);
      setDesktopMissing(!licensedHere && !!(ownerStoredPayload() || storedLicenseText()));
    } else {
      const owner = ownerStoredPayload();
      const res = owner ? null : await verifyLicense(storedLicenseText() || "", code);
      setPayload(owner || (res?.ok ? res.payload || null : null));
      setDesktopMissing(false);
    }
    setQuota(await quotaStatus().catch(() => null));
  }
  useEffect(() => {
    let alive = true;
    void load().catch(() => { /* کارت بدون اینترنت داده‌ها را بعداً می‌گیرد */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function copy() {
    try { await navigator.clipboard.writeText(device); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }
    catch { /* noop */ }
  }

  async function activate() {
    const raw = String(text || "").trim();
    if (!raw || busy) return;
    setBusy(true);
    setError("");
    try {
      if (await ownerCodeMatches(raw)) {
        if (isTauri()) {
          // در دسکتاپ، فعال‌سازی باید در لایهٔ Rust ذخیره و راستی‌آزمایی شود.
          await invoke("activation_save", { deviceId: deviceSeedId(), ownerInput: raw });
        }
        saveOwnerActivation(makeOwnerActivation());
        setText("");
        setChanging(false);
        await load();
        return;
      }
      const code = device || await currentDeviceCode();
      const res = await verifyLicense(raw, code);
      if (!res.ok || !res.payload) { setError(res.error || "لایسنس معتبر نیست"); return; }
      if (isTauri()) {
        await invoke("activation_save", { deviceId: deviceSeedId(), token: raw });
      }
      saveLicenseText(raw);
      setText("");
      setChanging(false);
      await load();
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }

  const licensed = !!payload;

  return (
    <div className="card">
      <div className="card-head"><h3>لایسنس برنامه</h3><div className="spacer" /><span className={`chip ${licensed ? "green" : "gray"}`}>{licensed ? "فعال" : "نسخهٔ رایگان"}</span></div>
      <div className="card-body">
        <div className="kv">
          <dt>دارنده</dt><dd>{payload?.licensee || "—"}</dd>
          <dt>ویرایش</dt><dd>{payload?.edition || "—"}</dd>
          <dt>انقضا</dt><dd>{payload?.expiresAt ? new Date(payload.expiresAt).toLocaleDateString("fa-AF") : licensed ? "دائمی" : "—"}</dd>
          <dt>کد دستگاه</dt><dd dir="ltr">{device || "…"}</dd>
        </div>

        <div className="license-quota">
          {(quota || []).map((s) => (
            <span key={s.kind} className={`chip ${s.unlimited ? "green" : "gray"}`}>
              {s.label}: {s.unlimited ? "نامحدود" : `${s.used} از ${s.limit}`}
            </span>
          ))}
          {!quota && <span className="muted-note">سقف‌ها در حال بررسی…</span>}
        </div>

        {desktopMissing && (
          <div className="license-error" style={{ marginBottom: 8 }}>
            این نسخهٔ دسکتاپ هنوز فعال نشده است و سقف‌ها اعمال می‌شوند. کد owner یا توکن لایسنس را یک‌بار دیگر در کادر زیر وارد کنید.
          </div>
        )}
        {!licensed || changing ? (
          <div className="license-activate-form">
            <label className="license-field">
              <span><KeyRound size={14} /> متن لایسنس</span>
              <textarea value={text} onChange={(e) => setText(e.target.value)}
                placeholder="محتوای فایل .license.txt، توکن v1.… یا کد owner را اینجا بچسبانید"
                dir="ltr" spellCheck={false} />
            </label>
            {error && <div className="license-error">{error}</div>}
            <div className="card-actions" style={{ justifyContent: "flex-start" }}>
              <button className="btn btn-gold" disabled={!text.trim() || busy} onClick={() => void activate()}>
                {busy ? <span className="spinner light" /> : <ShieldCheck size={15} />} فعال‌سازی
              </button>
              {licensed && <button className="btn" onClick={() => { setChanging(false); setError(""); }}>انصراف</button>}
            </div>
            <div className="muted-note" style={{ marginTop: 8 }}>
              لایسنس با امضای دیجیتال محافظت می‌شود. بدون لایسنس، سقف‌های نسخهٔ رایگان اعمال می‌شود.
            </div>
          </div>
        ) : (
          <div className="card-actions" style={{ justifyContent: "flex-start" }}>
            <button className="btn btn-sm" onClick={copy}><Copy size={14} /> {copied ? "کپی شد" : "کپی کد دستگاه"}</button>
            <button className="btn btn-sm" onClick={() => setChanging(true)}><KeyRound size={14} /> تغییر لایسنس</button>
            <button className="btn btn-sm" onClick={() => {
              clearLicenseText();
              clearOwnerActivation();
              if (isTauri()) void invoke("activation_clear").catch(() => { /* noop */ });
              void load();
            }}>حذف لایسنس</button>
          </div>
        )}
        <div className="muted-note" style={{ marginTop: 8 }}>برای تمدید یا ساخت لایسنس تازه، کد دستگاه را به مدیر بدهید.</div>
      </div>
    </div>
  );
}
