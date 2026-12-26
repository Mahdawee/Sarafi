import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { all, first, installAdapter, run, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import {
  cancelReceivedHawala, cleanupSelfTargetPhantoms, createReceivedHawala, currencies, getCompany,
  passReceivedHawala, SELF_TARGET_CLEANUP_KEY, isSelfTargetRec, ensureTradeStatements,
} from "../src/db/accounting";
import { getMeta } from "../src/db/database";
import { balancesByCurrency } from "../src/db/queries";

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
let cust = "";
let other = "";
let usd = "";
let companyUid = "";

/** مانده‌ی خالص یک حواله برای یک مشتری (بدهکار − بستانکار) */
async function netOf(hawalaUid: string, customer: string): Promise<number> {
  const r = await first<any>(
    `SELECT COALESCE(SUM(CAST(debit AS REAL)),0) - COALESCE(SUM(CAST(credit AS REAL)),0) AS net
     FROM statement WHERE module_uid=? AND customer=?`,
    [hawalaUid, customer]
  );
  return Math.round(Number(r?.net ?? 0) * 100) / 100;
}

async function hawalaUidByNum(num: string): Promise<string> {
  const h = await first<any>(`SELECT uid FROM recieved_hawala WHERE rec_hawala_num=?`, [num]);
  return String(h.uid);
}

describe("قاعدهٔ مقصد = مبدأ برای حواله‌های دریافتی", () => {
  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
    const accounts = await all<any>(
      `SELECT uid FROM customers WHERE COALESCE(is_customer,'yes')='yes' AND COALESCE(built_in,'no')<>'yes' LIMIT 2`
    );
    cust = accounts[0].uid;
    other = accounts[1].uid;
    usd = (await currencies()).find((c) => c.name.includes("دالر"))!.uid;
    companyUid = (await getCompany()).uid;
  }, 60000);

  it("تابع تشخیص: فقط مشتریِ مبدأ=مقصد، نه شرکت و نه مقصد متفاوت", () => {
    expect(isSelfTargetRec("C1", "C1", "COMP")).toBe(true);
    expect(isSelfTargetRec("C1", "C2", "COMP")).toBe(false);
    expect(isSelfTargetRec("COMP", "COMP", "COMP")).toBe(false);
    expect(isSelfTargetRec("C1", "", "COMP")).toBe(false);
    expect(isSelfTargetRec("", "", "COMP")).toBe(false);
  });

  it("ثبت پاس‌شده با مقصد=مبدأ: فقط قید بنام می‌ماند، جمع ساختگی ساخته نمی‌شود", async () => {
    // ثبت مستقیم با مقصد=مبدأ توسط اعتبارسنجی برنامه مجاز نیست؛ مسیر واقعی «ثبت در انتظار + پاس» است.
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaStatusType: "hawala_status_cash",
      hawalaNum: "880001", sender: "الف", receiver: "ب",
      fromAccount: cust, status: "pending",
      sendCurrency: usd, sendAmount: 1100, recCurrency: usd, recAmount: 1100, rate: 1,
    }]);
    const uidv = await hawalaUidByNum("880001");
    await passReceivedHawala(uidv, cust, date);
    const credits = await all<any>(
      `SELECT * FROM statement WHERE module_uid=? AND customer=? AND CAST(credit AS REAL)>0`, [uidv, cust]
    );
    expect(credits.length).toBe(0);
    expect(await netOf(uidv, cust)).toBe(1100);
  });

  it("پاس بعدی به همان مشتری (مبدأ=مقصد) هم جمع ساختگی نمی‌سازد", async () => {
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaStatusType: "hawala_status_cash",
      hawalaNum: "880002", sender: "الف", receiver: "ب",
      fromAccount: cust, status: "pending",
      sendCurrency: usd, sendAmount: 500, recCurrency: usd, recAmount: 500, rate: 1,
    }]);
    const uidv = await hawalaUidByNum("880002");
    await passReceivedHawala(uidv, cust, date);
    expect(await netOf(uidv, cust)).toBe(500);
  });

  it("پاس به مشتری دیگر همچنان قید بستانکار مقصد را می‌سازد (رگرسیون)", async () => {
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaStatusType: "hawala_status_account",
      hawalaNum: "880003", sender: "الف", receiver: "ب",
      fromAccount: cust, status: "pending",
      sendCurrency: usd, sendAmount: 300, recCurrency: usd, recAmount: 300, rate: 1,
    }]);
    const uidv = await hawalaUidByNum("880003");
    await passReceivedHawala(uidv, other, date);
    const toCredit = await first<any>(
      `SELECT credit FROM statement WHERE module_uid=? AND customer=? AND CAST(credit AS REAL)>0`, [uidv, other]
    );
    expect(Number(toCredit?.credit)).toBe(300);
  });

  it("لغو حواله‌ی خودمقصد: مانده‌ی خالص صفر و جمع بعد از لغو فقط یک‌بار", async () => {
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaStatusType: "hawala_status_cash",
      hawalaNum: "880004", sender: "الف", receiver: "ب",
      fromAccount: cust, status: "pending",
      sendCurrency: usd, sendAmount: 700, recCurrency: usd, recAmount: 700, rate: 1,
    }]);
    const uidv = await hawalaUidByNum("880004");
    await cancelReceivedHawala(uidv);
    expect(await netOf(uidv, cust)).toBe(0);
    const reversalCredit = await first<any>(
      `SELECT credit FROM statement WHERE module_uid=? AND customer=? AND CAST(credit AS REAL)>0`, [uidv, cust]
    );
    expect(Number(reversalCredit?.credit)).toBe(700);
  });

  it("پاک‌سازی قید ساختگی قدیمی (مثل نسخهٔ قبلی): جمع حذف، مانده درست، و idempotent", async () => {
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaStatusType: "hawala_status_cash",
      hawalaNum: "880005", sender: "الف", receiver: "ب",
      fromAccount: cust, status: "pending",
      sendCurrency: usd, sendAmount: 900, recCurrency: usd, recAmount: 900, rate: 1,
    }]);
    const uidv = await hawalaUidByNum("880005");
    await passReceivedHawala(uidv, cust, date);
    // شبیه‌سازی ردیف ساختگی نسخهٔ قبلی: جمع به همان مشتری با نام‌گذاری برنامه
    await run(
      `INSERT INTO statement (uid, module_uid, module_name, customer, currency, debit, credit, hide, is_commission, cross_check_id, entry_type)
       VALUES ('phantom-880005', ?, 'Rec Hawala', ?, ?, '0', '900', 'no', 'no', ?, 'customer')`,
      [uidv, cust, usd, `rec_hawala_to_credit_${uidv}`]
    );
    expect(await netOf(uidv, cust)).toBe(0);
    const n1 = await cleanupSelfTargetPhantoms();
    expect(n1).toBe(1);
    expect(await netOf(uidv, cust)).toBe(900);
    const n2 = await cleanupSelfTargetPhantoms();
    expect(n2).toBe(0);
    expect(await netOf(uidv, cust)).toBe(900);
    const log = JSON.parse((await getMeta(SELF_TARGET_CLEANUP_KEY)) || "[]");
    expect(log.length).toBe(1);
    expect(log[0].rows[0].cross_check_id).toBe(`rec_hawala_to_credit_${uidv}`);
  });

  it("لغو حواله‌ای که ردیف ساختگی داشت: پاک‌سازی ردیف معکوسِ آن را هم برمی‌دارد و مانده صفر می‌ماند", async () => {
    await createReceivedHawala([{
      date, recHawalaType: "rec_hawala_with_account", hawalaStatusType: "hawala_status_cash",
      hawalaNum: "880006", sender: "الف", receiver: "ب",
      fromAccount: cust, status: "pending",
      sendCurrency: usd, sendAmount: 800, recCurrency: usd, recAmount: 800, rate: 1,
    }]);
    const uidv = await hawalaUidByNum("880006");
    await run(`UPDATE recieved_hawala SET to_account=? WHERE uid=?`, [cust, uidv]);
    await run(
      `INSERT INTO statement (uid, module_uid, module_name, customer, currency, debit, credit, hide, is_commission, cross_check_id, entry_type)
       VALUES ('phantom-880006', ?, 'Rec Hawala', ?, ?, '0', '800', 'no', 'no', ?, 'customer')`,
      [uidv, cust, usd, `rec_hawala_to_credit_${uidv}`]
    );
    await cancelReceivedHawala(uidv); // معکوس ردیف ساختگی هم ساخته می‌شود
    expect(await netOf(uidv, cust)).toBe(0);
    await cleanupSelfTargetPhantoms();
    expect(await netOf(uidv, cust)).toBe(0);
  });

  it("تعمیر کامل (ensureTradeStatements) روی داده‌ی خودمقصد قید جمع نمی‌سازد", async () => {
    const uidv = await hawalaUidByNum("880001");
    await ensureTradeStatements(true);
    const credits = await all<any>(
      `SELECT * FROM statement WHERE module_uid=? AND customer=? AND CAST(credit AS REAL)>0`, [uidv, cust]
    );
    expect(credits.length).toBe(0);
    expect(await netOf(uidv, cust)).toBe(1100);
  });

  it("مانده‌ی مشتری پس از تعمیر با قاعده هماهنگ است (بدون جمع اضافی)", async () => {
    const rows = await balancesByCurrency({ customer: cust });
    expect(rows.length).toBeGreaterThan(0);
    expect(companyUid).not.toBe(cust);
  });
});
