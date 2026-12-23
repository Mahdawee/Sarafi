import { afterAll, beforeEach, expect, it } from "vitest";
import { calendarToIso, normalizeDateDigits, parseDateInput, setDisplaySettings } from "../src/lib/jalali";

beforeEach(() => setDisplaySettings({ calendar: "jalali" }));
afterAll(() => setDisplaySettings({ calendar: "jalali" }));

it("تاریخ شمسی را با ارقام فارسی/عربی و جداکننده‌های مختلف می‌پذیرد", () => {
  const expected = calendarToIso({ y: 1405, m: 1, d: 1 });
  expect(parseDateInput("۱۴۰۵/۰۱/۰۱")).toBe(expected);
  expect(parseDateInput("١٤٠٥-١-١")).toBe(expected);
  expect(parseDateInput("1405/01/01")).toBe(expected);
  expect(parseDateInput("14050101")).toBe(expected);
  expect(parseDateInput("1405 1 1")).toBe(expected);
});

it("تاریخ نامعتبر را رد می‌کند و روزهای ماه را دقیق می‌سنجد", () => {
  expect(parseDateInput("1405/13/01")).toBeNull();
  expect(parseDateInput("1405/00/01")).toBeNull();
  expect(parseDateInput("1405/01/32")).toBeNull();
  expect(parseDateInput("")).toBeNull();
  expect(parseDateInput("hello")).toBeNull();
  expect(parseDateInput("1405/12/29")).not.toBeNull();
});

it("ورودی میلادی را در تقویم شمسی هم تشخیص می‌دهد", () => {
  expect(parseDateInput("2026-12-19")).toBe("2026-12-19");
  expect(parseDateInput("20260229")).toBeNull();
  expect(parseDateInput("2026/12/19")).toBe("2026-12-19");
});

it("در تقویم میلادی، ورودی میلادی مستقیم تفسیر می‌شود", () => {
  setDisplaySettings({ calendar: "gregorian" });
  expect(parseDateInput("2026/12/19")).toBe("2026-12-19");
  expect(parseDateInput("2026/02/29")).toBeNull();
  expect(parseDateInput("1405/01/01")).toBe("1405-01-01");
});

it("ارقام فارسی و عربی را یکدست می‌کند", () => {
  expect(normalizeDateDigits("۱۴۰۵/٠١/٢٨")).toBe("1405/01/28");
});
