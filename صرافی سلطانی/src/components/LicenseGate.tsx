import { useEffect, useState } from "react";
import { Copy, KeyRound, ShieldCheck } from "lucide-react";
import { Logo } from "./ui";
import {
  clearLicenseText, clearOwnerActivation, currentDeviceCode, licenseSummary, makeOwnerActivation,
  ownerCodeMatches, ownerStoredPayload, saveLicenseText, saveOwnerActivation, storedLicenseText,
  verifyLicense, type LicensePayload,
} from "../license/license";

/**
 * دروازهٔ لایسنس برنامه. امضای ECDSA با کلید عمومی داخل برنامه بررسی می‌شود؛
 * کلید خصوصی فقط در ابزار مدیر لایسنس است. در محیط تست (vitest) برنامه بدون
 * لایسنس بالا می‌آید تا آزمون‌های موجود به ابزار امضا نیاز نداشته باشند.
 */
export function LicenseGate({ children }: { children: React.ReactNode }) {
  const testing = import.meta.env.MODE === "test";
  const [checking, setChecking] = useState(!testing);
  const [payload, setPayload] = useState<LicensePayload | null>(testing ? { v: 1, product: "sarafi-soltani", id: "TEST", licensee: "TEST", issuedAt: new Date().toISOString(), expiresAt: null } : null);
  const [device, setDevice] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (testing) return;
    let alive = true;
    (async () => {
      const owner = ownerStoredPayload();
      if (owner) {
        if (alive) { setPayload(owner); setChecking(false); }
        return;
      }
      const code = await currentDeviceCode().catch(() => "");
      if (!alive) return;
      setDevice(code);
      const stored = storedLicenseText();
      if (stored) {
        const res = await verifyLicense(stored, code);
        if (alive && res.ok) setPayload(res.payload || null);
        else if (alive) setError(res.error || "لایسنس معتبر نیست");
      }
      if (alive) setChecking(false);
    })();
    return () => { alive = false; };
  }, [testing]);

  useEffect(() => {
    if (testing || !payload) return;
    const timer = window.setInterval(async () => {
      if (ownerStoredPayload()) return; // فعال‌سازی owner دائمی است و بازنگری نمی‌خواهد
      const code = await currentDeviceCode().catch(() => device);
      const res = await verifyLicense(storedLicenseText() || "", code);
      if (!res.ok) { setPayload(null); setError(res.error || "مدت لایسنس پایان یافته است"); }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [testing, payload, device]);

  async function activate() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      if (await ownerCodeMatches(text)) {
        const owner = makeOwnerActivation();
        saveOwnerActivation(owner);
        setPayload(owner);
        return;
      }
      const res = await verifyLicense(text, device);
      if (!res.ok || !res.payload) { setError(res.error || "لایسنس معتبر نیست"); return; }
      saveLicenseText(text);
      setPayload(res.payload);
    } finally { setBusy(false); }
  }

  async function copyDevice() {
    try { await navigator.clipboard.writeText(device); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }
    catch { /* clipboard ممکن است در دسترس نباشد */ }
  }

  if (payload) return <>{children}</>;

  return (
    <div className="license-screen">
      <div className="license-card">
        <div className="license-logo"><Logo size={62} /></div>
        <h1>صرافی سلطانی</h1>
        <p className="license-sub">برای استفاده از برنامه، لایسنس این دستگاه را فعال کنید.</p>

        {checking ? (
          <div className="license-checking"><span className="spinner" /> در حال بررسی لایسنس…</div>
        ) : (
          <>
            {error && <div className="license-error">{error}</div>}
            <div className="license-device">
              <div>
                <b>کد دستگاه</b>
                <small>این کد را هنگام سفارش لایسنس به مدیر بدهید.</small>
              </div>
              <div className="license-code" dir="ltr">
                <span>{device || "…"}</span>
                <button type="button" className="btn btn-sm" onClick={copyDevice} title="کپی کد دستگاه">
                  <Copy size={13} /> {copied ? "کپی شد" : "کپی"}
                </button>
              </div>
            </div>
            <label className="license-field">
              <span><KeyRound size={14} /> متن لایسنس</span>
              <textarea value={text} onChange={(e) => setText(e.target.value)}
                placeholder="محتوای فایل .license.txt، توکن v1.… یا کد owner را اینجا بچسبانید"
                dir="ltr" spellCheck={false} />
            </label>
            <button className="btn btn-gold license-activate" disabled={!text.trim() || busy} onClick={activate}>
              {busy ? <span className="spinner light" /> : <ShieldCheck size={16} />} فعال‌سازی برنامه
            </button>
            <div className="license-note">
              {"لایسنس با امضای دیجیتال محافظت می‌شود؛ تغییر متن آن را باطل می‌کند. اگر لایسنس به کد دستگاه قفل شده باشد، فقط روی همین دستگاه معتبر است."}
            </div>
          </>
        )}
        <div className="license-foot">صرافی سلطانی · نسخهٔ حرفه‌ای · {licenseSummary(payload)}</div>
      </div>
    </div>
  );
}

/** کارت کوچک اطلاعات لایسنس برای صفحهٔ تنظیمات. */
export function LicenseInfoCard() {
  const [device, setDevice] = useState("");
  const [payload, setPayload] = useState<LicensePayload | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      const code = await currentDeviceCode().catch(() => "");
      if (!alive) return;
      setDevice(code);
      const owner = ownerStoredPayload();
      if (owner) { setPayload(owner); return; }
      const res = await verifyLicense(storedLicenseText() || "", code);
      if (!alive) return;
      setPayload(res.ok ? res.payload || null : null);
    })();
    return () => { alive = false; };
  }, []);
  async function copy() {
    try { await navigator.clipboard.writeText(device); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }
    catch { /* noop */ }
  }
  return (
    <div className="card">
      <div className="card-head"><h3>لایسنس برنامه</h3><div className="spacer" /><span className={`chip ${payload ? "green" : "gray"}`}>{payload ? "فعال" : "نامشخص"}</span></div>
      <div className="card-body">
        <div className="kv">
          <dt>دارنده</dt><dd>{payload?.licensee || "—"}</dd>
          <dt>ویرایش</dt><dd>{payload?.edition || "—"}</dd>
          <dt>انقضا</dt><dd>{payload?.expiresAt ? new Date(payload.expiresAt).toLocaleDateString("fa-AF") : "دائمی"}</dd>
          <dt>کد دستگاه</dt><dd dir="ltr">{device || "…"}</dd>
        </div>
        <div className="card-actions" style={{ justifyContent: "flex-start" }}>
          <button className="btn btn-sm" onClick={copy}><Copy size={14} /> {copied ? "کپی شد" : "کپی کد دستگاه"}</button>
          <button className="btn btn-sm" onClick={() => { clearLicenseText(); clearOwnerActivation(); location.reload(); }}>تغییر لایسنس</button>
        </div>
        <div className="muted-note" style={{ marginTop: 8 }}>برای تمدید یا ساخت لایسنس تازه، کد دستگاه را به مدیر بدهید.</div>
      </div>
    </div>
  );
}
