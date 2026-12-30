/**
 * انتشار مستقیم سایت ناظران روی Cloudflare Worker از داخل برنامه؛ بدون GitHub و بدون push.
 *
 * مراحل (طبق مستندات Direct Upload کلودفلر):
 *   1. POST assets-upload-session با manifest (مسیر → هش و اندازه)
 *   2. آپلود bucket ها (multipart، base64=true) با JWT آپلود؛ آخرین پاسخ jwt تکمیل را می‌دهد
 *   3. PUT اسکریپت فقط-دارایی با metadata = { assets: { jwt } }
 *
 * درخواست‌ها در نسخهٔ نصبی از Rust (فرمان cloudflare_api) فرستاده می‌شوند؛ وب‌ویو محدودیت CORS
 * ندارد و «Failed to fetch» رخ نمی‌دهد. Rust فقط به api.cloudflare.com/client/v4/accounts/ اجازه می‌دهد.
 * توکن API فقط از Credential Manager خوانده می‌شود و هرگز در localStorage یا لاگ نمی‌آید.
 * اگر مرحلهٔ ۱ یا ۲ شکست بخورد، Worker قبلی دست‌نخورده می‌ماند.
 */

import { isTauri } from "../db/database";

export const CF_SCRIPT_NAME = "soltani";
const CF_API = "https://api.cloudflare.com/client/v4";
const CF_COMPAT_DATE = "2026-01-01";
const CF_ACCOUNT_KEY = "sarafi.supervisor.cloudflareAccount.v1";

/** فایل‌های عمومی سایت که Worker باید سرو کند (همان فهرست workflow قبلی). */
export const SITE_PUBLIC_FILES = [
  "index.html",
  "app.js",
  "styles.css",
  "favicon.svg",
  "robots.txt",
  "data/balances.enc.js",
  "data/balances.enc.json",
] as const;

export function getCloudflareAccountId(): string {
  return localStorage.getItem(CF_ACCOUNT_KEY)?.trim() ?? "";
}

export function setCloudflareAccountId(id: string): void {
  const v = id.trim();
  if (!v) localStorage.removeItem(CF_ACCOUNT_KEY);
  else localStorage.setItem(CF_ACCOUNT_KEY, v);
}

/** شناسهٔ حساب Cloudflare: ۳۲ کاراکتر هگزادسیمال. */
export function isValidAccountId(id: string): boolean {
  return /^[a-f0-9]{32}$/i.test(id.trim());
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** هش ۳۲ کاراکتری طبق مستندات: sha256(base64(bytes) + extension). */
async function assetHash(bytes: Uint8Array, ext: string): Promise<string> {
  const data = new TextEncoder().encode(bytesToBase64(bytes) + ext);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

interface CfEnvelope<T> {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: T;
}

/** یک درخواست خام به API. body همیشه رشته است (JSON یا multipart متنی) تا هر دو مسیر یک بایت بفرستند. */
export interface CfRequest {
  method: "GET" | "POST" | "PUT";
  url: string;
  authorization: string;
  contentType: string;
  body?: string;
}
export type CfTransport = (req: CfRequest) => Promise<{ status: number; text: string }>;

/** نسخهٔ نصبی: از Rust. توکن در Rust نیست؛ فقط سرآیند Bearer را فرستنده تعیین می‌کند. */
export const tauriTransport: CfTransport = async (req) => {
  const { invoke } = await import("@tauri-apps/api/core");
  const out = await invoke<{ status: number; body: string }>("cloudflare_api", { req: {
    method: req.method,
    url: req.url,
    authorization: req.authorization,
    content_type: req.contentType,
    body: req.body ?? null,
  } });
  return { status: out.status, text: out.body };
};

/** مسیر جایگزین برای تست‌ها و مرورگر (ممکن است CORS آن را ببندد). */
export const fetchTransport: CfTransport = async (req) => {
  const res = await fetch(req.url, {
    method: req.method,
    headers: { Authorization: req.authorization, "Content-Type": req.contentType },
    body: req.body,
  });
  return { status: res.status, text: await res.text() };
};

/** بدنهٔ multipart متنی. مرزها با «-» ساخته می‌شوند و base64 هرگز «-» ندارد. */
export function buildMultipart(parts: { name: string; value: string; contentType?: string }[], boundary: string): string {
  let out = "";
  for (const p of parts) {
    out += `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"\r\n`;
    if (p.contentType) out += `Content-Type: ${p.contentType}\r\n`;
    out += `\r\n${p.value}\r\n`;
  }
  return out + `--${boundary}--\r\n`;
}

function newBoundary(): string {
  const r = new Uint32Array(2);
  globalThis.crypto.getRandomValues(r);
  return `sarafi-${r[0].toString(36)}${r[1].toString(36)}`;
}

async function cfCall<T>(transport: CfTransport, req: CfRequest): Promise<{ status: number; result: T | undefined }> {
  let res: { status: number; text: string };
  try {
    res = await transport(req);
  } catch (e: any) {
    throw new Error(`اتصال به Cloudflare برقرار نشد: ${e?.message ?? e}`);
  }
  let body: CfEnvelope<T> | null = null;
  try {
    body = JSON.parse(res.text) as CfEnvelope<T>;
  } catch { /* پاسخ غیر JSON */ }
  if (res.status < 200 || res.status >= 300 || body?.success === false) {
    const msg = body?.errors?.map((e) => e.message).filter(Boolean).join("، ");
    throw new Error(`Cloudflare پاسخ ${res.status} داد${msg ? `: ${msg}` : ""}`);
  }
  return { status: res.status, result: body?.result };
}

export interface CloudflareDeployResult {
  files: number;
  uploadedBuckets: number;
  message: string;
}

/**
 * انتشار پوشهٔ سایت (folder) روی Worker. onProgress برای نمایش مرحله است.
 * signal فقط قبل از شروع ارسال بررسی می‌شود؛ بعد از آن، ارسال تا پایان می‌رود.
 */
export async function deployCloudflareWorker(opts: {
  folder: string;
  token: string;
  accountId: string;
  readFile: (path: string) => Promise<Uint8Array>;
  join: (...parts: string[]) => string;
  exists: (path: string) => Promise<boolean>;
  onProgress?: (msg: string) => void;
  signal?: AbortSignal;
  transport?: CfTransport;
}): Promise<CloudflareDeployResult> {
  const { folder, token, accountId, readFile, join, exists, onProgress, signal } = opts;
  const transport: CfTransport = opts.transport ?? (isTauri() ? tauriTransport : fetchTransport);
  const bearer = `Bearer ${token}`;
  if (!isValidAccountId(accountId)) throw new Error("شناسهٔ حساب Cloudflare نامعتبر است (۳۲ کاراکتر هگزادسیمال).");
  if (!token) throw new Error("توکن Cloudflare در Credential Manager ذخیره نشده است.");

  // ۱. خواندن فایل‌ها و ساخت manifest
  const files: { rel: string; bytes: Uint8Array; hash: string }[] = [];
  for (const rel of SITE_PUBLIC_FILES) {
    const full = join(folder, ...rel.split("/"));
    if (!(await exists(full))) {
      if (rel === "index.html") throw new Error("index.html در پوشهٔ سایت پیدا نشد.");
      continue;
    }
    const bytes = await readFile(full);
    const ext = rel.includes(".") ? rel.slice(rel.lastIndexOf(".") + 1) : "";
    files.push({ rel, bytes, hash: await assetHash(bytes, ext) });
  }
  const manifest: Record<string, { hash: string; size: number }> = {};
  for (const f of files) manifest[`/${f.rel}`] = { hash: f.hash, size: f.bytes.length };

  signal?.throwIfAborted();
  onProgress?.("شروع نشست آپلود Cloudflare");
  const base = `${CF_API}/accounts/${encodeURIComponent(accountId)}/workers/scripts/${CF_SCRIPT_NAME}`;
  const session = await cfCall<{ buckets?: string[][]; jwt?: string }>(transport, {
    method: "POST",
    url: `${base}/assets-upload-session`,
    authorization: bearer,
    contentType: "application/json",
    body: JSON.stringify({ manifest }),
  });
  const uploadJwt = session.result?.jwt;
  if (!uploadJwt) throw new Error("Cloudflare نشست آپلود را بدون توکن برگرداند.");
  const buckets = session.result?.buckets ?? [];

  // ۲. آپلود bucket ها؛ آخرین پاسخ حاوی jwt تکمیل است
  let completionJwt: string | undefined = buckets.length === 0 ? uploadJwt : undefined;
  const byHash = new Map(files.map((f) => [f.hash, f]));
  for (let i = 0; i < buckets.length; i++) {
    signal?.throwIfAborted();
    onProgress?.(`آپلود بخش ${i + 1} از ${buckets.length}`);
    const boundary = newBoundary();
    const parts = buckets[i].map((hash) => {
      const f = byHash.get(hash);
      if (!f) throw new Error("هش فایل در manifest پیدا نشد؛ انتشار متوقف شد.");
      return { name: hash, value: bytesToBase64(f.bytes) };
    });
    const up = await cfCall<{ jwt?: string }>(transport, {
      method: "POST",
      url: `${CF_API}/accounts/${encodeURIComponent(accountId)}/workers/assets/upload?base64=true`,
      authorization: `Bearer ${uploadJwt}`,
      contentType: `multipart/form-data; boundary=${boundary}`,
      body: buildMultipart(parts, boundary),
    });
    if (up.result?.jwt) completionJwt = up.result.jwt;
  }
  if (!completionJwt) throw new Error("Cloudflare توکن تکمیل آپلود را نداد.");

  // ۳. استقرار اسکریپت فقط-دارایی (Worker قبلی تا این لحظه دست‌نخورده است)
  signal?.throwIfAborted();
  onProgress?.("انتشار Worker");
  const metadata = {
    assets: { jwt: completionJwt },
    compatibility_date: CF_COMPAT_DATE,
  };
  const boundary = newBoundary();
  await cfCall(transport, {
    method: "PUT",
    url: base,
    authorization: bearer,
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: buildMultipart([{ name: "metadata", value: JSON.stringify(metadata), contentType: "application/json" }], boundary),
  });

  return {
    files: files.length,
    uploadedBuckets: buckets.length,
    message: `Worker به‌روز شد (${files.length} فایل، ${buckets.length} بخش آپلود)`,
  };
}

/** عنوان صفحهٔ واقعی سایت ناظران؛ اگر در پاسخ آدرس نباشد، Worker محتوای سایت را نشان نمی‌دهد. */
export const SITE_TITLE_MARKER = "نمای بیلانس مشتریان";

export interface PublicCheckResult { ok: boolean; message: string }

/**
 * بررسی اینکه آدرس Worker واقعاً صفحهٔ سایت را نشان می‌دهد (نه صفحهٔ خالی Cloudflare).
 * بعد از انتشار چند بار با فاصله تلاش می‌کند، چون تغییرات کمی زمان می‌برند.
 */
export async function verifyWorkerPublished(
  url: string,
  opts: { attempts?: number; delayMs?: number; signal?: AbortSignal; check?: (u: string) => Promise<{ status: number; snippet: string }> } = {},
): Promise<PublicCheckResult> {
  const attempts = opts.attempts ?? 4;
  const delayMs = opts.delayMs ?? 6000;
  const check = opts.check ?? (async (u: string) => {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<{ status: number; snippet: string }>("public_site_check", { url: u });
  });
  let last = "";
  for (let i = 0; i < attempts; i++) {
    opts.signal?.throwIfAborted();
    try {
      const r = await check(url);
      if (r.status === 200 && r.snippet.includes(SITE_TITLE_MARKER)) {
        return { ok: true, message: "آدرس Worker صفحهٔ سایت را نشان می‌دهد" };
      }
      last = r.status === 200
        ? "آدرس باز شد ولی صفحهٔ سایت نبود (احتمالاً صفحهٔ خالی Cloudflare)"
        : `آدرس Worker پاسخ ${r.status} داد`;
    } catch (e: any) {
      last = String(e?.message ?? e);
    }
    if (i < attempts - 1) await new Promise((res) => setTimeout(res, delayMs));
  }
  return {
    ok: false,
    message: `${last}. محتوا منتشر شده ولی آدرس هنوز آن را نشان نمی‌دهد؛ چند دقیقه بعد دوباره «بررسی آدرس» را بزنید.`,
  };
}
