import { afterEach, describe, expect, it } from "vitest";
import {
  calendarToIso, formatCalendarDate, fromGregorian, getDisplaySettings, isoToCalendar,
  monthLength, setDisplaySettings, todayIso,
} from "../src/lib/jalali";

afterEach(() => setDisplaySettings({ calendar: "jalali", clock: "24", timezone: "Asia/Kabul" }));

describe("تنظیم تقویم و ساعت", () => {
  it("تاریخ میلادی را به شمسی، میلادی و قمری تبدیل می‌کند", () => {
    setDisplaySettings({ calendar: "jalali" });
    expect(formatCalendarDate("2024-03-20")).toBe("1403/01/01");
    setDisplaySettings({ calendar: "gregorian" });
    expect(formatCalendarDate("2024-03-20")).toBe("2024/03/20");
    setDisplaySettings({ calendar: "hijri" });
    const h = isoToCalendar("2024-03-20");
    expect(h).not.toBeNull();
    expect(h!.y).toBeGreaterThan(1440);
  });

  it("رفت‌وبرگشت روزها در هر سه تقویم دقیق است", () => {
    for (const calendar of ["jalali", "gregorian", "hijri"] as const) {
      setDisplaySettings({ calendar });
      for (let i = 0; i < 400; i++) {
        const g = new Date(Date.UTC(2020, 0, 1 + i * 5));
        const iso = `${g.getUTCFullYear()}-${String(g.getUTCMonth() + 1).padStart(2, "0")}-${String(g.getUTCDate()).padStart(2, "0")}`;
        const c = isoToCalendar(iso)!;
        expect(calendarToIso(c)).toBe(iso);
      }
    }
  });

  it("طول ماه و سال کبیسه را درست می‌دهد", () => {
    setDisplaySettings({ calendar: "jalali" });
    expect(monthLength(1403, 1)).toBe(31);
    expect(monthLength(1403, 12)).toBe(30);
    expect(monthLength(1404, 12)).toBe(29);
    setDisplaySettings({ calendar: "gregorian" });
    expect(monthLength(2024, 2)).toBe(29);
    expect(monthLength(2025, 2)).toBe(28);
    setDisplaySettings({ calendar: "hijri" });
    for (const y of [1445, 1446, 1447]) {
      const total = Array.from({ length: 12 }, (_, i) => monthLength(y, i + 1)).reduce((a, b) => a + b, 0);
      expect([354, 355]).toContain(total);
      expect(Array.from({ length: 12 }, (_, i) => monthLength(y, i + 1)).every((n) => n === 29 || n === 30)).toBe(true);
    }
  });

  it("ساعت ۱۲/۲۴ و منطقهٔ زمانی را در قالب اعمال می‌کند", () => {
    setDisplaySettings({ calendar: "gregorian", clock: "24", timezone: "UTC" });
    expect(formatCalendarDate("2024-03-20 01:05:00", { withTime: true })).toContain("01:05");
    setDisplaySettings({ clock: "12" });
    expect(formatCalendarDate("2024-03-20 13:05:00", { withTime: true })).toContain("1:05");
    expect(formatCalendarDate("2024-03-20 13:05:00", { withTime: true })).toContain("ب.ظ");
  });

  it("تاریخ امروز بر اساس تقویم انتخاب‌شده ساخته می‌شود", () => {
    setDisplaySettings({ calendar: "gregorian", timezone: "Asia/Kabul" });
    expect(todayIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(getDisplaySettings().timezone).toBe("Asia/Kabul");
    const t = isoToCalendar(todayIso())!;
    setDisplaySettings({ calendar: "jalali" });
    const j = fromGregorian(new Date(todayIso()).getFullYear(), new Date(todayIso()).getMonth() + 1, new Date(todayIso()).getDate());
    expect(j.y).toBeGreaterThan(1300);
    expect(t).not.toBeNull();
  });
});
