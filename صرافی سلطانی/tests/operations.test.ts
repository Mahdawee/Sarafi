// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { all, first, installAdapter, run, scalar, setMeta, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import { hawalaList, journalList, receivedCashHawalas } from "../src/db/queries";
import {
  createExchange, createReceivedHawala, createSentHawala, createTransactions, createExpense, createJournal,
  approvePendingTransactions, ensureTradeStatements,
  currencies, deleteByUid, deleteStatementDocument, getCompany, passReceivedHawala, cancelReceivedHawala, cancelSentHawala, setTransactionStatus, undoReceivedHawalaPass,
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

  it("حوالهٔ دریافتی در انتظار با سطر «حواله کنسلی» لغو می‌شود", async () => {
    const n = await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple",
      fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "900002",
      sender: "کریم", receiver: "رحیم", sendCurrency: usd, sendAmount: 500,
      commissionCurrency: afn, commission: 100, description: "آزمون دریافتی", status: "pending",
    }]);
    expect(n).toBe(1);
    const h = await first<any>(`SELECT * FROM recieved_hawala WHERE rec_hawala_num='900002'`);
    expect(h.hawala_status_type).toBe("hawala_status_account");

    const before = await all<any>(`SELECT * FROM statement WHERE module_uid=? ORDER BY id`, [h.uid]);
    expect(before.length).toBeGreaterThan(0);
    await cancelReceivedHawala(h.uid);

    const cancelled = await first<any>(`SELECT cancelled, status FROM recieved_hawala WHERE uid=?`, [h.uid]);
    expect(String(cancelled.cancelled)).toBe("yes");
    expect(String(cancelled.status)).toBe("cancelled");

    // اصل قیدها می‌مانند و برای هر قید یک سطر معکوس «حواله کنسلی» اضافه می‌شود.
    const after = await all<any>(`SELECT * FROM statement WHERE module_uid=? ORDER BY id`, [h.uid]);
    expect(after.length).toBe(before.length * 2);
    const reversal = after.find((r: any) =>
      String(r.description || "").includes("حواله کنسلی") && r.customer === accounts[0].uid);
    expect(reversal).toBeTruthy();
    expect(Number(reversal.credit)).toBe(500);
    const original = after.find((r: any) =>
      r.customer === accounts[0].uid && Number(r.debit) === 500 && !String(r.description).includes("حواله کنسلی"));
    expect(original).toBeTruthy();

    const cancelledList = await hawalaList("rec", { status: "cancelled", pageSize: 200 });
    expect(cancelledList.rows.some((r: any) => r.uid === h.uid)).toBe(true);
    const activeList = await hawalaList("rec", { pageSize: 200 });
    expect(activeList.rows.some((r: any) => r.uid === h.uid)).toBe(false);
  });

  it("حوالهٔ دریافتی اجراشده به انتظار برمی‌گردد و اثر اجرا و دخل حذف می‌شود", async () => {
    const n = await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple",
      fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "900003",
      sender: "کریم", receiver: "رحیم", sendCurrency: usd, sendAmount: 500,
      commissionCurrency: afn, commission: 100, description: "آزمون برگشت اجرا", status: "pending",
    }]);
    expect(n).toBe(1);
    const h = await first<any>(`SELECT * FROM recieved_hawala WHERE rec_hawala_num='900003'`);
    await passReceivedHawala(h.uid, accounts[1].uid, date, {
      hawalaStatusType: "hawala_status_cash", recAmount: 550,
    });
    const passed = await first<any>(`SELECT status, hawala_status_type, rec_amount FROM recieved_hawala WHERE uid=?`, [h.uid]);
    expect(passed.status).toBe("passed");
    expect(passed.hawala_status_type).toBe("hawala_status_cash");
    expect(Number(passed.rec_amount)).toBe(550);
    expect((await receivedCashHawalas((await getCompany()).uid)).some((r: any) => r.uid === h.uid)).toBe(true);

    await undoReceivedHawalaPass(h.uid);
    const pending = await first<any>(`SELECT status, status_date, to_account, rec_amount, hawala_status_type FROM recieved_hawala WHERE uid=?`, [h.uid]);
    expect(pending.status).toBe("pending");
    expect(pending.status_date).toBeNull();
    expect(pending.to_account).toBe(accounts[1].uid);
    expect(Number(pending.rec_amount)).toBe(500);
    expect(pending.hawala_status_type).toBe("hawala_status_account");
    expect((await receivedCashHawalas((await getCompany()).uid)).some((r: any) => r.uid === h.uid)).toBe(false);

    const passRows = await all<any>(`SELECT * FROM statement WHERE module_uid=? AND cross_check_id LIKE 'rec_hawala_pass_%'`, [h.uid]);
    expect(passRows.length).toBe(0);
    const fromDebit = await first<any>(
      `SELECT debit, credit, currency FROM statement WHERE module_uid=? AND cross_check_id=?`,
      [h.uid, `rec_hawala_from_debit_${h.uid}`]
    );
    expect(Number(fromDebit.debit)).toBe(500);
    expect(Number(fromDebit.credit)).toBe(0);
    expect(String(fromDebit.currency)).toBe(usd);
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
    // شرکت ارز خریداری‌شده را «جمع» و ارز فروخته‌شده را «بنام» می‌کند (مانند Mastersoft)
    const usdRow = st.find((r) => String(r.currency) === usd)!;
    const afnRow = st.find((r) => String(r.currency) === afn)!;
    expect(Number(usdRow.credit)).toBe(100);
    expect(Number(usdRow.debit)).toBe(0);
    expect(Number(afnRow.debit)).toBe(7250);
    expect(Number(afnRow.credit)).toBe(0);
    expect(Number(usdRow.rate)).toBe(72.5);
    expect(String(usdRow.description)).toContain("نرخ 72.5");
    const net = st.reduce((s, r) => s + Number(r.debit) - Number(r.credit), 0);
    expect(Math.abs(net)).toBeLessThan(10000);
  });

  it("تبادلهٔ از حساب، فقط حساب فعال مشتری را با طرف شرکت قید می‌کند", async () => {
    const company = await getCompany();
    const n = await createExchange([{
      date: "2026-12-20", exchangeType: "account_exchange", salePurchase: "purchase",
      purchaseCurrency: usd, saleCurrency: afn, rate: 70,
      purchaseAmount: 10, saleAmount: 700,
      purchaseAccount: accounts[0].uid, saleAccount: accounts[1].uid,
      description: "آزمون تبادله از حساب",
    }]);
    expect(n).toBe(1);
    const ex = await first<any>(`SELECT * FROM exchange WHERE description='آزمون تبادله از حساب'`);
    // در حالت خرید، حساب فروش فعال است و حساب خرید همان حساب شرکت می‌شود.
    expect(ex.purchase_account).toBe(company.uid);
    expect(ex.sale_account).toBe(accounts[1].uid);
    const st = await all<any>(`SELECT * FROM statement WHERE module_uid=?`, [ex.uid]);
    expect(st.length).toBe(4);
    const companyUsd = st.find((r) => r.customer === company.uid && String(r.currency) === usd)!;
    const companyAfn = st.find((r) => r.customer === company.uid && String(r.currency) === afn)!;
    const customerUsd = st.find((r) => r.customer === accounts[1].uid && String(r.currency) === usd)!;
    const customerAfn = st.find((r) => r.customer === accounts[1].uid && String(r.currency) === afn)!;
    expect(Number(companyUsd.credit)).toBe(10);
    expect(Number(companyAfn.debit)).toBe(700);
    expect(Number(customerUsd.debit)).toBe(10);
    expect(Number(customerAfn.credit)).toBe(700);
    expect(String(customerUsd.description)).toContain("نرخ 70");

    // در حالت فروش، حساب خرید فعال است و حساب فروش همان حساب شرکت می‌شود.
    const n2 = await createExchange([{
      date: "2026-12-20", exchangeType: "account_exchange", salePurchase: "sale",
      purchaseCurrency: usd, saleCurrency: afn, rate: 70,
      purchaseAmount: 10, saleAmount: 700,
      purchaseAccount: accounts[0].uid, saleAccount: accounts[1].uid,
      description: "آزمون تبادله از حساب فروش",
    }]);
    expect(n2).toBe(1);
    const ex2 = await first<any>(`SELECT * FROM exchange WHERE description='آزمون تبادله از حساب فروش'`);
    expect(ex2.purchase_account).toBe(accounts[0].uid);
    expect(ex2.sale_account).toBe(company.uid);
    const st2 = await all<any>(`SELECT * FROM statement WHERE module_uid=?`, [ex2.uid]);
    expect(st2.length).toBe(4);
    const cust2Usd = st2.find((r) => r.customer === accounts[0].uid && String(r.currency) === usd)!;
    const cust2Afn = st2.find((r) => r.customer === accounts[0].uid && String(r.currency) === afn)!;
    expect(Number(cust2Usd.debit)).toBe(10);
    expect(Number(cust2Afn.credit)).toBe(700);
  });

  it("تبادله با حساب دو مشتری، هر ارز را در جمع/بنام درست طرفین قید می‌کند", async () => {
    const n = await createExchange([{
      date: "2026-12-20", exchangeType: "client_to_client",
      purchaseCurrency: usd, saleCurrency: afn, rate: 70,
      purchaseAmount: 10, saleAmount: 700,
      purchaseAccount: accounts[0].uid, saleAccount: accounts[1].uid,
      description: "آزمون تبادله حساب به حساب",
    }]);
    expect(n).toBe(1);
    const ex = await first<any>(`SELECT * FROM exchange WHERE description='آزمون تبادله حساب به حساب'`);
    const st = await all<any>(`SELECT * FROM statement WHERE module_uid=?`, [ex.uid]);
    expect(st.length).toBe(4);
    const pUsd = st.find((r) => r.customer === accounts[0].uid && String(r.currency) === usd)!;
    const pAfn = st.find((r) => r.customer === accounts[0].uid && String(r.currency) === afn)!;
    const sUsd = st.find((r) => r.customer === accounts[1].uid && String(r.currency) === usd)!;
    const sAfn = st.find((r) => r.customer === accounts[1].uid && String(r.currency) === afn)!;
    // خریدار دالر: دالر می‌گیرد (جمع) و افغانی می‌دهد (بنام)
    expect(Number(pUsd.debit)).toBe(10);
    expect(Number(pUsd.credit)).toBe(0);
    expect(Number(pAfn.credit)).toBe(700);
    expect(Number(pAfn.debit)).toBe(0);
    // خریدار دوم: افغانی می‌دهد (بنام) و دالر می‌گیرد (جمع)
    expect(Number(sUsd.credit)).toBe(10);
    expect(Number(sUsd.debit)).toBe(0);
    expect(Number(sAfn.debit)).toBe(700);
    expect(Number(sAfn.credit)).toBe(0);
    expect(Number(pUsd.rate)).toBe(70);
    expect(String(sAfn.description)).toContain("نرخ 70");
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

  it("تأیید گروهی انتقالات قیدها را تکرار نمی‌کند و قید گم‌شده را بازمی‌سازد", async () => {
    const n = await createTransactions([
      { date, currency: usd, amount: 100, fromAccount: accounts[0].uid, toAccount: accounts[1].uid,
        fromCommission: 5, toCommission: 2, description: "تأیید گروهی الف", status: "pending" },
      { date, currency: usd, amount: 50, fromAccount: accounts[1].uid, toAccount: accounts[2].uid,
        description: "تأیید گروهی ب", status: "pending" },
    ]);
    expect(n).toBe(2);
    const txs = await all<any>(`SELECT * FROM transactions WHERE description IN ('تأیید گروهی الف','تأیید گروهی ب') ORDER BY id`);
    expect(txs.length).toBe(2);
    const before = new Map<string, number>();
    for (const t of txs) before.set(t.uid, Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [t.uid])));
    expect(before.get(txs[0].uid)).toBe(4); // بنام + جمع + دو کمیشن شرکت
    expect(before.get(txs[1].uid)).toBe(2);

    expect(await approvePendingTransactions(txs.map((t) => t.uid))).toBe(2);
    const approved = await all<any>(`SELECT uid, status FROM transactions WHERE uid IN (?,?)`, txs.map((t) => t.uid));
    expect(approved.every((t) => t.status === "approved")).toBe(true);
    for (const t of txs) {
      expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [t.uid]))).toBe(before.get(t.uid));
    }
    const dup = await first<any>(`SELECT COUNT(*) AS n, COUNT(DISTINCT cross_check_id) AS d FROM statement WHERE module_uid=?`, [txs[0].uid]);
    expect(Number(dup.n)).toBe(Number(dup.d));
    expect(String((await first<any>(`SELECT description FROM statement WHERE module_uid=? AND customer=? AND debit>0`, [txs[0].uid, accounts[0].uid])).description))
      .toContain("شامل کمیشن برد 5");

    // فراخوانی دوم روی همان‌ها نباید چیزی تغییر دهد یا قید تکراری بسازد
    expect(await approvePendingTransactions(txs.map((t) => t.uid))).toBe(0);

    // اگر قید یک انتقال (مثلاً از دادهٔ قدیمی) گم شده باشد، تأیید آن را بازمی‌سازد
    const repair = await first<any>(`SELECT * FROM transactions WHERE uid=?`, [txs[0].uid]);
    await run(`DELETE FROM statement WHERE module_uid=?`, [repair.uid]);
    await run(`UPDATE transactions SET status='pending' WHERE id=?`, [repair.id]);
    expect(await approvePendingTransactions([repair.uid])).toBe(1);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [repair.uid]))).toBe(4);
    expect(String((await first<any>(`SELECT status FROM transactions WHERE uid=?`, [repair.uid])).status)).toBe("approved");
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

  it("قیدهای گم‌شدهٔ استیتمنت انتقال و تبادله بازسازی می‌شوند و تکراری نمی‌شوند", async () => {
    const n = await createTransactions([{
      date: "2024-05-15", currency: afn, amount: 200000,
      fromAccount: accounts[0].uid, toAccount: accounts[1].uid,
      fromCommission: 1000, toCommission: 2000,
      description: "آزمون بازسازی قید انتقال", status: "pending",
    }]);
    expect(n).toBe(1);
    const tx = await first<any>(`SELECT * FROM transactions WHERE description='آزمون بازسازی قید انتقال'`);
    await run(`DELETE FROM statement WHERE module_uid=?`, [tx.uid]);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [tx.uid]))).toBe(0);

    const exN = await createExchange([{
      date: "2024-05-15", exchangeType: "client_to_client",
      purchaseCurrency: usd, saleCurrency: afn, rate: 64,
      purchaseAmount: 1000, saleAmount: 64000,
      purchaseAccount: accounts[1].uid, saleAccount: accounts[2].uid,
      description: "آزمون بازسازی قید تبادله",
    }]);
    expect(exN).toBe(1);
    const ex = await first<any>(`SELECT * FROM exchange WHERE description='آزمون بازسازی قید تبادله'`);
    await run(`DELETE FROM statement WHERE module_uid=?`, [ex.uid]);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [ex.uid]))).toBe(0);

    const restored = await ensureTradeStatements(true);
    expect(restored).toBeGreaterThanOrEqual(8);
    // انتقال: بنام + جمع + دو کمیشن شرکت
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [tx.uid]))).toBe(4);
    // تبادلهٔ مشتری‌به‌مشتری: چهار قید (دو ارز برای هر طرف)
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [ex.uid]))).toBe(4);
    const txFrom = await first<any>(`SELECT * FROM statement WHERE module_uid=? AND customer=? AND debit>0`, [tx.uid, accounts[0].uid]);
    expect(Number(txFrom.debit)).toBe(201000);
    const exCustomer = await first<any>(`SELECT * FROM statement WHERE module_uid=? AND customer=? AND currency=?`, [ex.uid, accounts[1].uid, usd]);
    expect(Number(exCustomer.debit)).toBe(1000);

    // قید مشتری که در بکاپ hide=yes مانده باشد، باید آشکار شود (کمیشن شرکت نه)
    await run(`UPDATE statement SET hide='yes' WHERE module_uid=? AND customer IN (?,?)`,
      [tx.uid, accounts[0].uid, accounts[1].uid]);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=? AND hide='yes' AND customer IN (?,?)`,
      [tx.uid, accounts[0].uid, accounts[1].uid]))).toBe(2);
    expect(await ensureTradeStatements(true)).toBeGreaterThanOrEqual(2);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=? AND hide='yes' AND customer IN (?,?)`,
      [tx.uid, accounts[0].uid, accounts[1].uid]))).toBe(0);

    // اجرای دوباره نباید هیچ قید تکراری بسازد
    const before = Number(await scalar(`SELECT COUNT(*) FROM statement`));
    expect(await ensureTradeStatements(true)).toBe(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement`))).toBe(before);
  });


  it("ژورنال تبادله‌ای قیدهای دو ارزی و قید پنهان شرکت را درست می‌سازد", async () => {
    const n = await createJournal([{
      date, transType: "credit", account: accounts[0].uid,
      journalType: "exchange", paidCurrency: usd, paidAmount: 100,
      recCurrency: afn, recAmount: 7200, rate: 72, formula: "multiply",
      description: "آزمون ژورنال تبادله",
    }]);
    expect(n).toBe(1);
    const j = await first<any>(`SELECT * FROM journal WHERE description='آزمون ژورنال تبادله' ORDER BY id DESC LIMIT 1`);
    expect(j.journal_type).toBe("exchange");
    expect(j.paid_currency).toBe(usd);
    expect(j.recieved_currency).toBe(afn);
    const st = await all<any>(`SELECT * FROM statement WHERE module_uid=?`, [j.uid]);
    expect(st.length).toBe(4);
    const customerAfn = st.find((r) => r.customer === accounts[0].uid && r.currency === afn);
    const customerUsd = st.find((r) => r.customer === accounts[0].uid && r.currency === usd);
    expect(Number(customerAfn?.credit)).toBe(7200);
    expect(Number(customerUsd?.debit)).toBe(100);
    expect(st.filter((r) => String(r.hide) === "yes").length).toBe(2);
  });

  it("مرتب‌سازی مبالغ روزنامه در SQL عددی است نه متنی", async () => {
    const n = await createJournal([
      { date, transType: "credit", account: accounts[0].uid, currency: usd, amount: 1254, description: "SORTNUM" },
      { date, transType: "credit", account: accounts[0].uid, currency: usd, amount: 1253, description: "SORTNUM" },
    ]);
    expect(n).toBe(2);
    const asc = await journalList({ q: "SORTNUM", sortKey: "recieved_amount", sortDir: "asc", pageSize: 50 });
    expect(asc.rows.map((r: any) => Number(r.recieved_amount))).toEqual([1253, 1254]);
    const desc = await journalList({ q: "SORTNUM", sortKey: "recieved_amount", sortDir: "desc", pageSize: 50 });
    expect(desc.rows.map((r: any) => Number(r.recieved_amount))).toEqual([1254, 1253]);
  });

  it("تأیید بدون آرگومان همهٔ انتقالات در انتظار پایگاه داده را تأیید می‌کند", async () => {
    const pendingBefore = Number(await scalar(`SELECT COUNT(*) FROM transactions WHERE LOWER(COALESCE(status,'pending'))='pending'`));
    expect(pendingBefore).toBeGreaterThan(0); // first.sql دو انتقال در انتظار دارد
    const approved = await approvePendingTransactions();
    expect(approved).toBe(pendingBefore);
    expect(Number(await scalar(`SELECT COUNT(*) FROM transactions WHERE LOWER(COALESCE(status,'pending'))='pending'`))).toBe(0);
  });
  it("حذف سند از استیتمنت، سند و همهٔ قیدهایش را پاک می‌کند و ماندهٔ مشتری را برمی‌گرداند", async () => {
    const acc = accounts[0].uid;
    const sumFor = async () => Number(await scalar(
      `SELECT COALESCE(SUM(CAST(credit AS REAL)-CAST(debit AS REAL)),0) FROM statement WHERE customer=? AND currency=? AND COALESCE(hide,'no')<>'yes'`,
      [acc, usd],
    ));
    const before = await sumFor();
    await createJournal([{ date, transType: "credit", account: acc, currency: usd, amount: 321, description: "آزمون حذف از استیتمنت" }]);
    const j = await first<any>(`SELECT uid FROM journal WHERE description=? ORDER BY id DESC LIMIT 1`, ["آزمون حذف از استیتمنت"]);
    expect(j?.uid).toBeTruthy();
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [j.uid]))).toBeGreaterThan(0);
    expect(await sumFor()).not.toBe(before);

    await deleteStatementDocument("journal", j.uid);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [j.uid]))).toBe(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE uid=?`, [j.uid]))).toBe(0);
    expect(await sumFor()).toBeCloseTo(before, 6);
  });

  it("ردیفی که به سند وصل نیست یا جدول ناشناخته دارد حذف نمی‌شود", async () => {
    await expect(deleteStatementDocument("statement", "x")).rejects.toThrow();
    await expect(deleteStatementDocument("journal", "")).rejects.toThrow();
  });
});
