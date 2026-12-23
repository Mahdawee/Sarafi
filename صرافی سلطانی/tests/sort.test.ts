import { describe, expect, it } from "vitest";
import { compareValues } from "../src/lib/sortValue";
import { listOrderBy } from "../src/lib/listSort";

describe("مرتب‌سازی ستون‌های عددی", () => {
  it("عدد ۱۲۵۴ بعد از ۱۲۵۳ می‌آید، نه قبل از آن", () => {
    expect(compareValues("1254", "1253")).toBeGreaterThan(0);
    expect(compareValues("1253", "1254")).toBeLessThan(0);
    expect(compareValues(1254, 1253)).toBeGreaterThan(0);
  });

  it("ارقام فارسی/عربی و جداکنندهٔ هزار را عددی می‌خواند", () => {
    expect(compareValues("۱٬۲۵۴", "۱۲۵۳")).toBeGreaterThan(0);
    expect(compareValues("١٢٥٤", "١٢٥٣")).toBeGreaterThan(0);
    expect(compareValues("1,254.50", "1,253.99")).toBeGreaterThan(0);
  });

  it("متن‌ها را با مقایسهٔ طبیعی و امن مقایسه می‌کند", () => {
    expect(compareValues("شماره ۱۰", "شماره ۲")).toBeGreaterThan(0);
    expect(compareValues("", "5")).toBeLessThan(0);
  });

  it("فقط ستون‌های مجاز را به ORDER BY می‌برد و کلید ناشناخته را نادیده می‌گیرد", () => {
    const cols = { recieved_amount: "CAST(j.recieved_amount AS REAL)" };
    expect(listOrderBy("recieved_amount", "asc", cols, "j.id", "ORDER BY j.id DESC"))
      .toBe("ORDER BY CAST(j.recieved_amount AS REAL) ASC, j.id ASC");
    expect(listOrderBy("recieved_amount; DROP TABLE journal", "desc", cols, "j.id", "ORDER BY j.id DESC"))
      .toBe("ORDER BY j.id DESC");
  });
});
