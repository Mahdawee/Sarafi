import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { nowSql, todaySql } from "../src/db/util";

// کاربر در کابل است (UTC+4:30). تاریخ امروز باید تاریخ محلی باشد، نه UTC.
// ساعت ۲۰:۳۰ UTC همان ۰۱:۰۰ روز بعد در کابل است (UTC+4:30)؛ بررسی می‌کند که تاریخ یک روز عقب نماند.
describe("تاریخ محلی برای ثبت قیدها", () => {
  const oldTz = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Asia/Kabul";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T20:30:00Z"));
  });
  afterAll(() => {
    vi.useRealTimers();
    if (oldTz === undefined) delete process.env.TZ; else process.env.TZ = oldTz;
  });

  it("todaySql تاریخ محلی کابل را برمی‌گرداند (نه UTC)", () => {
    expect(todaySql()).toBe("2026-12-20");
  });

  it("nowSql زمان محلی کابل را برمی‌گرداند", () => {
    expect(nowSql()).toBe("2026-12-20 01:00:00");
  });
});
