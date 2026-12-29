/**
 * همگام‌سازی بکاپ‌های رمزشده با Google Drive مشتری (فقط دسکتاپ).
 *
 * - ورود با OAuth و PKCE؛ کلید مخفی لازم نیست. شناسهٔ کلاینت در driveConfig.ts است.
 * - مجوز drive.file: برنامه فقط فایل‌های خودش را می‌بیند.
 * - توکن تازه‌سازی فقط در Windows Credential Manager ذخیره می‌شود؛ توکن دسترسی فقط در حافظه.
 * - آپلود فایل‌های بزرگ با «آپلود قابل‌ادامه» و تکه‌های ۶۴ مگابایتی انجام می‌شود.
 * - فایل‌های .sbk کاملاً ASCII هستند، پس دانلود هم با همان نوشتن متنی بومی انجام می‌شود.
 */
import { isTauri } from "../db/database";
import { getGoogleClientId, DRIVE_FOLDER_NAME, setNeedsReconnect, saveDriveAccount } from "./driveConfig";

export const DRIVE_REDIRECT_PORT = 53682;
export const DRIVE_REDIRECT_URI = `http://127.0.0.1:${DRIVE_REDIRECT_PORT}/callback`;
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** باید مضرب ۲۵۶ کیلوبایت باشد (الزام Google). */
export const UPLOAD_CHUNK_BYTES = 64 * 1024 * 1024;
const MAX_CHUNK_RETRIES = 3;
const FILE_PREFIX = "sarafi-backup-";

/* ---------------- PKCE ---------------- */

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** verifier تصادفی ۴۳ نویسه‌ای (RFC 7636). */
export function makeCodeVerifier(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));
  return base64Url(bytes);
}

export async function codeChallengeOf(verifier: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export function makeState(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(new ArrayBuffer(24)));
  return base64Url(bytes);
}

export function buildAuthUrl(args: { clientId: string; challenge: string; state: string }): string {
  const p = new URLSearchParams({
    client_id: args.clientId,
    redirect_uri: DRIVE_REDIRECT_URI,
    response_type: "code",
    scope: DRIVE_SCOPE,
    code_challenge: args.challenge,
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
    state: args.state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p.toString()}`;
}

/* ---------------- توکن ---------------- */

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
}

export interface DriveError extends Error {
  needsReconnect?: boolean;
}

export interface DriveAccount {
  email: string;
  name: string;
}

let accessCache: { token: string; expiresAt: number } | null = null;

/** کلید مخفی کلاینت Desktop را فقط اگر ذخیره شده باشد به درخواست اضافه می‌کند. */
async function withClientSecret(body: Record<string, string>): Promise<Record<string, string>> {
  if (!isTauri()) return body;
  try {
    const secret = await invokeCmd<string | null>("drive_secret_load");
    if (secret) return { ...body, client_secret: secret };
  } catch { /* بدون کلید، Google خطای مشخص می‌دهد */ }
  return body;
}

/** آیا کلید مخفی کلاینت روی این کامپیوتر ذخیره شده است؟ */
export async function hasClientSecret(): Promise<boolean> {
  if (!isTauri()) return false;
  try { return !!(await invokeCmd<string | null>("drive_secret_load")); } catch { return false; }
}

export async function saveClientSecret(secret: string): Promise<void> {
  await invokeCmd("drive_secret_save", { secret: secret.trim() });
}

export async function clearClientSecret(): Promise<void> {
  await invokeCmd("drive_secret_clear");
}

async function postToken(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(await withClientSecret(body)).toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Google پاسخ خطا داد (${res.status}): ${json.error_description ?? json.error ?? "نامشخص"}`) as DriveError;
    // invalid_grant یعنی توکن تازه‌سازی باطل یا منقضی شده و کاربر باید دوباره وصل شود.
    err.needsReconnect = json.error === "invalid_grant";
    throw err;
  }
  return json as TokenResponse;
}

async function invokeCmd<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** ورود کامل: مرورگر باز می‌شود، کد برمی‌گردد، و توکن تازه‌سازی ذخیره می‌شود. */
export async function connectDrive(): Promise<void> {
  if (!isTauri()) throw new Error("اتصال Google Drive فقط در نسخهٔ نصبی دسکتاپ است.");
  const clientId = getGoogleClientId();
  if (!clientId) throw new Error("شناسهٔ کلاینت Google وارد نشده است. آن را در بخش Google Drive تنظیمات وارد کنید.");

  const verifier = makeCodeVerifier();
  const challenge = await codeChallengeOf(verifier);
  const state = makeState();
  const url = buildAuthUrl({ clientId, challenge, state });

  // اول شنونده را فعال می‌کنیم، بعد مرورگر را باز می‌کنیم.
  const waiting = invokeCmd<string>("drive_oauth_wait", { port: DRIVE_REDIRECT_PORT, state });
  await invokeCmd("drive_open_url", { url });
  const code = await waiting;

  const tokens = await postToken({
    client_id: clientId,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: DRIVE_REDIRECT_URI,
  });
  if (!tokens.refresh_token) throw new Error("Google توکن تازه‌سازی نداد. دوباره وصل شوید.");
  await invokeCmd("drive_token_save", { token: tokens.refresh_token });
  accessCache = { token: tokens.access_token, expiresAt: Date.now() + tokens.expires_in * 1000 };
  setNeedsReconnect(false);
  try {
    saveDriveAccount(await fetchDriveAccount());
  } catch {
    saveDriveAccount(null);
  }
}

export async function isDriveConnected(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return !!(await invokeCmd<string | null>("drive_token_load"));
  } catch {
    return false;
  }
}

/** ایمیل و نام حساب Google متصل (با مجوز drive.file؛ بدون مجوز اضافی). */
export async function fetchDriveAccount(): Promise<DriveAccount> {
  const json = await driveJson("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)");
  return {
    email: String(json.user?.emailAddress ?? ""),
    name: String(json.user?.displayName ?? ""),
  };
}

/** قطع اتصال: اول توکن در Google لغو می‌شود (بهترین تلاش)، بعد از این کامپیوتر پاک می‌شود. */
export async function disconnectDrive(): Promise<void> {
  const refresh = await invokeCmd<string | null>("drive_token_load").catch(() => null);
  if (refresh) {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refresh)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }).catch(() => undefined);
  }
  accessCache = null;
  await invokeCmd("drive_token_clear");
  saveDriveAccount(null);
  setNeedsReconnect(false);
}

/** توکن دسترسی معتبر؛ در صورت نیاز با توکن تازه‌سازی تمدید می‌شود. */
export async function getAccessToken(): Promise<string> {
  if (accessCache && accessCache.expiresAt - Date.now() > 60_000) return accessCache.token;
  const refresh = await invokeCmd<string | null>("drive_token_load");
  if (!refresh) throw new Error("Google Drive وصل نیست. ابتدا اتصال را انجام دهید.");
  let tokens: TokenResponse;
  try {
    tokens = await postToken({
      client_id: getGoogleClientId(),
      refresh_token: refresh,
      grant_type: "refresh_token",
    });
  } catch (e) {
    if ((e as DriveError).needsReconnect) setNeedsReconnect(true);
    throw e;
  }
  setNeedsReconnect(false);
  accessCache = { token: tokens.access_token, expiresAt: Date.now() + tokens.expires_in * 1000 };
  return tokens.access_token;
}

/* ---------------- Drive API ---------------- */

async function driveJson(url: string, init: RequestInit = {}): Promise<any> {
  const token = await getAccessToken();
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  let json: any = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
  if (!res.ok) throw new Error(`Google Drive خطا داد (${res.status}): ${json?.error?.message ?? "نامشخص"}`);
  return json;
}

/** شناسهٔ پوشهٔ بکاپ در Drive (در صورت نبودن ساخته می‌شود). */
export async function ensureBackupFolder(): Promise<string> {
  const q = `name = '${DRIVE_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const found = await driveJson(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`
  );
  if (found.files?.length) return found.files[0].id as string;
  const created = await driveJson("https://www.googleapis.com/drive/v3/files?fields=id", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" }),
  });
  return created.id as string;
}

/** بازه‌های تکه‌ها برای آپلود قابل‌ادامه. */
export function planChunks(size: number, chunk: number = UPLOAD_CHUNK_BYTES): Array<{ start: number; end: number }> {
  if (size <= 0) return [];
  const out: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < size; start += chunk) {
    out.push({ start, end: Math.min(size, start + chunk) - 1 });
  }
  return out;
}

export function contentRange(start: number, end: number, total: number): string {
  return `bytes ${start}-${end}/${total}`;
}

/**
 * آپلود فایل محلی به Drive با آپلود قابل‌ادامه.
 * readRange(start, length) باید بایت‌های همان بازه را برگرداند.
 */
export async function uploadResumable(args: {
  name: string;
  size: number;
  folderId: string;
  readRange: (start: number, length: number) => Promise<Uint8Array>;
  onProgress?: (percent: number) => void;
  /** فقط برای آزمون؛ در برنامه همیشه UPLOAD_CHUNK_BYTES است. */
  chunkBytes?: number;
}): Promise<string> {
  const chunkBytes = args.chunkBytes ?? UPLOAD_CHUNK_BYTES;
  const token = await getAccessToken();
  const init = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": "application/octet-stream",
      "X-Upload-Content-Length": String(args.size),
    },
    body: JSON.stringify({ name: args.name, parents: [args.folderId] }),
  });
  if (!init.ok) throw new Error(`شروع آپلود در Drive ناموفق بود (${init.status}).`);
  const location = init.headers.get("Location");
  if (!location) throw new Error("Drive آدرس آپلود نداد (تنظیمات CORS یا پاسخ Google).");

  const total = args.size;
  let offset = 0;
  while (offset < total) {
    const chunkEnd = Math.min(total, offset + chunkBytes) - 1;
    // هر تکه یک بار خوانده می‌شود؛ تلاش‌های مجدد فقط بایت‌های تأییدنشده را دوباره می‌فرستند.
    const body = await args.readRange(offset, chunkEnd - offset + 1);
    let accepted = 0; // بایت‌های تأییدشدهٔ همین تکه
    let attempt = 0;
    while (accepted < body.length) {
      const from = offset + accepted;
      const res = await fetch(location, {
        method: "PUT",
        headers: { "Content-Range": contentRange(from, chunkEnd, total) },
        body: body.subarray(accepted) as BodyInit,
      });
      if (res.status === 200 || res.status === 201) {
        args.onProgress?.(100);
        const json = await res.json();
        return json.id as string;
      }
      if (res.status === 308) {
        // Range: bytes=0-N یعنی Google تا بایت N را دریافت کرده. اگر هیچ Range نباشد، چیزی دریافت نشده.
        const m = res.headers.get("Range")?.match(/bytes=0-(\d+)/);
        const confirmed = m ? Number(m[1]) + 1 - offset : 0;
        if (confirmed > accepted && confirmed <= body.length) {
          accepted = confirmed;
          attempt = 0;
          continue;
        }
        // پیشرفتی نبود: مثل خطای موقت حساب می‌شود.
        attempt++;
        if (attempt > MAX_CHUNK_RETRIES) throw new Error("Drive بخشی از فایل را تأیید نکرد. دوباره تلاش کنید.");
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        continue;
      }
      if ((res.status >= 500 || res.status === 429) && attempt < MAX_CHUNK_RETRIES) {
        attempt++;
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        continue;
      }
      throw new Error(`آپلود تکهٔ ${Math.floor(offset / chunkBytes) + 1} از ${planChunks(total, chunkBytes).length} ناموفق بود (${res.status}).`);
    }
    offset = chunkEnd + 1;
    args.onProgress?.(Math.round((offset / total) * 100));
  }
  throw new Error("آپلود کامل نشد.");
}

export interface DriveBackupFile {
  id: string;
  name: string;
  size: number;
  createdTime: string;
}

/** فهرست بکاپ‌های برنامه در Drive، جدید به قدیم. */
export async function listDriveBackups(folderId: string): Promise<DriveBackupFile[]> {
  const q = `'${folderId}' in parents and trashed = false and name contains '${FILE_PREFIX}'`;
  const json = await driveJson(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,size,createdTime)&orderBy=name%20desc&pageSize=200&spaces=drive`
  );
  return (json.files ?? []).map((f: any) => ({
    id: f.id,
    name: f.name,
    size: Number(f.size ?? 0),
    createdTime: f.createdTime,
  }));
}

export async function deleteDriveFile(id: string): Promise<void> {
  const token = await getAccessToken();
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 404) throw new Error(`حذف فایل در Drive ناموفق بود (${res.status}).`);
}

/**
 * دانلود فایل Drive و نوشتن آن در مسیر محلی با نوشتن متنی بومی (فقط برای فایل‌های ASCII).
 * writeText(text) هر تکه را می‌نویسد.
 */
export async function downloadDriveFile(
  id: string,
  writeText: (text: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<number> {
  const token = await getAccessToken();
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`دانلود از Drive ناموفق بود (${res.status}).`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    await writeText(decoder.decode(value, { stream: true }));
  }
  const tail = decoder.decode();
  if (tail) await writeText(tail);
  return total;
}
