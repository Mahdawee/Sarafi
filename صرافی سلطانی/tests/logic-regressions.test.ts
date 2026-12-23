import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { all, first, installAdapter, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import {
  createExchange, createJournal, createReceivedHawala, createSentHawala, currencies,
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

describe("رفع باگ‌های محاسباتی", () => {
  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
    accounts = await all<any>(`SELECT uid FROM customers WHERE COALESCE(is_customer,'yes')='yes' AND COALESCE(built_in,'no')<>'yes' LIMIT 4`);
    const cs = await currencies();
    usd = cs.find((c) => c.name.includes("دالر"))!.uid;
    afn = cs.find((c) => c.name.includes("افغانی"))!.uid;
  }, 60000);

  it("کمیشن رسید و برد حوالهٔ ارسالی هر یک در ارز خودش قید می‌شود", async () => {
    await createSentHawala([{
      date, hawalaType: "sent_hawala_cash", hawalaIsRate: "simple",
      hawalaNum: "910001", sender: "الف", receiver: "ب",
      sendCurrency: usd, sendAmount: 1000,
      creditCommissionCurrency: afn, creditCommission: 200,
      debitCommissionCurrency: usd, debitCommission: 50,
    }]);
    const h = await first<any>(`SELECT * FROM sent_hawala WHERE hawala_num='910001'`);
    const rows = await all<any>(
      `SELECT currency, credit, debit FROM statement WHERE module_uid=? AND is_commission='yes'`,
      [h.uid]
    );
    const byCcy = new Map(rows.map((r) => [String(r.currency), r]));
    expect(Number(byCcy.get(afn)?.credit)).toBe(200);
    expect(Number(byCcy.get(usd)?.credit)).toBe(50);
    expect(rows.every((r) => Number(r.debit) === 0)).toBe(true);
    expect(rows.length).toBe(2);
  });

  it("متن تفصیل/جزئیات فقط یادداشت است و در مبلغ یا تعداد قیدها اثر ندارد", async () => {
    // سناریوی گزارش‌شده: حوالهٔ ۳٬۷۷۳ دالری با یادداشت «درک ۱۴۰۰۰ درهم».
    // عدد داخل تفصیل نباید به مبلغ حواله یا قیدهای استیتمنت راه پیدا کند.
    await createSentHawala([{
      date, hawalaType: "sent_hawala_cash", hawalaIsRate: "simple",
      hawalaNum: "910900", sender: "یادداشت", receiver: "آزمون",
      sendCurrency: usd, sendAmount: 3773,
      description: "درک 14000 درهم",
    }]);
    const h = await first<any>(`SELECT uid FROM sent_hawala WHERE hawala_num='910900'`);
    const rows = await all<any>(`SELECT debit, credit, description FROM statement WHERE module_uid=?`, [h.uid]);
    const totalDebit = rows.reduce((sum, row) => sum + Number(row.debit || 0), 0);
    expect(totalDebit).toBe(3773);
    expect(rows.some((row) => Number(row.debit) === 14000 || Number(row.credit) === 14000)).toBe(false);
    expect(rows.every((row) => String(row.description).includes("درک 14000 درهم"))).toBe(true);

    const account = accounts[2].uid;
    await createJournal([{
      date, account, transType: "credit", journalType: "simple",
      currency: usd, amount: 123.45, description: "درک 999999 درهم",
    }]);
    const journal = await first<any>(`SELECT uid FROM journal WHERE account=? ORDER BY id DESC LIMIT 1`, [account]);
    const jrows = await all<any>(`SELECT debit, credit, customer FROM statement WHERE module_uid=?`, [journal.uid]);
    const accountRow = jrows.find((row) => row.customer === account)!;
    expect(accountRow).toBeTruthy();
    expect(Number(accountRow.credit)).toBe(123.45);
    expect(Number(accountRow.debit)).toBe(0);
    expect(jrows.every((row) => Number(row.debit) !== 999999 && Number(row.credit) !== 999999)).toBe(true);
  });

  it("اجرای گروهی حواله‌های دریافتی اتمیک است و نقد/به‌حساب را درست ثبت می‌کند", async () => {
    await createReceivedHawala([
      { date: "2024-03-01", recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple", fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "940001", sender: "الف", receiver: "ب", sendCurrency: usd, sendAmount: 100, status: "pending" },
      { date: "2024-03-02", recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple", fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "940002", sender: "ج", receiver: "د", sendCurrency: usd, sendAmount: 200, status: "pending" },
    ]);
    const hs = await all<any>(`SELECT uid, rec_hawala_num FROM recieved_hawala WHERE rec_hawala_num IN (940001,940002) ORDER BY rec_hawala_num`);
    const n = await passReceivedHawalaBatch(hs.map((h) => h.uid), accounts[2].uid, "2024-03-10", { hawalaStatusType: "hawala_status_account" });
    expect(n).toBe(2);
    const passed = await all<any>(`SELECT status, to_account, hawala_status_type FROM recieved_hawala WHERE uid IN (?,?)`, [hs[0].uid, hs[1].uid]);
    expect(passed.every((h) => h.status === "passed" && h.to_account === accounts[2].uid && h.hawala_status_type === "hawala_status_account")).toBe(true);
    const sum = await first<any>(`SELECT SUM(CAST(credit AS REAL)) AS c FROM statement WHERE customer=? AND date(statement_date)='2024-03-10'`, [accounts[2].uid]);
    expect(Number(sum?.c || 0)).toBeGreaterThanOrEqual(300);

    // نقد: قید شرکت باید مخفی و نوعیت اجرا cash باشد.
    await createReceivedHawala([{ date: "2024-03-03", recHawalaType: "rec_hawala_without_account", hawalaIsRate: "simple", fromAccount: accounts[0].uid, hawalaNum: "940003", sender: "هـ", receiver: "و", sendCurrency: usd, sendAmount: 50, status: "pending" }]);
    const cashRow = await first<any>(`SELECT uid FROM recieved_hawala WHERE rec_hawala_num=940003`);
    const company = await getCompany();
    expect(await passReceivedHawalaBatch([cashRow.uid], company.uid, "2024-03-11", { hawalaStatusType: "hawala_status_cash" })).toBe(1);
    const cash = await first<any>(`SELECT status, hawala_status_type FROM recieved_hawala WHERE uid=?`, [cashRow.uid]);
    expect(cash?.status).toBe("passed");
    expect(cash?.hawala_status_type).toBe("hawala_status_cash");
    const hidden = await first<any>(`SELECT hide FROM statement WHERE module_uid=? AND cross_check_id LIKE 'rec_hawala_pass_to_%'`, [cashRow.uid]);
    expect(hidden?.hide).toBe("yes");

    // اگر یکی از شناسه‌ها معتبر نباشد، هیچ‌کدام نباید تغییر کند.
    await createReceivedHawala([{ date: "2024-03-04", recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple", fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "940004", sender: "ز", receiver: "ح", sendCurrency: usd, sendAmount: 70, status: "pending" }]);
    const valid = await first<any>(`SELECT uid FROM recieved_hawala WHERE rec_hawala_num=940004`);
    await expect(passReceivedHawalaBatch([valid.uid, "NOPE"], accounts[2].uid, "2024-03-12", { hawalaStatusType: "hawala_status_account" })).rejects.toThrow();
    const untouched = await first<any>(`SELECT status FROM recieved_hawala WHERE uid=?`, [valid.uid]);
    expect(untouched?.status).toBe("pending");
  });

  it("تاریخِ هر ردیف صف جداگانه در حوالهٔ ارسالی و دریافتی ذخیره می‌شود", async () => {
    const sent = await createSentHawala([
      { date: "2024-02-01", hawalaType: "sent_hawala_cash", hawalaIsRate: "simple", hawalaNum: "930001", sender: "الف", receiver: "ب", sendCurrency: usd, sendAmount: 10 },
      { date: "2024-02-02", hawalaType: "sent_hawala_cash", hawalaIsRate: "simple", hawalaNum: "930002", sender: "ج", receiver: "د", sendCurrency: usd, sendAmount: 20 },
    ]);
    expect(sent).toBe(2);
    const sentRows = await all<any>(`SELECT hawala_num, hawala_date FROM sent_hawala WHERE hawala_num IN ('930001','930002') ORDER BY hawala_num`);
    expect(sentRows.map((r) => r.hawala_date)).toEqual(["2024-02-01", "2024-02-02"]);

    const rec = await createReceivedHawala([
      { date: "2024-02-03", recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple", fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "930003", sender: "هـ", receiver: "و", sendCurrency: usd, sendAmount: 30, status: "pending" },
      { date: "2024-02-04", recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple", fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "930004", sender: "ز", receiver: "ح", sendCurrency: usd, sendAmount: 40, status: "pending" },
    ]);
    expect(rec).toBe(2);
    const recRows = await all<any>(`SELECT rec_hawala_num, rec_hawala_date FROM recieved_hawala WHERE rec_hawala_num IN (930003,930004) ORDER BY rec_hawala_num`);
    expect(recRows.map((r) => r.rec_hawala_date)).toEqual(["2024-02-03", "2024-02-04"]);
  });

  it("کمیشن برد حوالهٔ دریافتی نادیده گرفته نمی‌شود و کمیشن پاس هم قید می‌شود", async () => {
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaIsRate: "simple",
      fromAccount: accounts[0].uid, toAccount: accounts[1].uid, hawalaNum: "910002",
      sender: "ج", receiver: "د", sendCurrency: usd, sendAmount: 500,
      commissionCurrency: afn, commission: 100,
      debitCommissionCurrency: usd, debitCommission: 5,
      status: "pending",
    }]);
    const h = await first<any>(`SELECT * FROM recieved_hawala WHERE rec_hawala_num='910002'`);
    const com = await all<any>(
      `SELECT currency, credit, debit FROM statement WHERE module_uid=? AND is_commission='yes'`,
      [h.uid]
    );
    const byCcy = new Map(com.map((r) => [String(r.currency), r]));
    expect(Number(byCcy.get(afn)?.credit)).toBe(100);
    expect(Number(byCcy.get(usd)?.debit)).toBe(5);
    await passReceivedHawala(h.uid, accounts[2].uid, date, {
      recCurrency: usd, recAmount: 500, passCommission: 20, passCommissionCurrency: afn,
    });
    const passCom = await first<any>(
      `SELECT currency, credit FROM statement WHERE module_uid=? AND cross_check_id LIKE 'rec_hawala_pass_commission_%'`,
      [h.uid]
    );
    expect(passCom?.currency).toBe(afn);
    expect(Number(passCom?.credit)).toBe(20);
  });

  it("مفاد/نقص منفی تبادله با علامت درست و مبلغ مثبت ذخیره می‌شود", async () => {
    await createExchange([{
      date, exchangeType: "cash_exchange", salePurchase: "purchase",
      purchaseCurrency: usd, saleCurrency: afn, rate: 72,
      purchaseAmount: 100, saleAmount: 7200,
      profitLoss: -500, profitStatus: "loss",
    }]);
    const ex = await first<any>(`SELECT * FROM exchange ORDER BY id DESC LIMIT 1`);
    expect(ex.profit_status).toBe("loss");
    expect(Number(ex.profit_loss)).toBe(500);
  });

  it("فارمول تقسیم و نرخ خالی، طرف دوم تبادله را درست حساب می‌کند", async () => {
    await createExchange([{
      date, exchangeType: "cash_exchange", salePurchase: "purchase",
      purchaseCurrency: afn, saleCurrency: usd, rate: 70,
      purchaseAmount: 7000, saleAmount: 0,
      formula: "divide", calculationInput: "purchase_amount",
    }]);
    const ex = await first<any>(`SELECT * FROM exchange ORDER BY id DESC LIMIT 1`);
    expect(ex.exchange_calculation_type).toBe("divide");
    expect(ex.calculation_input).toBe("purchase_amount");
    expect(Number(ex.sale_amount)).toBe(100);
  });

  it("داشبورد گردش نقدی امروز را از اثر ژورنال و در جهت درست می‌خواند", async () => {
    const today = todaySql();
    await createJournal([{
      date: today, transType: "credit", account: accounts[0].uid, journalType: "simple",
      currency: usd, amount: 100,
    }]);
    const d = await dashboardData();
    const row = (d.cashToday as any[]).find((r) => r.currency === usd);
    expect(row?.net).toBe(100);
  });

  it("نمبر حواله برای هر نمایندگی جداگانه ادامه پیدا می‌کند", async () => {
    const repA = accounts[0].uid;
    const repB = accounts[1].uid;
    const maxSentA = Number((await first<any>(
      `SELECT MAX(CAST(hawala_num AS INTEGER)) AS m FROM sent_hawala WHERE to_account=?`, [repA]
    ))?.m ?? 0);
    const maxSentB = Number((await first<any>(
      `SELECT MAX(CAST(hawala_num AS INTEGER)) AS m FROM sent_hawala WHERE to_account=?`, [repB]
    ))?.m ?? 0);
    await createSentHawala([{
      date, hawalaType: "sent_hawala_cash", hawalaNum: String(maxSentA + 10),
      toAccount: repA, sender: "نمایندگی الف", receiver: "گیرنده",
      sendCurrency: usd, sendAmount: 100,
    }]);
    expect(await nextHawalaNumber("sent", repA)).toBe(String(maxSentA + 11));
    expect(await nextHawalaNumber("sent", repB)).toBe(String(maxSentB + 1));

    // اگر شماره‌گذاری یک نمایندگی قبلاً به ۹۰۰ رسیده ولی آخرین حوالهٔ آن
    // (بر اساس تاریخ) ۱۳۶ است، شمارهٔ بعدی باید ۱۳۷ باشد نه ۹۰۱.
    const resetRep = "REP_LATEST_DATE_TEST";
    await createSentHawala([{
      date: "2999-01-01", hawalaType: "sent_hawala_cash", hawalaNum: "900",
      toAccount: resetRep, sender: "الف", receiver: "ب",
      sendCurrency: usd, sendAmount: 100,
    }]);
    await createSentHawala([{
      date: "2999-01-02", hawalaType: "sent_hawala_cash", hawalaNum: "136",
      toAccount: resetRep, sender: "الف", receiver: "ب",
      sendCurrency: usd, sendAmount: 100,
    }]);
    expect(await nextHawalaNumber("sent", resetRep)).toBe("137");

    const maxRecA = Number((await first<any>(
      `SELECT MAX(CAST(rec_hawala_num AS INTEGER)) AS m FROM recieved_hawala WHERE from_account=?`, [repA]
    ))?.m ?? 0);
    const maxRecB = Number((await first<any>(
      `SELECT MAX(CAST(rec_hawala_num AS INTEGER)) AS m FROM recieved_hawala WHERE from_account=?`, [repB]
    ))?.m ?? 0);
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaNum: String(maxRecA + 10),
      fromAccount: repA, toAccount: accounts[2].uid, sender: "فرستنده", receiver: "گیرنده",
      sendCurrency: usd, sendAmount: 100, status: "pending",
    }]);
    expect(await nextHawalaNumber("rec", repA)).toBe(String(maxRecA + 11));
    expect(await nextHawalaNumber("rec", repB)).toBe(String(maxRecB + 1));

    await createReceivedHawala([{
      date: "2999-01-01", recHawalaType: "rec_hawala_with_account", hawalaNum: "900",
      fromAccount: resetRep, toAccount: accounts[2].uid, sender: "الف", receiver: "ب",
      sendCurrency: usd, sendAmount: 100, status: "pending",
    }]);
    await createReceivedHawala([{
      date: "2999-01-02", recHawalaType: "rec_hawala_with_account", hawalaNum: "136",
      fromAccount: resetRep, toAccount: accounts[2].uid, sender: "الف", receiver: "ب",
      sendCurrency: usd, sendAmount: 100, status: "pending",
    }]);
    expect(await nextHawalaNumber("rec", resetRep)).toBe("137");
  });

  it("افتتاحیهٔ واردشدهٔ بدون قید استیتمنت ترمیم می‌شود و شمارهٔ حساب تکراری نیست", async () => {
    const customerUid = uid("CUS");
    await insertRow("customers", {
      uid: customerUid, firstname: "مشتری", lastname: "آزمون افتتاحیه",
      type: "customer", is_customer: "no", account: "998877",
      status: "active", created_at: nowSql(), import_query: "no",
    });
    await insertRow("customer_opening_balance", {
      uid: uid("OB"), customer_id: customerUid, currency: usd,
      debit: "77", credit: "0", created_at: "2024-01-02 10:00:00", import_query: "no",
    });
    // مسیر قدیمی: مبلغ فقط در JSON ستون مشتری است و در جدول رسمی نیست.
    const jsonCustomer = uid("CUS");
    await insertRow("customers", {
      uid: jsonCustomer, firstname: "مشتری", lastname: "آزمون JSON",
      type: "customer", is_customer: "no", account: "998878",
      opening_balance: JSON.stringify({ [`debit_${usd}`]: "55", [`credit_${usd}`]: "0" }),
      status: "active", created_at: "2024-01-03 09:00:00", import_query: "no",
    });
    expect(await ensureOpeningBalanceStatements(true)).toBeGreaterThan(0);
    const st = await first<any>(
      `SELECT * FROM statement WHERE customer=? AND module_name='Opening Balance'`,
      [customerUid]
    );
    expect(Number(st?.debit)).toBe(77);
    expect(st?.statement_date).toBe("2024-01-02");
    expect(st?.entry_type).toBe("ob");
    expect(st?.hide).toBe("no");
    const stJson = await first<any>(
      `SELECT * FROM statement WHERE customer=? AND module_name='Opening Balance'`,
      [jsonCustomer]
    );
    expect(Number(stJson?.debit)).toBe(55);
    expect(stJson?.statement_date).toBe("2024-01-03");
    const obJson = await first<any>(
      `SELECT * FROM customer_opening_balance WHERE customer_id=? AND currency=?`,
      [jsonCustomer, usd]
    );
    expect(Number(obJson?.debit)).toBe(55);
    expect(await customerAccountExists("998877")).toBe(true);
    expect(await customerAccountExists("998877", customerUid)).toBe(false);
    const next = await nextCustomerAccount();
    expect(next).toBe("998879");
    expect(await customerAccountExists(next)).toBe(false);
  });

  it("ماندهٔ مشتریان قیدهای پنهان شرکت را خنثی نمی‌کند", async () => {
    const company = await getCompany();
    const before = new Map((await balancesByCurrency()).map((r) => [r.uid, r.net]));
    await createJournal([{
      date, transType: "credit", account: accounts[3].uid, journalType: "simple",
      currency: usd, amount: 100,
    }]);
    const after = new Map((await balancesByCurrency()).map((r) => [r.uid, r.net]));
    const delta = (after.get(usd) || 0) - (before.get(usd) || 0);
    expect(Math.round(delta * 100) / 100).toBe(-100);
    // قید شرکت (پنهان) باید همچنان در استیتمنت باشد، فقط در جمع مشتریان نیاید.
    const companyRows = await all<any>(`SELECT * FROM statement WHERE customer=? AND module_name='Journal'`, [company.uid]);
    expect(companyRows.length).toBeGreaterThan(0);
    expect(companyRows.every((r) => r.hide === "yes")).toBe(true);
  });
});
