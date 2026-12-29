// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import {
  normalizeIntervalMin, getSupervisorConfig, saveSupervisorConfig, setAutoInterval, DEFAULT_INTERVAL_MIN, INTERVAL_OPTIONS_MIN,
} from "../src/lib/supervisorPublisher";

describe("فاصلهٔ ارسال خودکار", () => {
  beforeEach(() => localStorage.clear());

  it("مقدار پیش‌فرض ۵ دقیقه است", () => {
    expect(DEFAULT_INTERVAL_MIN).toBe(5);
    expect(getSupervisorConfig().local.intervalMin).toBe(5);
    expect(getSupervisorConfig().github.intervalMin).toBe(5);
    expect(getSupervisorConfig().cloudflare.intervalMin).toBe(5);
  });

  it("فقط فاصله‌های مجاز پذیرفته می‌شوند", () => {
    for (const m of INTERVAL_OPTIONS_MIN) expect(normalizeIntervalMin(m)).toBe(m);
    expect(normalizeIntervalMin("10")).toBe(10);
    expect(normalizeIntervalMin(7)).toBe(5);
    expect(normalizeIntervalMin(0)).toBe(5);
    expect(normalizeIntervalMin(-3)).toBe(5);
    expect(normalizeIntervalMin(undefined)).toBe(5);
    expect(normalizeIntervalMin(NaN)).toBe(5);
  });

  it("مقدار ذخیره‌شدهٔ نامعتبر در خواندن اصلاح می‌شود", () => {
    localStorage.setItem("sarafi.supervisor.config.v2", JSON.stringify({ folder: "x", github: { enabled: true, intervalMin: 999 } }));
    const c = getSupervisorConfig();
    expect(c.github.intervalMin).toBe(5);
    expect(c.github.enabled).toBe(true);
    expect(c.folder).toBe("x");
  });

  it("ذخیرهٔ فاصلهٔ یک مسیر، بقیهٔ تنظیمات را حفظ می‌کند", () => {
    saveSupervisorConfig({ folder: "C:\\site", github: { enabled: true, intervalMin: 5 } });
    setAutoInterval("github", 15);
    const c = getSupervisorConfig();
    expect(c.github.intervalMin).toBe(15);
    expect(c.github.enabled).toBe(true);
    expect(c.folder).toBe("C:\\site");
    expect(c.cloudflare.intervalMin).toBe(5);
  });
});
