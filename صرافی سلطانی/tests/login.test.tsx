// @vitest-environment jsdom
/**
 * ورود با نام‌های کاربری seed — روی پایگاه‌دادهٔ وارداتی (first.sql) هم باید کار کند.
 * باگ گزارش‌شده: پس از وارد کردن بکاپ، کاربران seed وجود نداشتند و
 * admin/admin123 با خطای «کاربر پیدا نشد» مواجه می‌شد.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot } from "react-dom/client";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import App from "../src/App";
import { installAdapter, first, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import { createUserWithRecovery, login, resetPasswordWithRecovery } from "../src/db/auth";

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

let container: HTMLDivElement;
let root: any;

async function settle(ms = 150) {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}

beforeAll(async () => {
  const SQL = await initSqlJs();
  await installAdapter(new NodeAdapter(new SQL.Database()));
  // سناریوی کاربر: بکاپ کامل Mastersoft وارد شده (کاربران خودِ بکاپ دارد).
  await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<App />); });
  await settle(700);
}, 60000);

afterAll(async () => { try { await act(async () => root?.unmount()); } catch { /* noop */ } });

it("روی پایگاه‌دادهٔ وارداتی هم کاربران seed ساخته می‌شوند", async () => {
  const admin = await first<any>(`SELECT * FROM users WHERE username='admin'`);
  expect(admin).toBeTruthy();
  const manager = await first<any>(`SELECT * FROM users WHERE username='manager'`);
  expect(manager).toBeTruthy();
  const viewer = await first<any>(`SELECT * FROM users WHERE username='viewer'`);
  expect(viewer).toBeTruthy();
});

it("login با admin/admin123 موفق می‌شود", async () => {
  const r = await login("admin", "admin123");
  expect(r.ok).toBe(true);
  expect(r.user?.role).toBe("admin");
});

it("login با manager/manager123 و viewer/viewer123 موفق می‌شود", async () => {
  const r1 = await login("manager", "manager123");
  expect(r1.ok).toBe(true);
  const r2 = await login("viewer", "viewer123");
  expect(r2.ok).toBe(true);
});

it("صفحهٔ ورود با فرم باز می‌شود و خطا نشان می‌دهد نه کرش", async () => {
  window.location.hash = "#/login";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await settle(300);
  const text = document.body.textContent || "";
  expect(text).toContain("ورود به حساب");
  const inputs = document.querySelectorAll<HTMLInputElement>(".ms-login-form input");
  expect(inputs.length).toBeGreaterThanOrEqual(2);
  expect(document.querySelectorAll(".pw-eye").length).toBe(1);
});

it("فراموشی رمز با کلید بازیابی seed کار می‌کند", async () => {
  await resetPasswordWithRecovery("admin", "SRF-7K3M-9Q2Z-XW51", "NewPass99");
  expect((await login("admin", "NewPass99")).ok).toBe(true);
  expect((await login("admin", "admin123")).ok).toBe(false);
  // برگرداندن رمز اولیه برای سایر بررسی‌ها؛ کلید قبلی همچنان معتبر می‌ماند
  await resetPasswordWithRecovery("admin", "srf-7k3m-9q2z-xw51", "admin123");
  expect((await login("admin", "admin123")).ok).toBe(true);
});

it("کلید بازیابی نادرست رد می‌شود", async () => {
  await expect(resetPasswordWithRecovery("admin", "SRF-XXXX-XXXX-XXXX", "whatever1"))
    .rejects.toThrow(/نادرست/);
});

it("ساخت کاربر با کلید بازیابی و ورود با رمز تازه", async () => {
  const { recoveryKey } = await createUserWithRecovery({
    name: "کاربر آزمون بازیابی", username: "rectest", password: "rectest1", role: "manager",
  });
  expect(recoveryKey).toMatch(/^SRF-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  expect((await login("rectest", "rectest1")).ok).toBe(true);
  await resetPasswordWithRecovery("rectest", recoveryKey, "rectest2");
  expect((await login("rectest", "rectest2")).ok).toBe(true);
  expect((await login("rectest", "rectest1")).ok).toBe(false);
});
