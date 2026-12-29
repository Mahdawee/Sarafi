/**
 * انتشار مستقیم سایت ناظران روی Cloudflare Worker از داخل برنامه؛ بدون GitHub و بدون push.
 *
 * مراحل (طبق مستندات Direct Upload کلودفلر):
 *   1. POST assets-upload-session با manifest (مسیر → هش و اندازه)
 *   2. آپلود bucket ها (multipart، base64=true) با JWT آپلود؛ آخرین پاسخ jwt تکمیل را می‌دهد
 *   3. PUT اسکریپت فقط-دارایی با metadata = { assets: { jwt } }
 *
 * توکن API فقط از Credential Manager خوانده می‌شود و هرگز در localStorage یا لاگ نمی‌آید.
 * اگر مرحلهٔ ۱ یا ۲ شکست بخورد، Worker قبلی دست‌نخورده می‌ماند.
 */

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

function cfError(status: number, body: CfEnvelope<unknown> | null): string {
  const msg = body?.errors?.map((e) => e.message).filter(Boolean).join("، ");
  return `Cloudflare پاسخ ${status} داد${msg ? `: ${msg}` : ""}`;
}

async function cfCall<T>(url: string, init: RequestInit, token: string): Promise<{ status: number; result: T | undefined }> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch (e: any) {
    throw new Error(`اتصال به Cloudflare برقرار نشد: ${e?.message ?? e}`);
  }
  const body = (await res.json().catch(() => null)) as CfEnvelope<T> | null;
  if (!res.ok || body?.success === false) throw new Error(cfError(res.status, body));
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
}): Promise<CloudflareDeployResult> {
  const { folder, token, accountId, readFile, join, exists, onProgress, signal } = opts;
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
  const session = await cfCall<{ buckets?: string[][]; jwt?: string }>(
    `${base}/assets-upload-session`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest }),
    },
    token,
  );
  const uploadJwt = session.result?.jwt;
  if (!uploadJwt) throw new Error("Cloudflare نشست آپلود را بدون توکن برگرداند.");
  const buckets = session.result?.buckets ?? [];

  // ۲. آپلود bucket ها؛ آخرین پاسخ حاوی jwt تکمیل است
  let completionJwt: string | undefined = buckets.length === 0 ? uploadJwt : undefined;
  const byHash = new Map(files.map((f) => [f.hash, f]));
  for (let i = 0; i < buckets.length; i++) {
    signal?.throwIfAborted();
    onProgress?.(`آپلود بخش ${i + 1} از ${buckets.length}`);
    const form = new FormData();
    for (const hash of buckets[i]) {
      const f = byHash.get(hash);
      if (!f) throw new Error("هش فایل در manifest پیدا نشد؛ انتشار متوقف شد.");
      form.append(hash, bytesToBase64(f.bytes));
    }
    const up = await cfCall<{ jwt?: string }>(
      `${CF_API}/accounts/${encodeURIComponent(accountId)}/workers/assets/upload?base64=true`,
      { method: "POST", body: form },
      uploadJwt,
    );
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
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  await cfCall(base, { method: "PUT", body: form }, token);

  return {
    files: files.length,
    uploadedBuckets: buckets.length,
    message: `Worker به‌روز شد (${files.length} فایل، ${buckets.length} بخش آپلود)`,
  };
}
