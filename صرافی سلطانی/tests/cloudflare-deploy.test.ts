import { describe, expect, it, vi, afterEach } from "vitest";
import { deployCloudflareWorker, SITE_PUBLIC_FILES, SITE_TITLE_MARKER, buildMultipart, verifyWorkerPublished } from "../src/lib/cloudflareDeploy";

/** JSON متادیتا از بدنهٔ multipart متنی. */
function metaFrom(body: string): any {
  return JSON.parse(body.slice(body.indexOf("{"), body.lastIndexOf("}") + 1));
}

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
    expect((session.init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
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
    const meta = metaFrom(String(put.init.body));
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
    expect(uploads.every((c) => (c.init.headers as Record<string, string>).Authorization === "Bearer upload-jwt")).toBe(true);
    const put = calls[calls.length - 1];
    const meta = metaFrom(String(put.init.body));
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

describe("ساختار multipart و مسیر Rust", () => {
  it("buildMultipart بخش‌ها را با مرز و سرآیند درست می‌سازد", () => {
    const body = buildMultipart([{ name: "a", value: "XYZ" }, { name: "metadata", value: "{}", contentType: "application/json" }], "B1");
    expect(body).toBe(
      "--B1\r\nContent-Disposition: form-data; name=\"a\"\r\n\r\nXYZ\r\n" +
      "--B1\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n{}\r\n" +
      "--B1--\r\n",
    );
  });

  it("نسخهٔ نصبی درخواست را با نام‌های snake_case به فرمان Rust می‌دهد", async () => {
    vi.resetModules();
    const invoke = vi.fn(async () => ({ status: 200, body: "{}" }));
    vi.doMock("@tauri-apps/api/core", () => ({ invoke }));
    const { tauriTransport } = await import("../src/lib/cloudflareDeploy");
    const out = await tauriTransport({ method: "POST", url: "https://api.cloudflare.com/client/v4/accounts/x/y", authorization: "Bearer t", contentType: "application/json", body: "{}" });
    expect(out).toEqual({ status: 200, text: "{}" });
    expect(invoke).toHaveBeenCalledWith("cloudflare_api", { req: {
      method: "POST", url: "https://api.cloudflare.com/client/v4/accounts/x/y", authorization: "Bearer t", content_type: "application/json", body: "{}",
    } });
    vi.doUnmock("@tauri-apps/api/core");
  });
});

describe("بررسی آدرس منتشرشده", () => {
  const URL = "https://soltani.aqeel2.workers.dev/";
  it("صفحهٔ واقعی سایت پذیرفته می‌شود", async () => {
    const r = await verifyWorkerPublished(URL, { attempts: 1, check: async () => ({ status: 200, snippet: `<title>${SITE_TITLE_MARKER} · صرافی</title>` }) });
    expect(r.ok).toBe(true);
  });
  it("صفحهٔ خالی Cloudflare شکست حساب می‌شود، نه موفقیت", async () => {
    const r = await verifyWorkerPublished(URL, { attempts: 2, delayMs: 0, check: async () => ({ status: 200, snippet: "There is nothing here yet" }) });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("صفحهٔ سایت نبود");
  });
  it("خطای شبکه و کد HTTP غیر ۲۰۰ هم شکست است", async () => {
    const r = await verifyWorkerPublished(URL, { attempts: 1, check: async () => { throw new Error("offline"); } });
    expect(r.ok).toBe(false);
    const r2 = await verifyWorkerPublished(URL, { attempts: 1, check: async () => ({ status: 404, snippet: "" }) });
    expect(r2.ok).toBe(false);
    expect(r2.message).toContain("404");
  });
});
