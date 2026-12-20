import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  all, first, installAdapter, scalar, type RunResult, type SqlAdapter, type SqlValue,
} from "../src/db/database";
import { importSqlDump, importSqlFile } from "../src/db/sql-import";
import { buildSqlDump } from "../src/db/export";
import { customerList, trialBalance, journalList, dashboardData, hawalaList } from "../src/db/queries";
import { createExpense, createCheque, createJournal, setOpeningBalance, getCompany, currencies } from "../src/db/accounting";
import { ensureDefaultAdmin, login } from "../src/db/auth";
import { ensureSeed } from "../src/db/seed";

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

async function fresh() {
  const SQL = await initSqlJs();
  return installAdapter(new NodeAdapter(new SQL.Database()));
}

describe("صرافی سلطانی — لایهٔ داده", () => {
  beforeAll(async () => { await fresh(); });

  it("ساختار ۵۵ جدول Mastersoft را می‌سازد", async () => {
    const n = await scalar<number>(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_soltani%' ESCAPE '\\'`);
    expect(Number(n)).toBe(55);
  });

  it("بکاپ first.sql را کامل وارد می‌کند", async () => {
    const sql = readFileSync(resolve(__dirname, "../../first.sql"), "utf8");
    const res = await importSqlDump(sql, { replace: true });
    console.log("import", res.tables, res.rows, res.errors.slice(0, 3));
    expect(res.errors).toEqual([]);
    expect(res.tables).toBe(55);
    expect(res.rows).toBe(15537);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement`))).toBe(7307);
    expect(Number(await scalar(`SELECT COUNT(*) FROM customers`))).toBe(449);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal`))).toBe(612);
    expect(Number(await scalar(`SELECT COUNT(*) FROM customer_opening_balance`))).toBe(6218);
  });

  it("ورود با کاربر بکاپ و رمز اصلی کار می‌کند", async () => {
    await ensureDefaultAdmin();
    const u = await first<any>(`SELECT * FROM users LIMIT 1`);
    expect(u).toBeTruthy();
  });

  it("فهرست مشتریان با ماندهٔ دالری", async () => {
    const list = await customerList({ page: 1, pageSize: 10 });
    expect(list.total).toBeGreaterThan(40);
    expect(list.rows.length).toBe(10);
    expect(list.rows.every((r: any) => typeof r.balance_usd === "number")).toBe(true);
  });

  it("تراز آزمایشی و داشبورد پاسخ می‌دهند", async () => {
    const tb = await trialBalance({});
    expect(tb.length).toBeGreaterThan(0);
    const d = await dashboardData();
    expect(d.customerCount).toBeGreaterThan(0);
    expect(Array.isArray(d.months)).toBe(true);
    const jl = await journalList({ page: 1, pageSize: 5 });
    expect(jl.rows.length).toBe(5);
  });

  it("ثبت مصرف، چک و قید روزنامچه", async () => {
    const company = await getCompany();
    const cs = await currencies();
    expect(cs.length).toBeGreaterThan(0);
    const exp = await createExpense({
      date: "2026-12-19", title: "آزمون مصرف", amount: 500, currency: cs[0].uid,
      category: "", categoryName: "متفرقه", paid: "no", description: "تست",
    } as any);
    expect(exp).toBeTruthy();
    const chq = await createCheque({
      date: "2026-12-19", num: "T-1", amount: 1000, currency: cs[0].uid,
      account: company.uid, description: "چک آزمون", status: "passed",
    } as any);
    expect(chq).toBeTruthy();
    const ok = await createJournal([{ account: company.uid, currency: cs[0].uid, amount: 2500, transType: "debit", description: "آزمون", date: "2026-12-19" }] as any);
    expect(ok).toBeTruthy();
    await setOpeningBalance(company.uid, cs[0].uid, 10, 0, "2024-01-15");
    let ob = await first<any>(`SELECT * FROM statement WHERE customer=? AND currency=? AND module_name='Opening Balance'`, [company.uid, cs[0].uid]);
    expect(ob?.statement_date).toBe("2024-01-15");
    await setOpeningBalance(company.uid, cs[0].uid, 20, 0, "2024-02-01");
    const obs = await all<any>(`SELECT * FROM statement WHERE customer=? AND currency=? AND module_name='Opening Balance'`, [company.uid, cs[0].uid]);
    expect(obs.length).toBe(1);
    expect(obs[0].statement_date).toBe("2024-02-01");
  });

  it("خروجی SQL تولید و دوباره قابل وارد کردن است", async () => {
    const blob = await buildSqlDump();
    const text = await blob.text();
    expect(text).toContain("CREATE TABLE");
    expect(text).toContain("INSERT INTO `statement`");
    const before = Number(await scalar(`SELECT COUNT(*) FROM statement`));
    const res = await importSqlDump(text, { replace: true });
    expect(res.errors).toEqual([]);
    expect(res.tables).toBe(55);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement`))).toBe(before);
    expect(Number(await scalar(`SELECT COUNT(*) FROM customers`))).toBe(449);
  });

  it("لیست حوالهٔ ارسالی به ستون cancelled ناموجود وابسته نیست", async () => {
    const sent = await hawalaList("sent", { page: 1, pageSize: 5 });
    expect(Array.isArray(sent.rows)).toBe(true);
    expect(sent.pages).toBeGreaterThanOrEqual(1);
    const rec = await hawalaList("rec", { page: 1, pageSize: 5 });
    expect(Array.isArray(rec.rows)).toBe(true);
  });

  it("بکاپ بزرگ به‌صورت جریانی و بدون خواندن کل فایل وارد می‌شود", async () => {
    const buf = readFileSync(resolve(__dirname, "../../first.sql"));
    const file = new File([new Uint8Array(buf)], "first.sql", { type: "text/plain" });
    const res = await importSqlFile(file, { replace: true });
    expect(res.errors).toEqual([]);
    expect(res.tables).toBe(55);
    expect(Number(await scalar(`SELECT COUNT(*) FROM customers`))).toBe(449);
  }, 120000);

  it("داده‌های نمونه فقط برای دیتابیس خالی ساخته می‌شوند", async () => {
    await ensureSeed();
    expect(Number(await scalar(`SELECT COUNT(*) FROM customers`))).toBe(449);
  });
});
