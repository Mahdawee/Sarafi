import { describe, expect, it } from "vitest";
import { isCurrencyHidden, sortCurrencies } from "../src/lib/prefs";

describe("ترتیب و پنهان‌سازی اسعار", () => {
  const list = [
    { uid: "crc-c", id: 3, name: "تومان" },
    { uid: "crc-a", id: 1, name: "دالر", is_high: "yes" },
    { uid: "crc-b", id: 2, name: "کلدار", is_high: "no" },
  ];

  it("ترتیب سفارشی را در همه‌جا اعمال می‌کند و بقیه را بعد از آن می‌آورد", () => {
    const sorted = sortCurrencies(list, ["crc-b", "crc-a"]);
    expect(sorted.map((c) => c.uid)).toEqual(["crc-b", "crc-a", "crc-c"]);
  });

  it("بدون ترتیب سفارشی، ارزهای بالاتر از دالر اول می‌آیند", () => {
    const sorted = sortCurrencies(list, []);
    expect(sorted.map((c) => c.uid)).toEqual(["crc-a", "crc-b", "crc-c"]);
  });

  it("ارز پنهان با همهٔ شکل‌های ذخیره‌شده تشخیص داده می‌شود", () => {
    expect(isCurrencyHidden({ is_hide: "yes" })).toBe(true);
    expect(isCurrencyHidden({ is_hide: 1 })).toBe(true);
    expect(isCurrencyHidden({ is_hide: "no" })).toBe(false);
    expect(isCurrencyHidden({})).toBe(false);
  });
});
