import {
  DEVICE_STORAGE_KEY, LICENSE_PRODUCT, LICENSE_PUBLIC_KEY_SPKI, LICENSE_STORAGE_KEY, LICENSE_VERSION,
  OWNER_CODE_CONTEXT, OWNER_CODE_SHA256, OWNER_STORAGE_KEY,
} from "./config";

export interface LicensePayload {
  v: number;
  product: string;
  id: string;
  licensee: string;
  org?: string;
  edition?: string;
  issuedAt: string;
  expiresAt: string | null;
  machine?: string | null;
  features?: string[];
  note?: string;
}

export interface LicenseCheck {
  ok: boolean;
  payload?: LicensePayload;
  error?: string;
}

function b64ToBytes(value: string): Uint8Array {
  const s = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

function bytesToB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/** توکن فشرده v1.<payload>.<signature> را از متن/JSON لایسنس جدا می‌کند. */
export function licenseParts(text: string): { body: Uint8Array; signature: Uint8Array } {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("متن لایسنس خالی است");
  if (raw.startsWith("{")) {
    const j = JSON.parse(raw);
    if (j.token) return licenseParts(String(j.token));
    if (j.payload && j.signature) {
      return {
        body: new TextEncoder().encode(JSON.stringify(j.payload)),
        signature: b64ToBytes(String(j.signature)),
      };
    }
    throw new Error("فایل JSON لایسنس، فیلد token یا payload/signature ندارد");
  }
  const compact = raw.replace(/\s+/g, "");
  const parts = compact.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("قالب لایسنس شناخته نشد؛ فایل .license.txt یا توکن v1 را وارد کنید");
  }
  return { body: b64ToBytes(parts[1]), signature: b64ToBytes(parts[2]) };
}

/** شناسهٔ خام دستگاه (local UUID) — لایهٔ Rust هم با همین می‌سازد. */
export function deviceSeedId(): string {
  let id = "";
  try { id = localStorage.getItem(DEVICE_STORAGE_KEY) || ""; } catch { /* noop */ }
  if (!id) {
    id = (globalThis.crypto?.randomUUID?.() as string | undefined)
      || `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    try { localStorage.setItem(DEVICE_STORAGE_KEY, id); } catch { /* noop */ }
  }
  return id;
}

/** کد دستگاه پایدار؛ لایسنس می‌تواند به این کد قفل شود. */
export async function currentDeviceCode(): Promise<string> {
  const raw = `${deviceSeedId()}|${LICENSE_PRODUCT}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const b = new Uint8Array(digest).slice(0, 10);
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `${hex.slice(0, 5)}-${hex.slice(5, 10)}-${hex.slice(10, 15)}-${hex.slice(15, 20)}`;
}

export async function verifyLicense(text: string, deviceCode?: string): Promise<LicenseCheck> {
  return verifyLicenseWithKey(text, deviceCode, LICENSE_PUBLIC_KEY_SPKI);
}

export async function verifyLicenseWithKey(
  text: string, deviceCodeOrSpki?: string, publicKeySpki?: string,
): Promise<LicenseCheck> {
  try {
    if (!globalThis.crypto?.subtle) throw new Error("Web Crypto در این محیط فعال نیست");
    const { body, signature } = licenseParts(text);
    const key = await crypto.subtle.importKey(
      "spki", toArrayBuffer(b64ToBytes(publicKeySpki || LICENSE_PUBLIC_KEY_SPKI)),
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
    );
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" }, key, toArrayBuffer(signature), toArrayBuffer(body),
    );
    if (!valid) throw new Error("امضای لایسنس معتبر نیست");
    const payload = JSON.parse(decodeText(body)) as LicensePayload;
    if (Number(payload.v) !== LICENSE_VERSION) throw new Error("نسخهٔ لایسنس پشتیبانی نمی‌شود");
    if (payload.product !== LICENSE_PRODUCT) throw new Error("این لایسنس برای برنامهٔ دیگری صادر شده است");
    if (!payload.id || !payload.licensee) throw new Error("اطلاعات لایسنس ناقص است");
    if (payload.expiresAt && Date.parse(payload.expiresAt) <= Date.now()) {
      throw new Error("مدت لایسنس پایان یافته است");
    }
    if (payload.machine && deviceCodeOrSpki && payload.machine !== deviceCodeOrSpki) {
      throw new Error("این لایسنس برای دستگاه دیگری صادر شده است");
    }
    return { ok: true, payload };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

export async function ownerCodeMatches(input: string, expectedHash?: string): Promise<boolean> {
  const code = String(input || "").trim();
  if (!code) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${OWNER_CODE_CONTEXT}|${code}`));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex === (expectedHash || OWNER_CODE_SHA256);
}

/** بار مصنوعی لایسنس owner — امضا ندارد؛ فقط با کد owner ساخته و ذخیره می‌شود. */
export function makeOwnerActivation(issuedAt: string = new Date().toISOString()): LicensePayload {
  return {
    v: LICENSE_VERSION,
    product: LICENSE_PRODUCT,
    id: "OWNER",
    licensee: "مالک سیستم",
    org: "صرافی سلطانی",
    edition: "owner",
    issuedAt,
    expiresAt: null,
    machine: null,
    features: ["owner", "all"],
    note: "فعال‌سازی دائمی با کد owner",
  };
}

/** فعال‌سازی owner ذخیره‌شده روی همین دستگاه (در صورت نبود، null). */
export function ownerStoredPayload(): LicensePayload | null {
  try {
    const raw = localStorage.getItem(OWNER_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as LicensePayload;
    if (p && p.id === "OWNER" && p.edition === "owner" && p.product === LICENSE_PRODUCT && !p.expiresAt) return p;
    return null;
  } catch {
    return null;
  }
}

export function saveOwnerActivation(payload: LicensePayload): void {
  try { localStorage.setItem(OWNER_STORAGE_KEY, JSON.stringify(payload)); } catch { /* noop */ }
}

export function clearOwnerActivation(): void {
  try { localStorage.removeItem(OWNER_STORAGE_KEY); } catch { /* noop */ }
}

export function storedLicenseText(): string | null {
  try { return localStorage.getItem(LICENSE_STORAGE_KEY); } catch { return null; }
}

export function saveLicenseText(text: string): void {
  localStorage.setItem(LICENSE_STORAGE_KEY, String(text || "").trim());
}

export function clearLicenseText(): void {
  try { localStorage.removeItem(LICENSE_STORAGE_KEY); } catch { /* noop */ }
}

export function licenseSummary(payload?: LicensePayload | null): string {
  if (!payload) return "بدون لایسنس";
  const exp = payload.expiresAt ? new Date(payload.expiresAt).toLocaleDateString("fa-AF") : "دائمی";
  return `${payload.licensee} · ${payload.edition || "pro"} · ${exp}`;
}

export { bytesToB64Url };
