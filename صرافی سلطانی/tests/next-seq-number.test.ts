import { describe, it, expect } from "vitest";
import { nextSeqNumber } from "../src/lib/format";

describe("nextSeqNumber (شماره حواله بعدی)", () => {
  it("ارقام انگلیسی را افزایش می‌دهد", () => {
    expect(nextSeqNumber("123")).toBe("124");
  });
  it("ارقام فارسی و عربی را افزایش می‌دهد", () => {
    expect(nextSeqNumber("۱۲۳")).toBe("124");
    expect(nextSeqNumber("١٢٣")).toBe("124");
  });
  it("مقدار خالی یا غیرعددی رشته‌ی خالی می‌دهد و NaN نمی‌سازد", () => {
    expect(nextSeqNumber("")).toBe("");
    expect(nextSeqNumber(undefined)).toBe("");
    expect(nextSeqNumber("A-12")).toBe("");
    expect(nextSeqNumber("12.5")).toBe("");
    expect(nextSeqNumber("NaN")).toBe("");
  });
});
