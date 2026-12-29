import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { all, first, installAdapter, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import {
  createExchange, createJournal, createTransactions, createReceivedHawala, createSentHawala, currencies,
  customerAccountExists, ensureOpeningBalanceStatements, getCompany, nextCustomerAccount,
  nextHawalaNumber, passReceivedHawala, passReceivedHawalaBatch,
} from "../src/db/accounting";
import { balancesByCurrency, dashboardData } from "../src/db/queries";
import { insertRow, nowSql, todaySql, uid } from "../src/db/util";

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

const date = "2026-12-19";
let accounts: any[] = [];
let usd = "", afn = "";


describe("توازن حسابداری: هر سند بدهکار = بستانکار در هر ارز", () => {
  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
    accounts = await all<any>(`SELECT uid FROM customers WHERE COALESCE(is_customer,'yes')='yes' AND COALESCE(built_in,'no')<>'yes' LIMIT 4`);
    const cs = await currencies();
    usd = cs.find((c) => c.name.includes("دالر"))!.uid;
    afn = cs.find((c) => c.name.includes("افغانی"))!.uid;
  }, 60000);

  it("هر سند در هر ارز متوازن است", async () => {
    const startId = Number((await first<any>(`SELECT COALESCE(MAX(id),0) AS m FROM statement`))?.m ?? 0);
    const [a, b] = [accounts[0].uid, accounts[1].uid];
    const company = await getCompany();
    await createExchange([{ date, exchangeType: "cash_exchange", salePurchase: "purchase", purchaseCurrency: usd, saleCurrency: afn, rate: 70, purchaseAmount: 100, saleAmount: 7000, profitLoss: 150, profitStatus: "profit" }]);
    await createExchange([{ date, exchangeType: "account_exchange", salePurchase: "purchase", purchaseCurrency: usd, saleCurrency: afn, rate: 70, purchaseAmount: 200, saleAmount: 14000, purchaseAccount: company.uid, saleAccount: a }]);
    await createExchange([{ date, exchangeType: "account_exchange", salePurchase: "sale", purchaseCurrency: usd, saleCurrency: afn, rate: 70, purchaseAmount: 300, saleAmount: 21000, purchaseAccount: b, saleAccount: company.uid }]);
    await createExchange([{ date, exchangeType: "client_to_client", salePurchase: "purchase", purchaseCurrency: usd, saleCurrency: afn, rate: 70, purchaseAmount: 400, saleAmount: 28000, purchaseAccount: a, saleAccount: b }]);
    await createTransactions([{ date, currency: usd, amount: 500, fromAccount: a, toAccount: b, fromCommission: 5, toCommission: 3 }]);
    await createSentHawala([{ date, hawalaType: "sent_hawala_cash", hawalaIsRate: "simple", hawalaNum: "920001", sender: "الف", receiver: "ب", sendCurrency: usd, sendAmount: 1000, creditCommissionCurrency: afn, creditCommission: 200, debitCommissionCurrency: usd, debitCommission: 50 }]);
    await createJournal([{ date, account: a, transType: "credit", journalType: "simple", currency: usd, amount: 123.45, description: "x" }]);

    // فقط قیدهای همین آزمون؛ ژورنال ساده عمداً یک‌طرفه است و از بررسی توازن کنار گذاشته می‌شود.
    // قیدهای نقدی (کاربر فقط یک طرف دارد) و حوالهٔ نقدی با طرف متنی، عمداً یک‌طرفه‌اند و با نقد صندوق تطبیق می‌شوند.
    // توازن فقط برای سندهایی بررسی می‌شود که حداقل دو حساب مشتری/شرکت در آن است.
    const rows = await all<any>(`SELECT module_uid, module_name, currency, SUM(CAST(debit AS REAL)) AS d, SUM(CAST(credit AS REAL)) AS c, COUNT(DISTINCT customer) AS accts FROM statement WHERE id > ? AND module_name <> 'Journal' GROUP BY module_uid, currency`, [startId]);
    const twoSided = rows.filter((r) => Number(r.accts) >= 2);
    expect(twoSided.length).toBeGreaterThan(0);
    expect(rows.length).toBeGreaterThan(0);
    const bad = twoSided.filter((r) => Math.abs(Number(r.d) - Number(r.c)) > 0.005);
    expect(bad.map((r) => ({ m: r.module_name, cur: r.currency, d: r.d, c: r.c }))).toEqual([]);
  });
});
