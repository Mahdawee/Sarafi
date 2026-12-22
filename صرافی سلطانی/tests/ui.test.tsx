// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it } from "vitest";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot } from "react-dom/client";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import App from "../src/App";
import { first, installAdapter, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import { ensureDefaultAdmin } from "../src/db/auth";
import { setSession } from "../src/state/session";
import { setLang, t } from "../src/i18n/runtime";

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

async function settle(ms = 120) {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}

async function go(hash: string) {
  await act(async () => { window.location.hash = hash; window.dispatchEvent(new HashChangeEvent("hashchange")); });
  await settle(170);
}

beforeAll(async () => {
  const SQL = await initSqlJs();
  await installAdapter(new NodeAdapter(new SQL.Database()));
  await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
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

it("ردیف‌های حواله رنگ وضعیت و نوار اجرای گروهی دارند", async () => {
  await go("#/received");
  expect(container.querySelector(".bulk-pass-bar")).toBeTruthy();
  expect(container.querySelectorAll("tbody tr.row-passed").length).toBeGreaterThan(0);
  expect(container.querySelector("thead .rec-pick")).toBeTruthy();
  // در دادهٔ نمونه همهٔ حواله‌های دریافتی پاس شده‌اند؛ بنابراین چک‌باکس ردیف نداریم.
  expect(container.querySelectorAll("tbody .rec-pick").length).toBe(0);

  await go("#/sent");
  expect(container.querySelectorAll("tbody tr.row-passed, tbody tr.row-pending, tbody tr.row-cancelled").length).toBeGreaterThan(0);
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
  const txt = document.body.textContent || "";
  for (const label of ["نام خانوادگی", "نمبر وتساپ", "نوعیت کارت هویت", "شماره کارت هویت",
    "تاریخ بعدی KYC", "کتگوری خطر", "عکس مشتری", "کپی تذکره", "کپی امضا",
    "موجودی قبلی برای انتقال حساب ها از کتاب به کامپیوتر", "تاریخ حساب افتتاحیه", "ادرس نمایندگی"]) {
    expect(txt, label).toContain(label);
  }
  // فرم باید شبکه‌ای باشد (نه یک فیلد در هر سطر) و همهٔ ۲۴ فیلد در گریدها باشند.
  const grids = container.querySelectorAll(".customer-form .entry-grid.entry-grid-4");
  expect(grids.length).toBe(4);
  expect(container.querySelectorAll(".customer-form .entry-grid.entry-grid-4 > .field").length).toBe(24);
}, 40000);

it("زبان رابط کاربری از نوار بالا به انگلیسی و پشتو عوض می‌شود", async () => {
  await go("#/");
  const btn = container.querySelector(".lang-switch-btn") as HTMLElement;
  expect(btn).toBeTruthy();
  await act(async () => { btn.click(); });
  await settle(60);
  const en = [...container.querySelectorAll(".lang-menu button")].find((b) => (b.textContent || "").includes("EN")) as HTMLElement;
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
