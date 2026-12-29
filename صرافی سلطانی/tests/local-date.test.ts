import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { nowSql, todaySql } from "../src/db/util";

// کاربر در کابل است (UTC+4:30). تاریخ قیدها باید تاریخ محلی باشد، نه UTC؛
// در فاصلهٔ ۰۰:۰۰ تا ۰۴:۳۰ محلی، تاریخ UTC یک روز عقب است.
// این آزمون مستقل از زمان‌زونِ ماشین اجرا می‌شود (CI معمولاً UTC است).
describe("تاریخ محلی برای ثبت قیدها", () => {
  it("todaySql و nowSql با ساعت محلی کار می‌کنند (نیمه‌شب محلی)", () => {
    const localMidnight = new Date(2026, 11, 20, 0, 30); // ۲۰ دسامبر، ۰۰:۳۰ محلی
    expect(todaySql(localMidnight)).toBe("2026-12-20");
    expect(nowSql(localMidnight)).toBe("2026-12-20 00:30:00");
  });

  it("مسیر وارد کردن داده‌های قدیمی از toISOString (UTC) برای تاریخ استفاده نمی‌کند", () => {
    const legacy = readFileSync(resolve(__dirname, "../src/db/legacy.ts"), "utf8");
    expect(legacy).not.toMatch(/toISOString\(\)\.slice\(0,\s*10\)/);
    expect(legacy).not.toMatch(/new Date\(\)\.toISOString\(\)\.slice\(0,\s*19\)/);
  });
});
