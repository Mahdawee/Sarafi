import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  all, first, installAdapter, run, scalar,
  type RunResult, type SqlAdapter, type SqlValue,
} from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import {
  createReceivedHawala, createSentHawala, createTransactions, currencies, ensureTradeStatements, getCompany,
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

async function visibleBalance(customer: string, currency: string): Promise<number> {
  return Number(await scalar(
    `SELECT COALESCE(SUM(CAST(credit AS REAL)-CAST(debit AS REAL)),0)
     FROM statement WHERE customer=? AND currency=? AND COALESCE(hide,'no')<>'yes'`,
    [customer, currency]
  ) ?? 0);
}

describe("ترمیم کامل قیدهای استیتمنت حواله‌ها", () => {
  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
    accounts = await all<any>(
      `SELECT uid FROM customers
       WHERE COALESCE(is_customer,'yes')='yes'
         AND COALESCE(built_in,'no')<>'yes'
         AND COALESCE(is_safe_equalance,'no')<>'yes'
       ORDER BY id LIMIT 4`
    );
    const cs = await currencies();
    usd = cs.find((c) => c.name.includes("دالر"))!.uid;
    afn = cs.find((c) => c.name.includes("افغانی"))!.uid;
  }, 60000);

  it("قید مشتریِ پنهان‌مانده (entry_type خالی) در استیتمنت آشکار می‌شود", async () => {
    const h = await first<any>(
      `SELECT r.uid, r.from_account, r.rec_currency, r.rec_amount, s.id AS statement_id
       FROM recieved_hawala r
       JOIN statement s ON s.module_uid=r.uid AND s.customer=r.from_account
       WHERE CAST(s.debit AS REAL)>0
       ORDER BY r.id LIMIT 1`
    );
    expect(h).toBeTruthy();
    const before = await visibleBalance(h.from_account, h.rec_currency);
    const countBefore = Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [h.uid]));
    // همان حالتی که در بکاپ‌های قدیمی دیده می‌شود: قید مشتری با hide=yes و
    // entry_type خالی. نه استیتمنت آن را نشان می‌دهد، نه ترمیم قبلی آشکارش می‌کرد.
    await run(`UPDATE statement SET hide='yes', entry_type='' WHERE id=?`, [h.statement_id]);
    expect(await visibleBalance(h.from_account, h.rec_currency)).toBe(before + Number(h.rec_amount));

    const repaired = await ensureTradeStatements(true);
    expect(repaired).toBeGreaterThanOrEqual(1);
    expect(await visibleBalance(h.from_account, h.rec_currency)).toBe(before);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [h.uid]))).toBe(countBefore);
  });

  it("قید بدهکار نمایندگی در حوالهٔ دریافتی گم‌شده، دقیقاً یک بار بازسازی می‌شود", async () => {
    const h = await first<any>(
      `SELECT r.uid, r.from_account, r.rec_currency, r.rec_amount, s.id AS statement_id
       FROM recieved_hawala r
       JOIN statement s ON s.module_uid=r.uid AND s.customer=r.from_account
       WHERE CAST(s.debit AS REAL)>0
       ORDER BY r.id DESC LIMIT 1`
    );
    const before = await visibleBalance(h.from_account, h.rec_currency);
    const countBefore = Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [h.uid]));
    await run(`DELETE FROM statement WHERE id=?`, [h.statement_id]);
    expect(await visibleBalance(h.from_account, h.rec_currency))
      .toBe(before + Number((await first<any>(`SELECT rec_amount FROM recieved_hawala WHERE uid=?`, [h.uid]))?.rec_amount || 0));

    expect(await ensureTradeStatements(true)).toBeGreaterThanOrEqual(1);
    expect(await visibleBalance(h.from_account, h.rec_currency)).toBe(before);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [h.uid]))).toBe(countBefore);
    // اجرای دوباره نباید تکرار بسازد
    const total = Number(await scalar(`SELECT COUNT(*) FROM statement`));
    expect(await ensureTradeStatements(true)).toBe(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement`))).toBe(total);
  });

  it("قید بستانکار مشتری در حوالهٔ ارسالی گم‌شده بازسازی می‌شود", async () => {
    const h = await first<any>(
      `SELECT r.uid, r.to_account, r.recieved_currency, r.recieved_amount, s.id AS statement_id
       FROM sent_hawala r
       JOIN statement s ON s.module_uid=r.uid AND s.customer=r.to_account
       WHERE CAST(s.credit AS REAL)>0
       ORDER BY r.id LIMIT 1`
    );
    expect(h).toBeTruthy();
    const before = await visibleBalance(h.to_account, h.recieved_currency);
    await run(`DELETE FROM statement WHERE id=?`, [h.statement_id]);
    expect(await ensureTradeStatements(true)).toBeGreaterThanOrEqual(1);
    expect(await visibleBalance(h.to_account, h.recieved_currency)).toBe(before);
    const rows = await all<any>(
      `SELECT debit, credit, hide FROM statement WHERE module_uid=? AND customer=?`,
      [h.uid, h.to_account]
    );
    expect(rows.length).toBe(1);
    expect(Number(rows[0].credit)).toBe(Number(h.recieved_amount));
    expect(String(rows[0].hide)).toBe("no");
  });

  it("حوالهٔ ارسالی از حساب: هر دو طرف گم‌شده و کمیشن مشتری بازسازی می‌شوند", async () => {
    await createSentHawala([{
      date, hawalaType: "sent_hawala_account", hawalaIsRate: "simple",
      fromAccount: accounts[0].uid, toAccount: accounts[1].uid,
      hawalaNum: "990001", sender: "آزمون", receiver: "آزمون",
      sendCurrency: usd, sendAmount: 100,
      creditCommissionCurrency: afn, creditCommission: 20,
    }]);
    const h = await first<any>(`SELECT * FROM sent_hawala WHERE hawala_num='990001'`);
    await run(`DELETE FROM statement WHERE module_uid=?`, [h.uid]);
    expect(await ensureTradeStatements(true)).toBeGreaterThanOrEqual(2);
    const rows = await all<any>(`SELECT customer, debit, credit, currency FROM statement WHERE module_uid=?`, [h.uid]);
    expect(rows.some((r) => r.customer === accounts[0].uid && Number(r.debit) === 100)).toBe(true);
    expect(rows.some((r) => r.customer === accounts[1].uid && Number(r.credit) === 100)).toBe(true);
    // کمیشن طرف مشتری هم نباید گم شود و نباید با قید اصلی قاطی شود.
    // (این قید مثل ثبت عادی is_commission=no است تا عواید کمیشن دوگانه نشود.)
    const comRows = await all<any>(
      `SELECT debit, is_commission FROM statement
       WHERE module_uid=? AND customer=? AND cross_check_id LIKE 'sent_hawala_commission_%'`,
      [h.uid, accounts[0].uid]
    );
    expect(comRows.length).toBe(1);
    expect(Number(comRows[0].debit)).toBe(20);
    expect(String(comRows[0].is_commission)).toBe("no");
    expect(await ensureTradeStatements(true)).toBe(0);
  });

  it("حوالهٔ دریافتی تبادله‌ای، قید نمایندگی را در ارز دریافتی می‌سازد", async () => {
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaIsRate: "exchange",
      fromAccount: accounts[0].uid, toAccount: accounts[1].uid,
      hawalaNum: "990002", sender: "آزمون", receiver: "آزمون",
      sendCurrency: usd, sendAmount: 100,
      recCurrency: afn, recAmount: 7200, rate: 72, status: "pending",
    }]);
    const h = await first<any>(`SELECT * FROM recieved_hawala WHERE rec_hawala_num=990002`);
    const fromRows = await all<any>(
      `SELECT currency, debit FROM statement WHERE module_uid=? AND customer=? AND CAST(debit AS REAL)>0`,
      [h.uid, accounts[0].uid]
    );
    expect(fromRows.length).toBe(1);
    expect(fromRows[0].currency).toBe(afn);
    expect(Number(fromRows[0].debit)).toBe(7200);
    expect(fromRows.some((r) => r.currency === usd)).toBe(false);

    await run(`DELETE FROM statement WHERE module_uid=? AND customer=?`, [h.uid, accounts[0].uid]);
    await ensureTradeStatements(true);
    const restored = await first<any>(
      `SELECT currency, debit FROM statement WHERE module_uid=? AND customer=? AND CAST(debit AS REAL)>0`,
      [h.uid, accounts[0].uid]
    );
    expect(restored?.currency).toBe(afn);
    expect(Number(restored?.debit)).toBe(7200);
  });

  it("قید مشتریِ ژورنال روزنامچه هم اگر گم شود بازسازی می‌شود", async () => {
    const j = await first<any>(
      `SELECT j.uid, j.account, j.transaction_type, j.paid_currency, j.paid_amount,
              j.recieved_currency, j.recieved_amount, s.id AS statement_id
       FROM journal j
       JOIN statement s ON s.module_uid=j.uid AND s.customer=j.account
       WHERE j.journal_type='simple' AND j.account NOT IN (SELECT uid FROM customers WHERE built_in='yes')
       LIMIT 1`
    );
    expect(j).toBeTruthy();
    await run(`DELETE FROM statement WHERE id=?`, [j.statement_id]);
    expect(await ensureTradeStatements(true)).toBeGreaterThanOrEqual(1);
    const rows = await all<any>(
      `SELECT debit, credit, currency FROM statement WHERE module_uid=? AND customer=?`,
      [j.uid, j.account]
    );
    expect(rows.length).toBe(1);
    if (j.transaction_type === "debit") {
      expect(Number(rows[0].debit)).toBe(Number(j.paid_amount));
      expect(rows[0].currency).toBe(j.paid_currency);
    } else {
      expect(Number(rows[0].credit)).toBe(Number(j.recieved_amount));
      expect(rows[0].currency).toBe(j.recieved_currency);
    }
    expect(await ensureTradeStatements(true)).toBe(0);
  });

  it("اگر فقط یک طرف انتقال گم شود، طرف دیگر مانع بازسازی نمی‌شود", async () => {
    await createTransactions([{
      date, currency: afn, amount: 500,
      fromAccount: accounts[0].uid, toAccount: accounts[1].uid,
      fromCommission: 10, toCommission: 20,
      description: "آزمون یک‌طرف گم‌شده", status: "pending",
    }]);
    const tx = await first<any>(`SELECT * FROM transactions WHERE description='آزمون یک‌طرف گم‌شده'`);
    // طرف بستانکار (مقصد) را حذف می‌کنیم؛ طرف بدهکار (مبدأ) می‌ماند.
    await run(
      `DELETE FROM statement WHERE module_uid=? AND customer=? AND CAST(credit AS REAL)>0`,
      [tx.uid, accounts[1].uid]
    );
    expect(await scalar(
      `SELECT COUNT(*) FROM statement WHERE module_uid=? AND customer=? AND CAST(credit AS REAL)>0`,
      [tx.uid, accounts[1].uid]
    )).toBe(0);

    expect(await ensureTradeStatements(true)).toBeGreaterThanOrEqual(1);
    const toRow = await first<any>(
      `SELECT credit FROM statement WHERE module_uid=? AND customer=? AND CAST(credit AS REAL)>0`,
      [tx.uid, accounts[1].uid]
    );
    expect(Number(toRow?.credit)).toBe(520);
    // طرف بدهکار نباید تکراری شده باشد.
    expect(Number(await scalar(
      `SELECT COUNT(*) FROM statement WHERE module_uid=? AND customer=? AND CAST(debit AS REAL)>0`,
      [tx.uid, accounts[0].uid]
    ))).toBe(1);
    expect(await ensureTradeStatements(true)).toBe(0);
  });

  it("پس از ترمیم، جمع قید هر حواله با جمع ماژول در همان مشتری/ارز یکی است", async () => {
    await ensureTradeStatements(true);
    const company = await getCompany();
    // طرف مقصدِ حوالهٔ ارسالی: بستانکار در ارز دریافتی
    const sentTo = await all<any>(
      `SELECT * FROM (
         SELECT h.uid, h.to_account AS customer, h.recieved_currency AS currency,
                CAST(h.recieved_amount AS REAL) AS expected,
                COALESCE((SELECT SUM(CAST(s.credit AS REAL)) FROM statement s
                  WHERE s.module_uid=h.uid AND s.customer=h.to_account
                    AND s.currency=h.recieved_currency
                    AND COALESCE(s.is_commission,'no')<>'yes'),0) AS actual
         FROM sent_hawala h
         WHERE COALESCE(h.to_account,'')<>'' AND h.to_account<>?
           AND LOWER(COALESCE(h.status,'passed')) NOT IN ('cancelled','canceled','deleted')
       ) WHERE ABS(expected-actual)>0.01`,
      [company.uid]
    );
    expect(sentTo).toEqual([]);

    // طرف نمایندگیِ حوالهٔ دریافتی: بدهکار در ارز دریافتی
    const recFrom = await all<any>(
      `SELECT * FROM (
         SELECT h.uid, h.from_account AS customer, h.rec_currency AS currency,
                CAST(h.rec_amount AS REAL) AS expected,
                COALESCE((SELECT SUM(CAST(s.debit AS REAL)) FROM statement s
                  WHERE s.module_uid=h.uid AND s.customer=h.from_account
                    AND s.currency=h.rec_currency
                    AND COALESCE(s.is_commission,'no')<>'yes'),0) AS actual
         FROM recieved_hawala h
         WHERE COALESCE(h.from_account,'')<>'' AND h.from_account<>?
           AND COALESCE(h.cancelled,'no')<>'yes'
       ) WHERE ABS(expected-actual)>0.01`,
      [company.uid]
    );
    expect(recFrom).toEqual([]);

    // طرف مبدأ حوالهٔ ازحساب: بدهکار در ارز ارسالی (کمیشن جدا حساب می‌شود)
    const sentFrom = await all<any>(
      `SELECT * FROM (
         SELECT h.uid, h.from_account AS customer, h.send_currency AS currency,
                CAST(h.send_amount AS REAL) AS expected,
                COALESCE((SELECT SUM(CAST(s.debit AS REAL)) FROM statement s
                  WHERE s.module_uid=h.uid AND s.customer=h.from_account
                    AND s.currency=h.send_currency
                    AND COALESCE(s.is_commission,'no')<>'yes'
                    AND COALESCE(s.cross_check_id,'') NOT LIKE 'sent_hawala_commission_%'),0) AS actual
         FROM sent_hawala h
         WHERE h.hawala_type='sent_hawala_account'
           AND COALESCE(h.from_account,'')<>'' AND h.from_account<>?
           AND LOWER(COALESCE(h.status,'passed')) NOT IN ('cancelled','canceled','deleted')
       ) WHERE ABS(expected-actual)>0.01`,
      [company.uid]
    );
    expect(sentFrom).toEqual([]);
  });
});
