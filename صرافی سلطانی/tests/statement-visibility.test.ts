import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { installAdapter, all, scalar, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import { invalidateCustomerPicker, loadCustomersForPicker } from "../src/state/app";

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

async function load() {
  const SQL = await initSqlJs();
  await installAdapter(new NodeAdapter(new SQL.Database()));
  await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
}

describe("استیتمنت مشتری و ترتیب مشتریان", () => {
  it("قیدهای مشتری و ماندهٔ افتتاحیهٔ غیرصفر را نشان می‌دهد و افتتاحیهٔ صفر را پنهان می‌کند", async () => {
    await load();
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement
      WHERE module_name='Opening Balance' AND COALESCE(hide,'no')<>'yes'
        AND COALESCE(CAST(debit AS REAL),0)=0 AND COALESCE(CAST(credit AS REAL),0)=0`))).toBe(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement
      WHERE module_name='Opening Balance' AND COALESCE(hide,'no')<>'yes'
        AND (COALESCE(CAST(debit AS REAL),0)<>0 OR COALESCE(CAST(credit AS REAL),0)<>0)`))).toBeGreaterThan(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement
      WHERE customer='CUS660A719A8570D9' AND COALESCE(hide,'no')<>'yes'`))).toBeGreaterThan(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement
      WHERE customer='CUS6607B755ED6CF7' AND COALESCE(hide,'no')<>'yes'`))).toBeGreaterThan(0);
  }, 120000);

  it("درخواست‌های هم‌زمان و بعدی مشتریان از یک نتیجهٔ مشترک استفاده می‌کنند", async () => {
    await load();
    invalidateCustomerPicker();
    const [a, b] = await Promise.all([loadCustomersForPicker(), loadCustomersForPicker()]);
    expect(a.length).toBeGreaterThan(50);
    expect(b).toBe(a); // کوئری و map دوباره اجرا نمی‌شود
    const again = await loadCustomersForPicker();
    expect(again).toBe(a); // کش کوتاه‌مدت
    const small = await loadCustomersForPicker(10);
    expect(small).toHaveLength(10);
    expect(small[0]).toBe(a[0]);
  }, 120000);

  it("دراپ‌داون مشتریان را بر اساس نمبر حساب مرتب می‌کند", async () => {
    await load();
    const list = await loadCustomersForPicker();
    const accounts = list.map((c: any) => Number(c.account)).filter((n: number) => Number.isFinite(n));
    expect(accounts.length).toBeGreaterThan(50);
    expect(accounts).toEqual([...accounts].sort((a, b) => a - b));
  }, 120000);
});
