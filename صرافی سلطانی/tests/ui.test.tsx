// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it, vi } from "vitest";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot } from "react-dom/client";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import App from "../src/App";
import { all, first, installAdapter, run, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { createExchange } from "../src/db/accounting";
import { importSqlDump } from "../src/db/sql-import";
import { ensureDefaultAdmin } from "../src/db/auth";
import { setSession } from "../src/state/session";
import { makeOwnerActivation, saveOwnerActivation } from "../src/license/license";
import { setLang, t } from "../src/i18n/runtime";
import { calendarToIso, formatCalendarDate, setDisplaySettings } from "../src/lib/jalali";

class NodeAdapter implements SqlAdapter {
  readonly kind = "browser" as const;
  constructor(private db: any) {}
  async all<T = any>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const st = this.db.prepare(sql);
    try { if (params.length) st.bind(params as any[]); const out: T[] = []; while (st.step()) out.push(st.getAsObject() as T); return out; }
    finally { st.free(); }
  }
  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    if (params.length) { const st = this.db.prepare(sql); try { st.bind(params as any[]); st.step(); } finally { st.free(); } }
    else this.db.run(sql);
    const r = this.db.exec("SELECT last_insert_rowid() AS id");
    return { changes: this.db.getRowsModified(), lastInsertRowid: r.length ? Number(r[0].values[0][0]) : 0 };
  }
  async exec(sql: string) { this.db.run(sql); }
  async begin() { this.db.run("BEGIN"); }
  async commit() { this.db.run("COMMIT"); }
  async rollback() { try { this.db.run("ROLLBACK"); } catch { /* noop */ } }
  async persist() {}
  async fileBytes() { return this.db.export(); }
  async close() { this.db.close(); }
}

let root: any;
let container: HTMLDivElement;

/**
 * انتظار تا پایداری رندر: حداقل `ms` و حداکثر ~۱٫۵ ثانیه، و تا وقتی DOM
 * دیگر تغییر نکرده. (روی CI کندِ ویندوز، تأخیر ثابت ۱۲۰ms برای رندر کافی نبود.)
 */
async function settle(ms = 120) {
  const start = Date.now();
  let last = "";
  let stable = 0;
  while (Date.now() - start < 1500) {
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const now = container ? container.innerHTML : "";
    if (Date.now() - start >= ms) {
      stable = now === last ? stable + 1 : 0;
      if (stable >= 2) return;
    }
    last = now;
  }
}

/** بخش‌های جمع‌شوندهٔ فرم مشتری را برای ادعاها باز می‌کند (پیش‌فرض بسته‌اند). */
async function expandSections(rootEl: ParentNode) {
  const heads = Array.from(rootEl.querySelectorAll<HTMLButtonElement>(".fsec-head"));
  for (const h of heads) {
    if (!h.closest(".fsec")?.classList.contains("open")) {
      await act(async () => { h.click(); });
    }
  }
}

async function go(hash: string) {
  await act(async () => { window.location.hash = hash; window.dispatchEvent(new HashChangeEvent("hashchange")); });
  await settle(170);
}

beforeAll(async () => {
  const SQL = await initSqlJs();
  await installAdapter(new NodeAdapter(new SQL.Database()));
  await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
  // دیتای آزمون ۴۴۹ مشتری دارد (فراتر از سقف نسخهٔ رایگان)؛ لایسنس owner فعال می‌کنیم.
  saveOwnerActivation(makeOwnerActivation());
  await ensureDefaultAdmin();
  const admin = await (await import("../src/db/database")).first<any>(`SELECT * FROM users LIMIT 1`);
  setSession({ id: admin.id, uid: admin.uid, name: admin.name, username: admin.username, role: "admin", branch_id: admin.branch_id || "" });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<App />); });
  await settle(600);
}, 60000);

afterAll(async () => { try { await act(async () => root?.unmount()); } catch { /* noop */ } });

it("صفحهٔ اصلی و داشبورد رندر می‌شود", async () => {
  const text = document.body.textContent || "";
  expect(text).toContain("صرافی سلطانی");
  expect(text.length).toBeGreaterThan(200);
});

it("همهٔ صفحات بدون خطا باز می‌شوند", async () => {
  const routes = ["#/journal", "#/sent", "#/received", "#/exchange", "#/transactions", "#/customers", "#/customers/new",
    "#/cheques", "#/expenses", "#/accounts", "#/currencies", "#/activity",
    "#/roznamcha", "#/reports", "#/settings",
    "#/reports?tab=statement", "#/reports?tab=dollar", "#/reports?tab=branches",
    "#/reports?tab=mashkok", "#/reports?tab=hawala", "#/reports?tab=daily"];
  for (const r of routes) {
    await go(r);
    const txt = document.body.textContent || "";
    expect(txt.length, r).toBeGreaterThan(80);
    expect(txt, `${r} undefined`).not.toContain("undefined");
    expect(txt, `${r} NaN`).not.toMatch(/NaN|Infinity/);
  }

  const cust = await first<any>(`SELECT uid FROM customers WHERE COALESCE(is_customer,'yes')='yes' LIMIT 1`);
  await go(`#/customers/${cust.uid}`);
  const profile = document.body.textContent || "";
  expect(profile.length).toBeGreaterThan(200);
  expect(profile).not.toContain("undefined");
}, 60000);

it("دکمهٔ تأیید گروهی انتقالات در لیست و تنظیمات حسابداری دیده می‌شود", async () => {
  await go("#/transactions");
  expect(document.body.textContent || "").toContain("تأیید انتقالات");
  await go("#/settings?tab=accounting");
  const txt = document.body.textContent || "";
  expect(txt).toContain("تأیید تمام انتقالات پایگاه داده");
  expect(txt).toContain("در انتظار تأیید");
  expect(txt).not.toContain("undefined");
});

it("ردیف‌های حواله رنگ وضعیت و نوار اجرای گروهی دارند", async () => {
  await go("#/received");
  expect(container.querySelector(".bulk-pass-bar")).toBeTruthy();
  expect(container.querySelectorAll("tbody tr.row-passed").length).toBeGreaterThan(0);
  expect(container.querySelector("thead .rec-pick")).toBeTruthy();
  expect(container.querySelector("thead .rec-pick-control .rec-pick-mark")).toBeTruthy();
  // در دادهٔ نمونه همهٔ حواله‌های دریافتی پاس شده‌اند؛ بنابراین چک‌باکس ردیف نداریم
  // ولی جای خالی هم‌اندازهٔ چک‌باکس می‌ماند تا شماره‌های ردیف هم‌تراز بمانند.
  expect(container.querySelectorAll("tbody .rec-pick").length).toBe(0);
  expect(container.querySelectorAll("tbody .rec-pick-gap").length).toBeGreaterThan(0);

  await go("#/sent");
  expect(container.querySelectorAll("tbody tr.row-passed, tbody tr.row-pending, tbody tr.row-cancelled").length).toBeGreaterThan(0);
});

it("چک‌باکس حوالهٔ در انتظار با کلیک پر می‌شود و جای خالی شماره‌ها هم‌تراز است", async () => {
  await run(`UPDATE recieved_hawala SET status='pending', cancelled='no' WHERE id=(SELECT id FROM recieved_hawala LIMIT 1)`);
  await go("#/received");
  const cb = container.querySelector("tbody .rec-pick") as HTMLInputElement;
  expect(cb).toBeTruthy();
  expect(cb.nextElementSibling?.classList.contains("rec-pick-mark")).toBe(true);
  await act(async () => { cb.click(); });
  await settle(60);
  expect(cb.checked).toBe(true);
  expect(cb.closest(".rec-pick-control")?.querySelector(".rec-pick-mark")).toBeTruthy();
  expect(container.querySelectorAll("tbody .rec-pick-gap").length).toBeGreaterThan(0);
  await run(`UPDATE recieved_hawala SET status='passed' WHERE id=(SELECT id FROM recieved_hawala WHERE status='pending' LIMIT 1)`);
});

it("پاپ‌آپ‌های پنج بخش ورودی بدون خطا باز می‌شوند", async () => {
  const cases: Array<[string, string]> = [
    ["#/journal?new=1", "مطلب ثبت شده در روزنامه"],
    ["#/transactions?new=1", "ورود معامله"],
    ["#/sent?new=1", "ورودی حواله های ارسالی"],
    ["#/received?new=1", "ورودی حواله های دریافتی"],
    ["#/exchange?new=1", "ورودی تبادل"],
  ];
  for (const [route, title] of cases) {
    await go(route);
    const txt = document.body.textContent || "";
    expect(txt, route).toContain(title);
    expect(txt, `${route} undefined`).not.toContain("undefined");
    expect(txt, `${route} NaN`).not.toMatch(/NaN|Infinity/);
  }
}, 60000);

it("فرم ثبت مشتری جدید فیلدهای صفحهٔ مرجع را دارد", async () => {
  await go("#/customers/new");
  await expandSections(container);
  const txt = document.body.textContent || "";
  for (const label of ["نام خانوادگی", "نمبر وتساپ", "نوعیت کارت هویت", "شماره کارت هویت",
    "تاریخ بعدی KYC", "کتگوری خطر", "عکس مشتری", "کپی تذکره", "کپی امضا",
    "موجودی قبلی برای انتقال حساب ها از کتاب به کامپیوتر", "تاریخ حساب افتتاحیه", "ادرس نمایندگی"]) {
    expect(txt, label).toContain(label);
  }
  // فرم باید شبکه‌ای باشد (نه یک فیلد در هر سطر) و همهٔ ۲۰ فیلد در گریدها باشند.
  const grids = container.querySelectorAll(".customer-form .entry-grid.entry-grid-4");
  expect(grids.length).toBe(3);
  expect(container.querySelectorAll(".customer-form .entry-grid.entry-grid-4 > .field").length).toBe(20);
}, 40000);

it("مودال ثبت مشتری همان جزئیات کامل صفحه را دارد و با Enter ذخیره می‌شود", async () => {
  await go("#/customers");
  await settle(450);
  const add = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => (b.textContent || "").includes("ثبت مشتری جدید"));
  expect(add).toBeTruthy();
  await act(async () => { add!.click(); });
  await settle(300);
  const modal = document.querySelector(".overlay .modal") as HTMLElement;
  expect(modal).toBeTruthy();
  await expandSections(modal);
  for (const label of ["ادرس نمایندگی", "عکس مشتری", "کپی تذکره",
    "تاریخ حساب افتتاحیه", "موجودی قبلی برای انتقال حساب‌ها از کتاب به کامپیوتر"]) {
    expect(modal.textContent || "", label).toContain(label);
  }
  const name = `آزمون Enter ${Date.now()}`;
  const input = modal.querySelector<HTMLInputElement>(".customer-form input.input")!;
  expect(input).toBeTruthy();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle(900);
  expect(document.querySelector(".overlay .modal")).toBeNull();
  const saved = await first<any>(`SELECT * FROM customers WHERE firstname=? ORDER BY id DESC LIMIT 1`, [name]);
  expect(saved?.uid).toBeTruthy();
}, 30000);

it("زبان رابط کاربری از نوار بالا به انگلیسی و پشتو عوض می‌شود", async () => {
  await go("#/");
  // زبان از منوی کاربر (بالا-چپ) انتخاب می‌شود.
  const userBtn = document.querySelector<HTMLElement>(".topbar-user");
  expect(userBtn).toBeTruthy();
  await act(async () => { userBtn!.click(); });
  await settle(60);
  const en = [...document.querySelectorAll(".lang-inline button")].find((b) => (b.textContent || "").includes("English")) as HTMLElement;
  expect(en).toBeTruthy();
  await act(async () => { en.click(); });
  await settle(500);
  expect(document.documentElement.dir).toBe("ltr");
  expect(document.documentElement.dataset.lang).toBe("en");
  const english = document.body.textContent || "";
  expect(english).toContain(t("داشبورد"));
  expect(english).not.toContain("undefined");
  expect(english).not.toContain("مدیریت حواله");
  await go("#/reports?tab=general");
  await settle(500);
  expect(document.body.textContent || "").toContain(t("ترازنامه عمومی"));
  await go("#/settings");
  expect(document.body.textContent || "").toContain(t("تنظیمات"));
  await go("#/customers");
  expect(document.body.textContent || "").toContain(t("لیست مشتریان"));

  await act(async () => { setLang("ps"); });
  await settle(500);
  expect(document.documentElement.dir).toBe("rtl");
  expect(document.documentElement.dataset.lang).toBe("ps");
  const pashto = document.body.textContent || "";
  expect(pashto).toContain(t("داشبورد"));
  expect(pashto).not.toContain("undefined");

  await act(async () => { setLang("fa"); });
  await settle(300);
  expect(document.documentElement.dir).toBe("rtl");
}, 40000);

it("فیلتر و تب صفحه پس از رفتن و برگشتن می‌ماند", async () => {
  await go("#/journal");
  const input = container.querySelector(".search-field input") as HTMLInputElement;
  expect(input).toBeTruthy();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "احمد");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(250);
  expect(input.value).toBe("احمد");

  await go("#/customers");
  await go("#/journal");
  const restored = container.querySelector(".search-field input") as HTMLInputElement;
  expect(restored.value).toBe("احمد");

  await go("#/roznamcha?view=ledger");
  await go("#/customers");
  await go("#/roznamcha");
  await settle(250);
  expect(window.location.hash).toContain("view=ledger");
}, 60000);

it("پنهان‌کردن و عرض ستون در جدول حواله‌های دریافتی درست اعمال می‌شود", async () => {
  await go("#/received");
  await settle(250);
  const table = container.querySelector<HTMLTableElement>("table.tbl-hawala");
  expect(table).toBeTruthy();
  const baseHeaders = Array.from(table!.tHead!.rows[0].cells).map((c) => (c.textContent || "").trim());
  // ستون‌های تکراری/بی‌مصرف نباید دوباره برگردند.
  expect(baseHeaders).not.toContain("حوالهٔ ارسالی");
  expect(baseHeaders).not.toContain("انتقال");
  expect(baseHeaders).not.toContain("به حساب");

  const menuBtn = container.querySelector<HTMLButtonElement>(".toolbar .col-menu-btn");
  expect(menuBtn).toBeTruthy();
  await act(async () => { menuBtn!.click(); });
  await settle(30);
  const menu = document.querySelector<HTMLElement>(".col-menu");
  expect(menu).toBeTruthy();
  const rows = Array.from(menu!.querySelectorAll<HTMLElement>(".col-row"));
  const findRow = (text: string) => rows.find((r) => (r.querySelector(".col-pick span")?.textContent || "").trim() === text)!;

  const dateCheck = findRow("تاریخ").querySelector<HTMLInputElement>("input[type=checkbox]")!;
  await act(async () => { dateCheck.click(); });
  await settle(80);
  const headerCells = Array.from(table!.tHead!.rows[0].cells);
  expect(headerCells[1].classList.contains("row-hidden")).toBe(true);
  expect(Array.from(table!.tBodies[0].rows[0].cells)[1].classList.contains("row-hidden")).toBe(true);
  expect(headerCells.length).toBe(21);
  // colspan ردیف جمع باید با ستون پنهان هماهنگ بماند (۹ ستون اول منهای تاریخ).
  expect(table!.tFoot!.rows[0].cells[0].colSpan).toBe(8);

  const widthInput = findRow("فرستنده").querySelector<HTMLInputElement>(".col-width input")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(widthInput, "120");
    widthInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(80);
  expect(table!.classList.contains("cols-sized")).toBe(true);
  expect((headerCells[4] as HTMLElement).style.width).toBe("120px");
  expect((headerCells[4] as HTMLElement).style.minWidth).toBe("0px");

  await act(async () => {
    const reset = menu!.querySelectorAll<HTMLButtonElement>(".col-actions button");
    reset[0].click(); // نمایش همه
    reset[1].click(); // عرض پیش‌فرض
  });
  await settle(60);
  localStorage.removeItem("soltani.columns.v2");
});

it("تنظیم ستون‌های جدول ثبت چندگانهٔ حوالهٔ دریافتی اعمال می‌شود", async () => {
  await go("#/customers");
  await go("#/received?new=1");
  await settle(250);
  const tools = document.querySelector<HTMLElement>(".entry-table-tools");
  expect(tools).toBeTruthy();
  const menuBtn = tools!.querySelector<HTMLButtonElement>(".col-menu-btn")!;
  await act(async () => { menuBtn.click(); });
  await settle(30);
  const menu = document.querySelector<HTMLElement>(".col-menu");
  expect(menu).toBeTruthy();
  const rows = Array.from(menu!.querySelectorAll<HTMLElement>(".col-row"));
  const findRow = (text: string) => rows.find((r) => (r.querySelector(".col-pick span")?.textContent || "").trim() === text)!;
  const queueTable = document.querySelector<HTMLTableElement>(".entry-table-wrap table.tbl")!;
  const head = queueTable.tHead!.rows[0];
  expect(head.cells.length).toBe(12);

  await act(async () => { findRow("فرستنده").querySelector<HTMLInputElement>("input[type=checkbox]")!.click(); });
  await settle(60);
  expect(head.cells[2].classList.contains("row-hidden")).toBe(true);

  const widthInput = findRow("فرستنده").querySelector<HTMLInputElement>(".col-width input")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(widthInput, "90");
    widthInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(60);
  expect(queueTable.classList.contains("cols-sized")).toBe(true);
  expect((head.cells[2] as HTMLElement).style.width).toBe("90px");
  // منوی عمومی نباید روی جدولی که منوی اختصاصی دارد دکمهٔ دوم بسازد.
  expect(document.querySelectorAll(".entry-table-tools .auto-col-btn").length).toBe(0);

  await act(async () => {
    const reset = menu!.querySelectorAll<HTMLButtonElement>(".col-actions button");
    reset[0].click();
    reset[1].click();
  });
  await settle(60);
  localStorage.removeItem("soltani.columns.v2");
  await go("#/received");
});


it("منوی عمومی تنظیم ستون هم عرض کوچک و جدول fixed را درست اعمال می‌کند", async () => {
  await go("#/reports?tab=trial");
  await settle(350);
  const button = document.querySelector<HTMLButtonElement>(".auto-col-btn");
  expect(button).toBeTruthy();
  await act(async () => { button!.click(); });
  await settle(30);
  const menu = document.querySelector<HTMLElement>(".auto-col-menu");
  expect(menu).toBeTruthy();
  const widthInput = menu!.querySelector<HTMLInputElement>(".col-row .col-width input")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(widthInput, "20");
    widthInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(60);
  const table = document.querySelector<HTMLTableElement>(".auto-col-host")?.parentElement?.querySelector("table.tbl")
    || document.querySelector<HTMLTableElement>("table.tbl")!;
  expect(table.classList.contains("cols-sized")).toBe(true);
  const firstTh = table.tHead!.rows[0].cells[0] as HTMLElement;
  expect(firstTh.style.width).toBe("20px");
  expect(firstTh.style.minWidth).toBe("0px");
  localStorage.removeItem("soltani.autoColumns.v1");
});

it("تنظیم ستون‌های جدول چندگانهٔ روزنامه با colspan جمع هماهنگ می‌ماند", async () => {
  await go("#/customers");
  await go("#/journal?new=1");
  await settle(250);
  const tools = document.querySelector<HTMLElement>(".entry-table-tools");
  expect(tools).toBeTruthy();
  await act(async () => { tools!.querySelector<HTMLButtonElement>(".col-menu-btn")!.click(); });
  await settle(30);
  const menus = Array.from(document.querySelectorAll<HTMLElement>(".col-menu"));
  const menu = menus[menus.length - 1];
  expect(menu).toBeTruthy();
  const rows = Array.from(menu.querySelectorAll<HTMLElement>(".col-row"));
  const findRow = (text: string) => rows.find((r) => (r.querySelector(".col-pick span")?.textContent || "").trim() === text)!;
  const table = document.querySelector<HTMLTableElement>(".entry-table-wrap table.tbl")!;
  expect(table.tHead!.rows[0].cells.length).toBe(6);
  await act(async () => { findRow("حساب").querySelector<HTMLInputElement>("input[type=checkbox]")!.click(); });
  await settle(60);
  expect(table.tHead!.rows[0].cells[1].classList.contains("row-hidden")).toBe(true);
  // جمع بالای جدول ۳ ستون اول را می‌گرفت؛ با پنهان‌شدن «حساب» باید ۲ بماند.
  expect(table.tFoot!.rows[0].cells[0].colSpan).toBe(2);
  await act(async () => { menu!.querySelector<HTMLButtonElement>(".col-actions button")!.click(); });
  await settle(40);
  localStorage.removeItem("soltani.columns.v2");
});

it("تنظیمات قدیمی ستون‌های حواله پس از حذف ستون‌ها به ایندکس جدید ترجمه می‌شود", async () => {
  await go("#/customers");
  localStorage.removeItem("soltani.columns.v2");
  localStorage.setItem("soltani.columns.v2", JSON.stringify({
    "rec-hawala": { hidden: [16], widths: { "16": 80 } },
  }));
  await go("#/received");
  await settle(300);
  const table = container.querySelector<HTMLTableElement>("table.tbl-hawala")!;
  const cell = table.tHead!.rows[0].cells[15] as HTMLElement;
  expect(cell.textContent?.trim()).toBe("وضعیت");
  expect(cell.classList.contains("row-hidden")).toBe(true);
  expect(cell.style.width).toBe("80px");
  localStorage.removeItem("soltani.columns.v2");
  await go("#/customers");
});

it("دکمه‌های بازگشت، جلو و تازه‌سازی مثل مرورگر کار می‌کنند", async () => {
  await go("#/settings");
  await settle(160);
  const journalLink = Array.from(container.querySelectorAll(".sidebar .nav-item"))
    .find((el) => (el.textContent || "").includes("جمع/بنام")) as HTMLElement | undefined;
  expect(journalLink).toBeTruthy();
  await act(async () => { journalLink!.click(); });
  await settle(240);
  expect(window.location.hash).toBe("#/journal");
  const back = container.querySelector(".history-back") as HTMLButtonElement;
  const forward = container.querySelector(".history-forward") as HTMLButtonElement;
  const reload = container.querySelector(".history-reload") as HTMLButtonElement;
  expect(back && forward && reload).toBeTruthy();
  expect(back.disabled).toBe(false);
  await act(async () => { back.click(); });
  await settle(220);
  expect(window.location.hash).toBe("#/settings");
  expect((container.querySelector(".history-forward") as HTMLButtonElement).disabled).toBe(false);
  const fwd = container.querySelector(".history-forward") as HTMLButtonElement;
  await act(async () => { fwd.click(); });
  await settle(220);
  expect(window.location.hash).toBe("#/journal");
}, 30000);

it("سایدبار فقط بخش‌های اصلی را نشان می‌دهد و زیرشاخه‌های تکراری حذف شده‌اند", async () => {
  await go("#/");
  await settle(200);
  const sidebarText = container.querySelector(".sidebar")?.textContent || "";
  expect(sidebarText).toContain("گزارشات");
  expect(sidebarText).toContain("گزارش فعالیت‌ها");
  expect(sidebarText).toContain("روزنامچه");
  expect(sidebarText).toContain("مصارف");
  expect(sidebarText).not.toContain("ترازنامه عمومی");
  expect(sidebarText).not.toContain("دفتر معاملات");
  expect(sidebarText).not.toContain("استیتمنت حواله ها");
  expect(sidebarText).not.toContain("ثبت مشتری جدید");
}, 30000);

it("بخش‌ها از دکمهٔ اختصاصی در تب جدید باز می‌شوند و منوی کلیک راست حذف شده است", async () => {
  await go("#/");
  await settle(180);
  const row = Array.from(container.querySelectorAll(".sidebar .nav-row"))
    .find((r) => (r.textContent || "").includes("جمع/بنام")) as HTMLElement | undefined;
  expect(row).toBeTruthy();
  const tabBtn = row!.querySelector(".nav-tab-btn") as HTMLButtonElement;
  expect(tabBtn).toBeTruthy();
  const open = vi.spyOn(window, "open").mockImplementation(() => ({ opener: null } as any));
  await act(async () => { tabBtn.click(); });
  await settle(120);
  expect(open).toHaveBeenCalledTimes(1);
  expect(String(open.mock.calls[0][0])).toContain("#/journal");
  expect(String(open.mock.calls[0][0])).toContain("sarafi-tab=1");
  expect(open.mock.calls[0][1]).toBe("_blank");
  open.mockRestore();

  window.getSelection()?.removeAllRanges();
  const chromeMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  expect(document.body.dispatchEvent(chromeMenu)).toBe(false);
  const input = document.createElement("input");
  document.body.appendChild(input);
  const inputMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  expect(input.dispatchEvent(inputMenu)).toBe(true);
  input.remove();
}, 30000);

it("تاریخ را می‌توان با تایپ اعداد به شکل تقویم فعال وارد کرد", async () => {
  setDisplaySettings({ calendar: "jalali" });
  await go("#/exchange");
  await settle(300);
  const input = container.querySelector<HTMLInputElement>(".date-wrap .date-input")!;
  expect(input.readOnly).toBe(false);
  const target = calendarToIso({ y: 1405, m: 1, d: 1 });
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    input.focus();
    setter.call(input, "۱۴۰۵/۰۱/۰۱");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.blur(); });
  await settle(120);
  expect(input.value).toBe(formatCalendarDate(target));
  expect(input.getAttribute("aria-invalid")).toBeNull();

  await act(async () => {
    input.focus();
    setter.call(input, "۱۴۰۵/۱۳/۰۱");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.blur(); });
  await settle(80);
  expect(input.value).toBe(formatCalendarDate(target));
  expect(input.getAttribute("aria-invalid")).toBe("true");
}, 30000);

it("خانه‌های خالی تقویم کلاس مستقل دارند و از padding حالت خالی جدول‌ها ارث نمی‌برند", async () => {
  await go("#/exchange");
  await settle(300);
  const input = container.querySelector<HTMLInputElement>(".date-wrap .date-input");
  expect(input).toBeTruthy();
  await act(async () => { input!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  await settle(150);
  const panel = document.querySelector<HTMLElement>(".date-panel");
  expect(panel).toBeTruthy();
  expect(panel!.querySelectorAll(".date-cell.date-blank").length).toBeGreaterThan(0);
  expect(panel!.querySelectorAll(".date-cell.empty").length).toBe(0);
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await settle(40);
});

it("beforeprint سند تمیز فقط از هدر و جدول همان صفحه می‌سازد", async () => {
  await go("#/received");
  await settle(300);
  await act(async () => { window.dispatchEvent(new Event("beforeprint")); });
  const root = document.getElementById("print-root");
  expect(root).toBeTruthy();
  expect(document.body.classList.contains("has-print-root")).toBe(true);
  expect(root!.querySelector(".print-sheet-head")?.textContent).toContain("حواله");
  expect(root!.querySelectorAll("table.tbl").length).toBeGreaterThan(0);
  expect(root!.querySelectorAll(".print-table-page").length).toBeGreaterThan(0);
  await act(async () => { window.dispatchEvent(new Event("afterprint")); });
  expect(document.getElementById("print-root")).toBeNull();
  expect(document.body.classList.contains("has-print-root")).toBe(false);
});

it("طرح ظاهری از نوار بالا در همهٔ صفحه‌ها قابل انتخاب است و طرح شفق نیمه‌شب را فعال می‌کند", async () => {
  await go("#/customers");
  await settle(220);
  const openMenu = async () => {
    // طرح ظاهری داخل منوی کاربر است؛ اگر منو بسته است، باز می‌شود.
    if (!document.querySelector(".user-menu")) {
      const userBtn = document.querySelector<HTMLButtonElement>(".topbar-user");
      expect(userBtn).toBeTruthy();
      await act(async () => { userBtn!.click(); });
      await settle(30);
    }
    return document.querySelector<HTMLElement>(".theme-inline");
  };
  let menu = await openMenu();
  expect(menu).toBeTruthy();
  const aurora = Array.from(menu!.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => (button.textContent || "").includes("شفق"));
  expect(aurora).toBeTruthy();
  await act(async () => { aurora!.click(); });
  await settle(60);
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(document.documentElement.dataset.skin).toBe("aurora");

  menu = await openMenu();
  const light = Array.from(menu!.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => (button.textContent || "").includes("روشن"));
  expect(light).toBeTruthy();
  await act(async () => { light!.click(); });
  await settle(50);
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(document.documentElement.dataset.skin).toBeUndefined();
  localStorage.removeItem("soltani.prefs.v1");
});

it("شمارندهٔ لیست ثبت چندگانهٔ جمع / بنام در مودال روزنامه دیده می‌شود", async () => {
  await go("#/customers");
  await go("#/journal?new=1");
  await settle(300);
  const meter = document.querySelector<HTMLElement>(".queue-meter");
  expect(meter).toBeTruthy();
  expect(meter!.querySelector(".queue-meter-num")?.textContent?.trim()).toMatch(/^[۰0]$/);
  expect(meter!.querySelector(".queue-meter-chip.credit")?.textContent).toContain("جمع");
  expect(meter!.querySelector(".queue-meter-chip.debit")?.textContent).toContain("بنام");
  expect(document.body.textContent).toContain("نوع سند");
  const kind = Array.from(document.querySelectorAll<HTMLSelectElement>(".modal select"))
    .find((select) => Array.from(select.options).some((option) => option.value === "exchange"));
  expect(kind).toBeTruthy();
  await act(async () => {
    kind!.value = "exchange";
    kind!.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle(80);
  expect(document.body.textContent).toContain("ارز برد");
  expect(document.body.textContent).toContain("ارز رسید");
  expect(document.body.textContent).toContain("فارمول");
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await settle(40);
});

it("از فرم جمع/بنام می‌توان مشتری جدید ساخت و همان‌جا انتخاب کرد", async () => {
  await go("#/customers");
  await go("#/journal?new=1");
  await settle(500);
  const quickBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.title === "مشتری جدید");
  expect(quickBtn).toBeTruthy();
  await act(async () => { quickBtn!.click(); });
  await settle(300);
  const modals = document.querySelectorAll<HTMLElement>(".overlay .modal");
  expect(modals.length).toBeGreaterThanOrEqual(2);
  const quick = modals[modals.length - 1];
  expect(quick.textContent || "").toContain("اطلاعات ضروری مشتری");
  const name = `JP ${Date.now()}`;
  const input = quick.querySelector<HTMLInputElement>(".customer-form input.input")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  const phoneField = Array.from(quick.querySelectorAll<HTMLElement>(".field"))
    .find((f) => (f.querySelector("label")?.textContent || "").includes("تلیفون"));
  const phone = phoneField?.querySelector<HTMLInputElement>("input.input")!;
  await act(async () => {
    setter.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    setter.call(phone, "0700111222");
    phone.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle(800);
  expect(document.querySelectorAll(".overlay .modal").length).toBe(1);
  const picker = document.querySelector<HTMLInputElement>(".overlay .modal .customer-picker .select2-input");
  expect(picker?.value || "").toContain(name);
  const saved = await first<any>(`SELECT * FROM customers WHERE firstname=? ORDER BY id DESC LIMIT 1`, [name]);
  expect(saved?.uid).toBeTruthy();
}, 30000);

it("مشتری متفرقه در تب جدا دیده می‌شود و جستجوی سراسری آن را پیدا می‌کند", async () => {
  await go("#/journal?new=1");
  await settle(450);
  const quickBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.title === "مشتری جدید");
  expect(quickBtn).toBeTruthy();
  await act(async () => { quickBtn!.click(); });
  await settle(250);
  const modals = document.querySelectorAll<HTMLElement>(".overlay .modal");
  const quick = modals[modals.length - 1];
  const name = `TEMPTAB ${Date.now()}`;
  const input = quick.querySelector<HTMLInputElement>(".customer-form input.input")!;
  const phoneField = Array.from(quick.querySelectorAll<HTMLElement>(".field"))
    .find((f) => (f.querySelector("label")?.textContent || "").includes("تلیفون"));
  const phone = phoneField?.querySelector<HTMLInputElement>("input.input")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    setter.call(phone, `0700${String(Date.now()).slice(-6)}`);
    phone.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle(700);

  await go("#/customers");
  await settle(500);
  expect(document.querySelector(".table-wrap")?.textContent || "").not.toContain(name);
  const tab = Array.from(document.querySelectorAll<HTMLButtonElement>(".customer-scope-tabs button"))
    .find((b) => (b.textContent || "").trim() === "متفرقه");
  expect(tab).toBeTruthy();
  await act(async () => { tab!.click(); });
  await settle(600);
  expect(document.querySelector(".table-wrap")?.textContent || "").toContain(name);

  const permanentTab = Array.from(document.querySelectorAll<HTMLButtonElement>(".customer-scope-tabs button"))
    .find((b) => (b.textContent || "").trim() === "دائمی");
  await act(async () => { permanentTab!.click(); });
  await settle(250);
  const search = document.querySelector<HTMLInputElement>(".search-field input.input")!;
  await act(async () => {
    setter.call(search, name);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(700);
  expect(document.querySelector(".table-wrap")?.textContent || "").toContain(name);
}, 30000);

it("حوالهٔ ارسالی هیچ دکمهٔ لغو ندارد", async () => {
  await go("#/sent");
  await settle(600);
  expect(document.querySelector('button[title="لغو حواله"]')).toBeNull();
  expect(document.body.textContent).not.toContain("لغو حواله");
});

it("شمارندهٔ صف ثبت معاملات بنام / جمع و دکمهٔ غیرفعال در حالت خالی", async () => {
  await go("#/customers");
  await go("#/transactions?new=1");
  await settle(320);
  const meter = document.querySelector<HTMLElement>(".queue-meter");
  expect(meter).toBeTruthy();
  expect(meter!.querySelector(".queue-meter-num")?.textContent?.trim()).toMatch(/^[۰0]$/);
  expect(meter!.querySelector(".queue-meter-copy b")?.textContent).toContain("لیست خالی");
  const submit = Array.from(document.querySelectorAll<HTMLButtonElement>(".modal-foot .entry-submit"))
    .find((button) => (button.textContent || "").includes("ثبت"));
  expect(submit).toBeTruthy();
  expect(submit!.disabled).toBe(true);
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await settle(40);
});

it("هفت عمل ثبت سریع فرم را روی همان صفحه باز می‌کنند", async () => {
  const actions: Array<[string, string]> = [
    ["جمع و بنام", "مطلب ثبت شده در روزنامه، فلم روزنامه، دفتر روزنامه"],
    ["تبادله", "ورودی تبادل"],
    ["انتقالات", "ورود معامله"],
    ["چک", "ثبت چک"],
    ["مصارف", "ثبت مصرف"],
    ["ارسال حواله", "ورودی حواله های ارسالی"],
    ["دریافت حواله", "ورودی حواله های دریافتی"],
  ];
  for (const [label, title] of actions) {
    await go("#/settings");
    const add = container.querySelector(".topbar-add") as HTMLElement;
    expect(add, label).toBeTruthy();
    await act(async () => { add.click(); });
    await settle(80);
    const item = Array.from(document.querySelectorAll(".quick-menu-item"))
      .find((el) => (el.textContent || "").includes(label)) as HTMLElement;
    expect(item, label).toBeTruthy();
    await act(async () => { item.click(); });
    await settle(900);
    expect((document.body.textContent || ""), label).toContain(title);
    expect(window.location.hash, label).toBe("#/settings");
    const close = document.querySelector(".overlay .modal .modal-head .close") as HTMLElement;
    if (close) await act(async () => { close.click(); });
    await settle(80);
  }
}, 30000);

it("ردیف استیتمنت در همان صفحه و بدون تغییر مسیر ویرایش می‌شود", async () => {
  const row = await first<any>(
    `SELECT customer FROM statement WHERE COALESCE(link,'') LIKE '%/edit/%' AND COALESCE(customer,'')<>'' ORDER BY id DESC LIMIT 1`
  );
  expect(row?.customer).toBeTruthy();
  await go(`#/customers/${row.customer}`);
  await settle(900);
  const edit = container.querySelector("table.tbl tbody .tbl-act button.act:not(.danger)") as HTMLElement;
  expect(edit).toBeTruthy();
  await act(async () => { edit.click(); });
  await settle(1200);
  const modal = document.querySelector(".overlay .modal") as HTMLElement;
  expect(modal).toBeTruthy();
  expect(modal.textContent || "").toContain("ویرایش");
  expect(window.location.hash).toContain(`#/customers/${row.customer}`);
  const close = modal.querySelector(".modal-head .close") as HTMLElement;
  if (close) await act(async () => { close.click(); });
  await settle(80);
}, 30000);

it("بیلانس مشتری پس از انتخاب حساب و ارز زنده می‌شود", async () => {
  await go("#/settings");
  const add = container.querySelector(".topbar-add") as HTMLElement;
  await act(async () => { add.click(); });
  let item: HTMLElement | undefined;
  for (let i = 0; i < 12 && !item; i++) {
    await settle(100);
    item = Array.from(document.querySelectorAll(".quick-menu-item"))
      .find((el) => (el.textContent || "").includes("جمع و بنام")) as HTMLElement | undefined;
  }
  await act(async () => { item.click(); });
  await settle(1100);
  const modal = document.querySelector(".overlay .modal") as HTMLElement;
  expect(modal).toBeTruthy();
  const input = modal.querySelector("input.select2-input") as HTMLInputElement;
  expect(input).toBeTruthy();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, "کمال");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(350);
  const choice = document.querySelector(".drop-panel .drop-row") as HTMLElement;
  expect(choice).toBeTruthy();
  await act(async () => { choice.click(); });
  await settle(900);
  const line = Array.from(modal.querySelectorAll(".entry-balance-line"))
    .find((el) => (el.textContent || "").includes("بیلانس مشتری")) as HTMLElement;
  expect(line).toBeTruthy();
  expect(line.textContent || "").not.toContain("—");
  // بیلانس باید یک عدد خالص با علامت/رنگ باشد، نه مجموع جمع و بنام.
  expect(line.className).toMatch(/is-(positive|negative|zero)/);
  expect(line.textContent || "").not.toMatch(/\((جمع|بنام)\)/);
  if (line.classList.contains("is-positive")) expect(line.textContent).toContain("+");
  if (line.classList.contains("is-negative")) expect(line.textContent).toContain("−");
  const close = modal.querySelector(".modal-head .close") as HTMLElement;
  if (close) await act(async () => { close.click(); });
  await settle(80);
}, 30000);

it("فرم‌های ویرایش حواله، تبادله و انتقال همان فیلدهای فرم ورودی را دارند", async () => {
  const sent = await first<any>(`SELECT uid FROM sent_hawala LIMIT 1`);
  let exchange = await first<any>(`SELECT uid FROM exchange LIMIT 1`);
  const transaction = await first<any>(`SELECT uid FROM transactions LIMIT 1`);
  if (!exchange) {
    const cs = await all<any>(`SELECT uid FROM currencies LIMIT 2`);
    await createExchange([{
      date: "2026-12-19", exchangeType: "cash_exchange", salePurchase: "purchase",
      purchaseCurrency: cs[0].uid, saleCurrency: cs[1].uid,
      rate: 2, purchaseAmount: 10, saleAmount: 20,
    }]);
    exchange = await first<any>(`SELECT uid FROM exchange LIMIT 1`);
  }
  const cases: Array<[string, string[]]> = [
    [`#/sent?edit=${sent.uid}`, ["ویرایش حوالهٔ ارسالی", "تبادله/ساده؟", "حسابی/نقده؟", "از کمیشن رسید"]],
    [`#/exchange?edit=${exchange.uid}`, ["ویرایش تبادله", "حساب/نقد؟", "نوعیت معامله", "فارمول"]],
    [`#/transactions?edit=${transaction.uid}`, ["ویرایش انتقال", "کمیشن حساب بید", "بنام از حساب مشتری"]],
  ];
  for (const [hash, labels] of cases) {
    await go(hash);
    await settle(1000);
    const modal = document.querySelector(".overlay .modal") as HTMLElement;
    expect(modal, hash).toBeTruthy();
    for (const label of labels) expect(modal.textContent || "", `${hash} ${label}`).toContain(label);
    const close = modal.querySelector(".modal-head .close") as HTMLElement;
    if (close) await act(async () => { close.click(); });
    await settle(80);
  }
}, 30000);
