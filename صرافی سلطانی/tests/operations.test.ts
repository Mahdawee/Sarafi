// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { all, first, installAdapter, scalar, setMeta, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import { hawalaList } from "../src/db/queries";
import {
  createExchange, createReceivedHawala, createSentHawala, createTransactions, createExpense,
  currencies, deleteByUid, getCompany, passReceivedHawala, cancelReceivedHawala, cancelSentHawala, setTransactionStatus,
} from "../src/db/accounting";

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
let usd = "";
let afn = "";

describe("عملیات تجاری", () => {
  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
    accounts = await all<any>(`SELECT uid, firstname, lastname FROM customers WHERE COALESCE(is_customer,'yes')='yes' AND COALESCE(built_in,'no')<>'yes' LIMIT 4`);
    const cs = await currencies();
    usd = cs.find((c) => c.name.includes("دالر"))!.uid;
    afn = cs.find((c) => c.name.includes("افغانی"))!.uid;
  }, 60000);

  it("حوالهٔ ارسالی نقدی با کمیشن ثبت می‌شود", async () => {
    const company = await getCompany();
    const before = Number(await scalar(`SELECT COUNT(*) FROM sent_hawala`));
    const n = await createSentHawala([{
      date, hawalaType: "sent_hawala_cash", hawalaIsRate: "simple",
      hawalaNum: "900001", sender: "احمد", receiver: "محمود",
      sendCurrency: usd, sendAmount: 1000, creditCommissionCurrency: afn, creditCommission: 200,
      description: "آزمون حواله",
    }]);
    expect(n).toBe(1);
    expect(Number(await scalar(`SELECT COUNT(*) FROM sent_hawala`))).toBe(before + 1);
    const h = await first<any>(`SELECT * FROM sent_hawala WHERE hawala_num='900001'`);
    expect(h.from_account).toBe(company.uid);
    const st = await all<any>(`SELECT * FROM statement WHERE module_uid=?`, [h.uid]);
    expect(st.length).toBeGreaterThan(0);
  });

  it("حوالهٔ ارسالی لغو می‌شود و از لیست فعال کنار می‌رود", async () => {
    const h = await first<any>(`SELECT * FROM sent_hawala WHERE hawala_num='900001'`);
    await cancelSentHawala(h.uid);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [h.uid]))).toBe(0);
    const active = await hawalaList("sent", { pageSize: 200 });
    expect(active.rows.some((r: any) => r.uid === h.uid)).toBe(false);
    const cancelled = await hawalaList("sent", { status: "cancelled", pageSize: 200 });
    expect(cancelled.rows.some((r: any) => r.uid === h.uid)).toBe(true);
  });

  it("حوالهٔ دریافتی، پاس و لغو می‌شود", async () => {
    const n = await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple",
      fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "900002",
      sender: "کریم", receiver: "رحیم", sendCurrency: usd, sendAmount: 500,
      commissionCurrency: afn, commission: 100, description: "آزمون دریافتی", status: "pending",
    }]);
    expect(n).toBe(1);
    const h = await first<any>(`SELECT * FROM recieved_hawala WHERE rec_hawala_num='900002'`);
    expect(h.hawala_status_type).toBe("hawala_status_account");
    // نوعیتِ زمان اجرا باید در همان ستون ذخیره شود و بر نوعیت ثبت مقدم باشد.
    await passReceivedHawala(h.uid, accounts[1].uid, date, { hawalaStatusType: "hawala_status_cash" });
    const passed = await first<any>(`SELECT status, hawala_status_type FROM recieved_hawala WHERE uid=?`, [h.uid]);
    expect(passed.status).toBe("passed");
    expect(passed.hawala_status_type).toBe("hawala_status_cash");
    await cancelReceivedHawala(h.uid);
    const cancelled = await first<any>(`SELECT cancelled FROM recieved_hawala WHERE uid=?`, [h.uid]);
    expect(String(cancelled.cancelled)).toBe("yes");
    // فیلتر «لغوشده» باید همان حواله را نشان دهد و لیست پیش‌فرض نه
    const cancelledList = await hawalaList("rec", { status: "cancelled", pageSize: 200 });
    expect(cancelledList.rows.some((r: any) => r.uid === h.uid)).toBe(true);
    const activeList = await hawalaList("rec", { pageSize: 200 });
    expect(activeList.rows.some((r: any) => r.uid === h.uid)).toBe(false);
  });

  it("تبادله دوطرفه قید و سود ثبت می‌کند", async () => {
    const n = await createExchange([{
      date, exchangeType: "cash_exchange", salePurchase: "purchase",
      purchaseCurrency: usd, saleCurrency: afn, rate: 72.5,
      purchaseAmount: 100, saleAmount: 7250, profitLoss: 15, profitStatus: "profit",
      description: "آزمون تبادله",
    }]);
    expect(n).toBe(1);
    const ex = await first<any>(`SELECT * FROM exchange ORDER BY id DESC LIMIT 1`);
    expect(Number(ex.purchase_amount)).toBe(100);
    const st = await all<any>(`SELECT * FROM statement WHERE module_uid=?`, [ex.uid]);
    expect(st.length).toBe(2);
    const net = st.reduce((s, r) => s + Number(r.debit) - Number(r.credit), 0);
    expect(Math.abs(net)).toBeLessThan(10000);
  });

  it("انتقال بین دو حساب انجام و حذف می‌شود", async () => {
    const n = await createTransactions([{
      date, currency: usd, amount: 250, fromAccount: accounts[0].uid, toAccount: accounts[2].uid,
      fromCommission: 5, toCommission: 0, description: "آزمون انتقال", status: "pending",
    }]);
    expect(n).toBe(1);
    const tx = await first<any>(`SELECT * FROM transactions ORDER BY id DESC LIMIT 1`);
    const before = Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [tx.uid]));
    expect(before).toBeGreaterThan(0);
    // ستون‌های بنام/جمع باید مانند قید استیتمنت (اصل + کمیشن) پر شوند
    expect(Number(tx.transaction_debit_amount)).toBe(255);
    expect(Number(tx.transaction_credit_amount)).toBe(250);
    // لغو انتقال باید قید آن را برگرداند و تأیید دوباره آن را بازگرداند
    await setTransactionStatus(tx.uid, "cancelled");
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [tx.uid]))).toBe(0);
    await setTransactionStatus(tx.uid, "approved");
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [tx.uid]))).toBe(before);
    await deleteByUid("Transaction", tx.uid);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [tx.uid]))).toBe(0);
  });

  it("گزارش روزانه مفاد و ضرر تبادله علامت درست دارد", async () => {
    const d = "2027-01-02";
    await createExchange([
      { date: d, exchangeType: "cash_exchange", salePurchase: "purchase", purchaseCurrency: usd, saleCurrency: afn, rate: 72, purchaseAmount: 100, saleAmount: 7200, profitLoss: 30, profitStatus: "profit" },
      { date: d, exchangeType: "cash_exchange", salePurchase: "sale", purchaseCurrency: afn, saleCurrency: usd, rate: 71, purchaseAmount: 7100, saleAmount: 100, profitLoss: 10, profitStatus: "loss" },
    ]);
    const row = await first<any>(
      `SELECT SUM(CASE WHEN profit_status='loss' THEN -CAST(profit_loss AS REAL)
                       WHEN profit_status='profit' THEN CAST(profit_loss AS REAL) ELSE 0 END) AS profit
       FROM exchange WHERE exchange_date=?`, [d]
    );
    expect(Number(row.profit)).toBe(20);
  });

  it("مصرف تبادله‌ای با ارز و مبلغ دوم قید می‌شود", async () => {
    await setMeta("expense_account", accounts[3].uid);
    const n = await createExpense({
      date, category: "آزمون", currency: usd, amount: 100,
      currency2: afn, amount2: 7200, expenseType: "exchange_expense",
      description: "آزمون مصرف تبادله‌ای",
    });
    expect(n).toBe(1);
    const ex = await first<any>(`SELECT * FROM expenses WHERE description='آزمون مصرف تبادله‌ای' ORDER BY id DESC LIMIT 1`);
    const st = await all<any>(`SELECT * FROM statement WHERE module_uid=?`, [ex.uid]);
    expect(st.length).toBeGreaterThan(0);
    expect(st.every((r) => String(r.currency) === afn)).toBe(true);
    const credit = st.reduce((sum, r) => sum + Number(r.credit || 0), 0);
    expect(credit).toBe(7200);
    // طرف بدهکار باید روی حساب مصرف تنظیم‌شده ثبت شود
    const debitRow = st.find((r) => String(r.customer) === accounts[3].uid);
    expect(debitRow).toBeTruthy();
    expect(Number(debitRow.debit)).toBe(7200);
  });
});
