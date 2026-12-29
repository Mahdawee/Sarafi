// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  migrateSupervisorConfig, getSupervisorConfig, saveSupervisorConfig, setTargetEnabled, startAutoSync,
  CLOUDFLARE_WORKFLOW, PAGES_WORKFLOW, DEFAULT_INTERVAL_MIN,
} from "../src/lib/supervisorPublisher";

const root = resolve(__dirname, "../..");

describe("مهاجرت تنظیمات ناظر به سه مسیر مستقل", () => {
  beforeEach(() => localStorage.clear());

  it("نسخهٔ قبلی با GitHub خاموش: هر دو مسیر ابری خاموش می‌مانند و پوشه حفظ می‌شود", () => {
    const c = migrateSupervisorConfig({ folder: "D:\\site", github: false, autoEnabled: true, intervalMin: 15 });
    expect(c.folder).toBe("D:\\site");
    expect(c.github.enabled).toBe(false);
    expect(c.cloudflare.enabled).toBe(false);
    expect(c.local.enabled).toBe(true);
    expect(c.local.intervalMin).toBe(15);
  });

  it("نسخهٔ قبلی با GitHub روشن: Cloudflare هم روشن می‌شود تا رفتار قبلی حفظ شود", () => {
    const c = migrateSupervisorConfig({ folder: "x", github: true, intervalMin: 30 });
    expect(c.github).toEqual({ enabled: true, intervalMin: 30 });
    expect(c.cloudflare).toEqual({ enabled: true, intervalMin: 30 });
  });

  it("فاصلهٔ نامعتبر در شکل قدیمی به پیش‌فرض برمی‌گردد", () => {
    const c = migrateSupervisorConfig({ folder: "x", github: true, intervalMin: 7 });
    expect(c.github.intervalMin).toBe(DEFAULT_INTERVAL_MIN);
  });

  it("داده‌های خراب یا خالی به تنظیم پیش‌فرض تبدیل می‌شوند", () => {
    expect(migrateSupervisorConfig(null).folder).toBe("");
    expect(migrateSupervisorConfig("oops").github.enabled).toBe(false);
    expect(getSupervisorConfig().cloudflare.enabled).toBe(false);
  });

  it("شکل جدید بدون تغییر خوانده می‌شود", () => {
    saveSupervisorConfig({ github: { enabled: true, intervalMin: 10 }, cloudflare: { enabled: false, intervalMin: 60 } });
    const c = getSupervisorConfig();
    expect(c.github).toEqual({ enabled: true, intervalMin: 10 });
    expect(c.cloudflare).toEqual({ enabled: false, intervalMin: 60 });
  });

  it("مسیر Cloudflare خاموش نمی‌تواند خودکار شروع شود", () => {
    const r = startAutoSync("cloudflare");
    expect(r.ok).toBe(false);
  });

  it("روشن و خاموش کردن یک مسیر بقیه را تغییر نمی‌دهد", () => {
    saveSupervisorConfig({ folder: "x" });
    setTargetEnabled("github", true);
    setTargetEnabled("cloudflare", false);
    const c = getSupervisorConfig();
    expect(c.github.enabled).toBe(true);
    expect(c.cloudflare.enabled).toBe(false);
  });
});

describe("workflow های انتشار جدا هستند", () => {
  const pages = readFileSync(resolve(root, ".github/workflows/supervisor-pages.yml"), "utf8");
  const cf = readFileSync(resolve(root, ".github/workflows/supervisor-cloudflare.yml"), "utf8");

  it("نام فایل‌ها با آنچه برنامه صدا می‌زند یکی است", () => {
    expect(PAGES_WORKFLOW).toBe("supervisor-pages.yml");
    expect(CLOUDFLARE_WORKFLOW).toBe("supervisor-cloudflare.yml");
  });

  it("Pages هیچ مرحلهٔ Cloudflare ندارد و با تغییر داده منتشر می‌شود", () => {
    const jobs = pages.slice(pages.indexOf("jobs:"));
    expect(jobs).not.toMatch(/wrangler|cloudflare/i);
    expect(pages).toContain("branches:");
    expect(pages).toContain("supervisor-site/data/**");
  });

  it("Cloudflare فقط با workflow_dispatch اجرا می‌شود و secret ها را بررسی می‌کند", () => {
    expect(cf).toMatch(/on:\s*\n\s*workflow_dispatch:/);
    expect(cf).not.toMatch(/\bpush:/);
    expect(cf).toContain("CLOUDFLARE_API_TOKEN");
    expect(cf).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(cf).toContain("exit 1");
    expect(cf).not.toContain("continue-on-error");
  });
});
