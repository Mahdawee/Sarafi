import { describe, it, expect } from "vitest";
import { dailyExchangeUsd } from "../src/db/accounting";

const cur = (uid: string, usd_rate: number, is_high = false) => ({ uid, usd_rate, is_high }) as any;
const cmap = new Map<string, any>([
  ["USD", cur("USD", 1)],
  ["AFN", cur("AFN", 66.2)],
]);

describe("dailyExchangeUsd (گزارش روزانهٔ تبادله به معادل دالر)", () => {
  it("مبالغ ارزهای مختلف را جدا تبدیل و جمع می‌کند، نه جمع خام", () => {
    const rows = dailyExchangeUsd(
      [
        // خرید ۶۶٫۲ افغانی با فروش ۱ دالر
        { date: "2026-05-01", pc: "AFN", sc: "USD", cnt: 1, purchase: 66.2, sale: 1, profit: 0 },
        // خرید ۲ دالر با فروش ۱۳۲٫۴ افغانی
        { date: "2026-05-01", pc: "USD", sc: "AFN", cnt: 1, purchase: 2, sale: 132.4, profit: 0 },
      ],
      cmap
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].cnt).toBe(2);
    expect(rows[0].purchase).toBeCloseTo(1 + 2, 6); // 66.2/66.2 + 2
    expect(rows[0].sale).toBeCloseTo(1 + 2, 6); // 1 + 132.4/66.2
  });

  it("مفاد را با ارز خرید تبدیل می‌کند (مانند مفاد / نقص)", () => {
    const rows = dailyExchangeUsd(
      [{ date: "2026-05-02", pc: "AFN", sc: "USD", cnt: 1, purchase: 0, sale: 0, profit: 662 }],
      cmap
    );
    expect(rows[0].profit).toBeCloseTo(10, 6); // 662 AFN = 10 USD
  });

  it("روزها را نزولی و هر روز را یک‌بار برمی‌گرداند", () => {
    const rows = dailyExchangeUsd(
      [
        { date: "2026-05-01", pc: "USD", sc: "USD", cnt: 1, purchase: 5, sale: 5, profit: 0 },
        { date: "2026-05-03", pc: "USD", sc: "USD", cnt: 2, purchase: 7, sale: 7, profit: 0 },
        { date: "2026-05-03", pc: "USD", sc: "USD", cnt: 1, purchase: 1, sale: 1, profit: 0 },
      ],
      cmap
    );
    expect(rows.map((r) => r.date)).toEqual(["2026-05-03", "2026-05-01"]);
    expect(rows[0].cnt).toBe(3);
    expect(rows[0].purchase).toBe(8);
  });

  it("ارز ناشناخته صفر می‌شود و مقدار متنی را هم می‌خواند", () => {
    const rows = dailyExchangeUsd(
      [{ date: "2026-05-04", pc: "XXX", sc: "USD", cnt: 1, purchase: "100" as any, sale: "3", profit: 0 }],
      cmap
    );
    expect(rows[0].purchase).toBe(0);
    expect(rows[0].sale).toBe(3);
  });
});
