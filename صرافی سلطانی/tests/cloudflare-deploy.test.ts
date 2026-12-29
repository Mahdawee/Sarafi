import { describe, expect, it, vi, afterEach } from "vitest";
import { deployCloudflareWorker, SITE_PUBLIC_FILES } from "../src/lib/cloudflareDeploy";

const ACC = "0123456789abcdef0123456789abcdef";
const enc = (s: string) => new TextEncoder().encode(s);

const files: Record<string, Uint8Array> = {
  "/site/index.html": enc("<html>سلام</html>"),
  "/site/app.js": enc("console.log(1)"),
  "/site/data/balances.enc.js": enc("window.SARAFI_DATA={}"),
  "/site/data/balances.enc.json": enc("{}"),
};

function setup(buckets: string[][]) {
  const calls: { url: string; init: RequestInit }[] = [];
  let uploadCount = 0;
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/assets-upload-session")) {
      return new Response(JSON.stringify({ success: true, result: { buckets, jwt: "upload-jwt" } }), { status: 200 });
    }
    if (url.includes("/workers/assets/upload")) {
      uploadCount++;
      const last = uploadCount === buckets.length;
      return new Response(JSON.stringify({ success: true, result: last ? { jwt: "completion-jwt" } : {} }), { status: last ? 201 : 202 });
    }
    return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

afterEach(() => vi.unstubAllGlobals());

const common = {
  folder: "/site",
  token: "tok",
  accountId: ACC,
  readFile: async (p: string) => files[p],
  join: (...parts: string[]) => parts.join("/"),
  exists: async (p: string) => p in files,
};

describe("انتشار مستقیم Cloudflare", () => {
  it("فهرست فایل‌های عمومی سایت با workflow قبلی یکی است", () => {
    expect(SITE_PUBLIC_FILES).toEqual([
      "index.html", "app.js", "styles.css", "favicon.svg", "robots.txt", "data/balances.enc.js", "data/balances.enc.json",
    ]);
  });

  it("manifest با هش ۳۲ کاراکتری، سپس آپلود بخش‌ها به ترتیب، سپس PUT فقط-دارایی", async () => {
    const { calls } = setup([]);
    const first = await deployCloudflareWorker(common);
    const session = calls[0];
    expect(session.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACC}/workers/scripts/soltani/assets-upload-session`);
    expect((session.init.headers as Headers).get("Authorization")).toBe("Bearer tok");
    const manifest = JSON.parse(String(session.init.body)).manifest;
    expect(Object.keys(manifest).sort()).toEqual(["/data/balances.enc.js", "/data/balances.enc.json", "/app.js", "/index.html"].sort());
    for (const v of Object.values(manifest) as { hash: string; size: number }[]) {
      expect(v.hash).toMatch(/^[0-9a-f]{32}$/);
    }
    expect(first.files).toBe(4);
    expect(first.uploadedBuckets).toBe(0);

    // بدون بخش آپلودی، jwt نشست همان تکمیل است.
    const put = calls[calls.length - 1];
    expect(put.init.method).toBe("PUT");
    expect(put.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACC}/workers/scripts/soltani`);
    const meta = JSON.parse(await ((put.init.body as FormData).get("metadata") as Blob).text());
    expect(meta.assets.jwt).toBe("upload-jwt");
    expect(meta).not.toHaveProperty("main_module");
  });

  it("چند بخش: آخرین پاسخ 201 تکمیل را می‌دهد و در deploy استفاده می‌شود", async () => {
    // هش‌ها از manifest همان درخواست خوانده می‌شوند تا bucket ها معتبر باشند.
    let hashes: string[] = [];
    const calls: { url: string; init: RequestInit }[] = [];
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/assets-upload-session")) {
        const manifest = JSON.parse(String(init.body)).manifest;
        hashes = Object.values(manifest).map((v: any) => v.hash);
        return new Response(JSON.stringify({ success: true, result: { buckets: [[hashes[0]], hashes.slice(1)], jwt: "upload-jwt" } }), { status: 200 });
      }
      if (url.includes("/workers/assets/upload")) {
        n++;
        return new Response(JSON.stringify({ success: true, result: n === 2 ? { jwt: "completion-jwt" } : {} }), { status: n === 2 ? 201 : 202 });
      }
      return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 });
    }));
    const r = await deployCloudflareWorker(common);
    expect(r.uploadedBuckets).toBe(2);
    const uploads = calls.filter((c) => c.url.includes("/workers/assets/upload"));
    expect(uploads.every((c) => c.url.endsWith("?base64=true"))).toBe(true);
    expect(uploads.every((c) => new Headers(c.init.headers).get("Authorization") === "Bearer upload-jwt")).toBe(true);
    const put = calls[calls.length - 1];
    const meta = JSON.parse(await ((put.init.body as FormData).get("metadata") as Blob).text());
    expect(meta.assets.jwt).toBe("completion-jwt");
  });

  it("پاسخ خطای Cloudflare پیام فارسی با متن خطا می‌دهد و deploy انجام نمی‌شود", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }), { status: 403 });
    }));
    await expect(deployCloudflareWorker(common)).rejects.toThrow(/403.*Authentication error/);
    expect(calls.some((u) => u.endsWith("/workers/scripts/soltani"))).toBe(false);
  });

  it("شناسهٔ حساب و توکن نامعتبر پیش از هر درخواست رد می‌شوند", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(deployCloudflareWorker({ ...common, accountId: "bad" })).rejects.toThrow();
    await expect(deployCloudflareWorker({ ...common, token: "" })).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });
});
