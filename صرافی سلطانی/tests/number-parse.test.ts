import { describe, expect, it } from "vitest";
import { toNum } from "../src/db/util";
import { num } from "../src/lib/format";

// ورودی‌های کاربر: ارقام فارسی/عربی، جداکننده اعشار فارسی/عربی، علامت منفی یونیکد.
const cases: Array<[string, number]> = [
  ["1234.5", 1234.5],
  ["1,234.5", 1234.5],
  ["۱۲٫۵", 12.5],          // جداکننده اعشار عربی U+066B
  ["١٢٫٥", 12.5],          // با ارقام عربی
  ["۱٬۲۳۴٫۵۰", 1234.5],    // جداکننده هزارگان عربی + اعشار
  ["−3", -3],              // علامت منفی یونیکد U+2212
  ["–3.25", -3.25],        // خط تیره کوتاه U+2013
  ["-7", -7],
  ["۶۵۰۰", 6500],
  ["", 0],
];

describe("تبدیل ورودی عددی", () => {
  for (const [input, expected] of cases) {
    it(`toNum(${JSON.stringify(input)}) = ${expected}`, () => {
      expect(toNum(input)).toBe(expected);
    });
    it(`num(${JSON.stringify(input)}) = ${expected}`, () => {
      expect(num(input)).toBe(expected);
    });
  }
});
