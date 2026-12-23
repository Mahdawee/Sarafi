// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { all, installAdapter, run, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import { cashSummary, dashboardData } from "../src/db/queries";
import { createJournal, currencies, getCompany } from "../src/db/accounting";
import { todaySql } from "../src/db/util";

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

describe("نقد داشبورد در برابر دادهٔ Mastersoft", () => {
  let usd = "";
  let afn = "";
  let companyUid = "";
  let customerUid = "";

  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
    const cs = await currencies();
    usd = cs.find((c) => c.name.includes("دالر"))!.uid;
    afn = cs.find((c) => c.name.includes("افغانی"))!.uid;
    companyUid = (await getCompany()).uid;
    customerUid = String((await all<any>(`SELECT uid FROM customers WHERE COALESCE(built_in,'no')<>'yes' LIMIT 1`))[0]?.uid || "");
  }, 60000);

  it("موجودی نقدی از اثر ماژول‌ها می‌آید، نه ماندهٔ مشتریان یا حساب افتتاحیه", async () => {
    const before = await cashSummary();
    const byUid = new Map(before.stock.map((r) => [r.currency, r.net]));
    // این اعداد از موتور نقدی روزنامچه برای first.sql به‌دست آمده‌اند.
    expect(byUid.get(usd)).toBe(-476969);
    expect(byUid.get(afn)).toBe(-9653);
    // همهٔ ارزهای جدول currencies، از جمله ارزهای صفر، برگردانده می‌شوند.
    const cs = await currencies();
    expect(before.stock).toHaveLength(cs.length);
    expect(before.today).toHaveLength(cs.length);

    // حساب افتتاحیه (هم مشتری و هم شرکت) فقط قید استیتمنت است و نباید
    // موجودی نقدی یا دخل امروز را تغییر دهد.
    await run(
      `INSERT INTO statement (uid, entry_type, statement_date, module_name, currency, customer, debit, credit, hide)
       VALUES (?, 'ob', ?, 'Opening Balance', ?, ?, '500000', '0', 'no')`,
      ["TEST-OB-CUSTOMER", todaySql(), afn, customerUid]
    );
    await run(
      `INSERT INTO statement (uid, entry_type, statement_date, module_name, currency, customer, debit, credit, hide)
       VALUES (?, 'ob', ?, 'Opening Balance', ?, ?, '1000000', '0', 'yes')`,
      ["TEST-OB-CASH", todaySql(), afn, companyUid]
    );
    const afterOb = await cashSummary();
    expect(afterOb.stock).toEqual(before.stock);
    expect(afterOb.today).toEqual(before.today);
  });

  it("ژورنال نقدی امروز، هم موجودی و هم دخل امروز را به‌اندازهٔ درست جلو می‌برد", async () => {
    const before = await cashSummary();
    const beforeAfn = before.stock.find((r) => r.currency === afn)!.net;
    await createJournal([{
      date: todaySql(), transType: "credit", account: customerUid,
      currency: afn, amount: 123, description: "آزمون موجودی نقدی",
    }]);
    const after = await cashSummary();
    expect(after.stock.find((r) => r.currency === afn)!.net).toBe(beforeAfn + 123);
    const todayAfn = after.today.find((r) => r.currency === afn)!.net;
    const beforeTodayAfn = before.today.find((r) => r.currency === afn)!.net;
    expect(todayAfn).toBe(beforeTodayAfn + 123);

    const dash = await dashboardData();
    expect(dash.cashStock).toEqual(after.stock);
    expect(dash.cashToday).toEqual(after.today);
    expect(dash.cashYesterday).toEqual(after.yesterday);
  }, 30000);
});
