/** تبدیل تاریخ میلادی ↔ هجری شمسی (الگوریتم استاندارد، بدون وابستگی) */
import { faDigits, persianDigitsEnabled } from "./format";
import { t } from "../i18n/runtime";

const breaks = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];

function jalCal(jy: number) {
  const bl = breaks.length;
  const gy = jy + 621;
  let leapJ = -14;
  let jp = breaks[0];
  let jump = 0;
  for (let i = 1; i < bl; i++) {
    const jm = breaks[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  let leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

function div(a: number, b: number) { return ~~(a / b); }
function mod(a: number, b: number) { return a - ~~(a / b) * b; }
function g2d(gy: number, gm: number, gd: number) {
  let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4) + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}
function d2g(jdn: number) {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}
function j2d(jy: number, jm: number, jd: number) {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}
function d2j(jdn: number) {
  const gy = d2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy);
  let jdn1f = g2d(gy, 3, r.march);
  let k = jdn - jdn1f;
  if (k >= 0) {
    if (k <= 185) return { jy, jm: 1 + div(k, 31), jd: mod(k, 31) + 1 };
    k -= 186;
  } else {
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  return { jy, jm: 7 + div(k, 30), jd: mod(k, 30) + 1 };
}

export const JALALI_MONTHS = ["حمل", "ثور", "جوزا", "سرطان", "اسد", "سنبله", "میزان", "عقرب", "قوس", "جدی", "دلو", "حوت"];
export const WEEK_DAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];

export function gregorianToJalali(gy: number, gm: number, gd: number) {
  return d2j(g2d(gy, gm, gd));
}
export function jalaliToGregorian(jy: number, jm: number, jd: number) {
  return d2g(j2d(jy, jm, jd));
}

export function parseDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return isNaN(+value) ? null : value;
  const s = String(value).trim().replace(" ", "T");
  const d = new Date(s);
  if (!isNaN(+d)) return d;
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return null;
}

export function toJalali(value: string | Date | null | undefined, withTime = false): string {
  return formatCalendarDate(value, { withTime });
}

export function toJalaliLong(value: string | Date | null | undefined): string {
  return formatCalendarDate(value, { long: true });
}

export function todayJalali(): string {
  return formatCalendarDate(todayIso());
}

/** اولین/آخرین روز ماهِ تاریخ داده‌شده (بر اساس تقویم انتخاب‌شده) به شکل YYYY-MM-DD میلادی */
export function monthRange(d: Date | string = new Date()): [string, string] {
  const iso = typeof d === "string" ? d.slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const t = isoToCalendar(iso) || todayCalendar();
  return [
    calendarToIso({ y: t.y, m: t.m, d: 1 }),
    calendarToIso({ y: t.y, m: t.m, d: monthLength(t.y, t.m) }),
  ];
}

export function addDays(iso: string, days: number): string {
  const d = parseDate(iso) || new Date();
  d.setDate(d.getDate() + days);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}


/* ================================================================== */
/* Calendar / clock / time-zone display settings                      */
/* ================================================================== */

export type CalendarKind = "jalali" | "gregorian" | "hijri";
export type ClockKind = "24" | "12";

export interface DisplaySettings {
  calendar: CalendarKind;
  clock: ClockKind;
  timezone: string;
}

const DEFAULT_DISPLAY: DisplaySettings = { calendar: "jalali", clock: "24", timezone: "Asia/Kabul" };
let DISPLAY: DisplaySettings = { ...DEFAULT_DISPLAY };

export const TIMEZONE_IDS = [
  "Asia/Kabul", "Asia/Tehran", "Asia/Dubai", "Asia/Karachi", "Asia/Tashkent",
  "Asia/Riyadh", "Asia/Istanbul", "UTC", "Europe/London", "America/New_York",
] as const;

export function setDisplaySettings(patch: Partial<DisplaySettings>): void {
  const next = { ...DISPLAY, ...patch };
  if (!["jalali", "gregorian", "hijri"].includes(next.calendar)) next.calendar = "jalali";
  if (next.clock !== "12" && next.clock !== "24") next.clock = "24";
  if (!next.timezone) next.timezone = DEFAULT_DISPLAY.timezone;
  DISPLAY = next;
}

export function getDisplaySettings(): DisplaySettings { return { ...DISPLAY }; }

const HIJRI_MONTHS = [
  "محرم", "صفر", "ربیع‌الاول", "ربیع‌الثانی", "جمادی‌الاول", "جمادی‌الثانی",
  "رجب", "شعبان", "رمضان", "شوال", "ذی‌القعده", "ذی‌الحجه",
];
const GREGORIAN_MONTHS = [
  "جنوری", "فبروری", "مارچ", "اپریل", "می", "جون",
  "جولای", "اگست", "سپتمبر", "اکتوبر", "نومبر", "دسمبر",
];
export const WEEK_DAYS_SAT = ["شنبه", "یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه"];

export type CalendarParts = { y: number; m: number; d: number };

function clampInt(n: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, Math.trunc(n))); }
function pad2(n: number) { return String(n).padStart(2, "0"); }
function withDigits(s: string) { return persianDigitsEnabled() && /[0-9]/.test(s) ? faDigits(s) : s; }

const ZONED_FORMATS = new Map<string, Intl.DateTimeFormat>();
function zonedFormat(timeZone: string): Intl.DateTimeFormat {
  let f = ZONED_FORMATS.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    ZONED_FORMATS.set(timeZone, f);
  }
  return f;
}

function zonedParts(d: Date): { y: number; m: number; d: number; hh: number; mm: number } {
  try {
    const parts = zonedFormat(DISPLAY.timezone).formatToParts(d);
    const get = (k: string) => Number(parts.find((p) => p.type === k)?.value || 0);
    return { y: get("year"), m: get("month"), d: get("day"), hh: get("hour"), mm: get("minute") };
  } catch {
    return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), hh: d.getHours(), mm: d.getMinutes() };
  }
}

/* --- Julian day helpers (Gregorian ↔ JDN ↔ Hijri civil) --- */
function gregorianToJdn(y: number, m: number, d: number): number {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
}

function jdnToGregorian(jdn: number): { y: number; m: number; d: number } {
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor(146097 * b / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor(1461 * d / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return {
    y: 100 * b + d - 4800 + Math.floor(m / 10),
    m: m + 3 - 12 * Math.floor(m / 10),
    d: e - Math.floor((153 * m + 2) / 5) + 1,
  };
}

const ISLAMIC_EPOCH = 1948439;
function islamicToJdn(y: number, m: number, d: number): number {
  return d + Math.ceil(29.5 * (m - 1)) + (y - 1) * 354 + Math.floor((3 + 11 * y) / 30) + ISLAMIC_EPOCH - 1;
}
function jdnToIslamic(jdn: number): { y: number; m: number; d: number } {
  let y = Math.floor((jdn - ISLAMIC_EPOCH) / 354.367) + 1;
  while (islamicToJdn(y + 1, 1, 1) <= jdn) y++;
  while (islamicToJdn(y, 1, 1) > jdn) y--;
  let m = 1;
  while (m < 12 && islamicToJdn(y, m + 1, 1) <= jdn) m++;
  return { y, m, d: jdn - islamicToJdn(y, m, 1) + 1 };
}
function currentGregorian(): { y: number; m: number; d: number } {
  const p = zonedParts(new Date());
  return { y: p.y, m: p.m, d: p.d };
}

export function isoFromParts(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function dateOnlyParts(value: string | Date | null | undefined): CalendarParts | null {
  if (!value) return null;
  if (value instanceof Date) return { y: value.getFullYear(), m: value.getMonth() + 1, d: value.getDate() };
  const m = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

export function fromGregorian(y: number, m: number, d: number): CalendarParts {
  if (DISPLAY.calendar === "gregorian") return { y, m, d };
  if (DISPLAY.calendar === "hijri") return jdnToIslamic(gregorianToJdn(y, m, d));
  const j = gregorianToJalali(y, m, d);
  return { y: j.jy, m: j.jm, d: j.jd };
}

export function toGregorian(parts: CalendarParts): { y: number; m: number; d: number } {
  if (DISPLAY.calendar === "gregorian") return parts;
  if (DISPLAY.calendar === "hijri") return jdnToGregorian(islamicToJdn(parts.y, parts.m, parts.d));
  const g = jalaliToGregorian(parts.y, parts.m, parts.d);
  return { y: g.gy, m: g.gm, d: g.gd };
}

export function calendarMonthNames(): string[] {
  if (DISPLAY.calendar === "gregorian") return GREGORIAN_MONTHS;
  if (DISPLAY.calendar === "hijri") return HIJRI_MONTHS;
  return JALALI_MONTHS;
}

export function monthLength(y: number, m: number): number {
  if (DISPLAY.calendar === "gregorian") return new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (DISPLAY.calendar === "hijri") {
    const next = m === 12 ? islamicToJdn(y + 1, 1, 1) : islamicToJdn(y, m + 1, 1);
    return next - islamicToJdn(y, m, 1);
  }
  if (m <= 6) return 31;
  if (m <= 11) return 30;
  const g = jalaliToGregorian(y, 12, 30);
  const back = gregorianToJalali(g.gy, g.gm, g.gd);
  return back.jy === y && back.jm === 12 && back.jd === 30 ? 30 : 29;
}

/** First day of week for a calendar month; 0 = Saturday (Afghan week). */
export function monthStartWeekday(y: number, m: number): number {
  const g = DISPLAY.calendar === "gregorian"
    ? { y, m, d: 1 }
    : DISPLAY.calendar === "hijri"
      ? jdnToGregorian(islamicToJdn(y, m, 1))
      : (() => { const x = jalaliToGregorian(y, m, 1); return { y: x.gy, m: x.gm, d: x.gd }; })();
  const dow = new Date(Date.UTC(g.y, g.m - 1, g.d)).getUTCDay();
  return (dow + 1) % 7;
}

export function todayCalendar(): CalendarParts {
  const g = currentGregorian();
  return fromGregorian(g.y, g.m, g.d);
}

export function todayIso(): string {
  const g = currentGregorian();
  return isoFromParts(g.y, g.m, g.d);
}

export function calendarToIso(p: CalendarParts): string {
  const g = toGregorian(p);
  return isoFromParts(g.y, g.m, g.d);
}

/** ارقام فارسی/عربی را به ارقام لاتین تبدیل می‌کند تا ورودی دستی تاریخ یکدست شود. */
export function normalizeDateDigits(value: string): string {
  return String(value || "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

/** نمونهٔ قالب تاریخِ تقویم فعال برای راهنمای ورودی دستی، مثلاً ۱۴۰۵/۰۹/۲۸. */
export function calendarInputExample(): string {
  const p = todayCalendar();
  return withDigits(`${p.y}/${pad2(p.m)}/${pad2(p.d)}`);
}

/**
 * تاریخ تایپ‌شده را به ISO میلادی تبدیل می‌کند.
 * ورودی می‌تواند ۱۴۰۵/۰۹/۲۸، 1405-9-28، 14050928 یا ISO میلادی 2026-12-19 باشد.
 * در تقویم شمسی/هجری، سال‌های چهاررقمیِ ۱۷۰۰ تا ۲۲۰۰ به‌صورت میلادی تفسیر می‌شوند
 * تا کاربر بتواند تاریخ میلادی را هم مستقیم تایپ کند.
 */
export function parseDateInput(text: string): string | null {
  const raw = normalizeDateDigits(text).trim();
  if (!raw) return null;
  const groups = raw.split(/[^0-9]+/).filter(Boolean);
  let y = 0, m = 0, d = 0;
  if (groups.length === 3) {
    [y, m, d] = groups.map(Number);
  } else {
    const compact = raw.replace(/[^0-9]/g, "");
    if (compact.length !== 8) return null;
    y = Number(compact.slice(0, 4));
    m = Number(compact.slice(4, 6));
    d = Number(compact.slice(6, 8));
  }
  if (!y || m < 1 || m > 12 || d < 1) return null;

  // ورودی میلادی در تقویم شمسی/هجری: سال‌های رایج میلادی را تشخیص می‌دهیم.
  if (DISPLAY.calendar !== "gregorian" && y >= 1700 && y <= 2200) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return isoFromParts(y, m, d);
  }

  if (d > monthLength(y, m)) return null;
  return calendarToIso({ y, m, d });
}

export function isoToCalendar(iso: string | null | undefined): CalendarParts | null {
  const p = dateOnlyParts(iso);
  if (!p) return null;
  return fromGregorian(p.y, p.m, p.d);
}

function formatTime(hh: number, mm: number): string {
  if (DISPLAY.clock === "12") {
    const suffix = t(hh < 12 ? "ق.ظ" : "ب.ظ");
    const h = hh % 12 === 0 ? 12 : hh % 12;
    return withDigits(`${h}:${pad2(mm)} ${suffix}`);
  }
  return withDigits(`${pad2(hh)}:${pad2(mm)}`);
}

function formatCalendar(p: CalendarParts, long: boolean): string {
  const names = calendarMonthNames();
  if (long) return withDigits(`${p.d} ${names[p.m - 1] || ""} ${p.y}`);
  return withDigits(`${p.y}/${pad2(p.m)}/${pad2(p.d)}`);
}

function displayParts(value: string | Date | null | undefined): { cal: CalendarParts; hh: number; mm: number } | null {
  const only = dateOnlyParts(value);
  if (only) return { cal: fromGregorian(only.y, only.m, only.d), hh: 0, mm: 0 };
  const d = parseDate(value);
  if (!d) return null;
  const z = zonedParts(d);
  return { cal: fromGregorian(z.y, z.m, z.d), hh: z.hh, mm: z.mm };
}

export function formatCalendarDate(value: string | Date | null | undefined, opts: { long?: boolean; withTime?: boolean } = {}): string {
  const p = displayParts(value);
  if (!p) return "—";
  const text = formatCalendar(p.cal, !!opts.long);
  return opts.withTime ? `${text} ${formatTime(p.hh, p.mm)}` : text;
}

export function formatCalendarTime(value: string | Date | null | undefined): string {
  const p = displayParts(value);
  return p ? formatTime(p.hh, p.mm) : "—";
}

export function nowClock(): string {
  const z = zonedParts(new Date());
  return formatTime(z.hh, z.mm);
}

export function todayDisplayTime(): string {
  return `${formatCalendar(todayCalendar(), false)} ${nowClock()}`;
}

/** یک بازهٔ ماه جاری بر اساس تقویم انتخاب‌شده، به شکل ISO میلادی برای کوئری‌ها */
export function calendarMonthRange(): [string, string] {
  const t = todayCalendar();
  return [
    calendarToIso({ y: t.y, m: t.m, d: 1 }),
    calendarToIso({ y: t.y, m: t.m, d: monthLength(t.y, t.m) }),
  ];
}
