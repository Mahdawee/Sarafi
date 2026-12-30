/**
 * موتور حسابداری صرافی سلطانی
 * ------------------------------------------------------------------
 * قاعدهٔ علامت‌ها (مطابق Mastersoft):
 *   debit  = برد / بنام  → حساب مشتری بدهکار می‌شود (از صرافی گرفت)
 *   credit = رسید / جمع  → حساب مشتری بستانکار می‌شود (به صرافی داد)
 * «net» در queries.ts = Σ debit − Σ credit  (مثبت = بنام / مشتری مقروض)؛
 * «مانده حساب» در استیتمنت مطابق Mastersoft = Σ credit − Σ debit است.
 * هر سند تجاری علاوه بر حساب مشتری، طرف حساب شرکت را هم (در صورت لزوم، مخفی)
 * ثبت می‌کند تا مجموع دفتر در هر ارز متوازن بماند.
 */
import { all, first, getMeta, run, scalar, setMeta, transaction, META_TABLE } from "./database";
import { getSession } from "../state/session";
import { sortCurrencies } from "../lib/prefs";
import {
  insertRow, isYes, logActivity, nowSql, toNum, todaySql, uid, updateRow,
} from "./util";

export interface Currency {
  uid: string;
  name: string;
  symbol: string;
  usd_rate: number;
  is_high: boolean;
  is_hide: boolean;
  is_afghani: boolean;
}

let currencyCache: Currency[] | null = null;

export function clearCurrencyCache() { currencyCache = null; }

export async function currencies(force = false): Promise<Currency[]> {
  if (currencyCache && !force) return currencyCache;
  const rows = await all<any>(`SELECT uid, name, symbol, usd_rate, is_high, is_hide, is_afghani, db_rate FROM currencies ORDER BY is_high DESC, id`);
  currencyCache = sortCurrencies(rows.map((r) => ({
    uid: String(r.uid ?? ""),
    name: String(r.name ?? ""),
    symbol: String(r.symbol ?? r.name ?? ""),
    usd_rate: toNum(r.usd_rate || r.db_rate) || 1,
    is_high: isYes(r.is_high),
    is_hide: isYes(r.is_hide),
    is_afghani: isYes(r.is_afghani),
    db_rate: toNum(r.db_rate),
  })) as Currency[]);
  return currencyCache!;
}

export async function currencyMap(): Promise<Map<string, Currency>> {
  const list = await currencies();
  const m = new Map<string, Currency>();
  for (const c of list) { m.set(c.uid, c); m.set(c.name, c); m.set(c.symbol, c); }
  return m;
}

export function toUsd(amount: number, c: Currency | undefined | null): number {
  if (!c) return 0;
  const rate = c.usd_rate || 1;
  return c.is_high ? amount * rate : amount / rate;
}

/**
 * گروه‌های روزانهٔ تبادله (تاریخ + ارز خرید + ارز فروش) را به معادل دالر جمع می‌کند.
 * هر مبلغ با ارز خودش تبدیل می‌شود؛ مفاد با ارز خرید (همان منطق «مفاد / نقص»).
 * خروجی بر اساس تاریخ نزولی است.
 */
export function dailyExchangeUsd(
  groups: { date: string; pc: string; sc: string; cnt: number; purchase: number; sale: number; profit: number }[],
  cmap: Map<string, Currency>
): { date: string; cnt: number; purchase: number; sale: number; profit: number }[] {
  const byDate = new Map<string, { date: string; cnt: number; purchase: number; sale: number; profit: number }>();
  for (const g of groups) {
    const d = byDate.get(g.date) || { date: g.date, cnt: 0, purchase: 0, sale: 0, profit: 0 };
    d.cnt += Number(g.cnt) || 0;
    d.purchase += toUsd(toNum(g.purchase), cmap.get(String(g.pc)));
    d.sale += toUsd(toNum(g.sale), cmap.get(String(g.sc)));
    d.profit += toUsd(toNum(g.profit), cmap.get(String(g.pc)));
    byDate.set(g.date, d);
  }
  return [...byDate.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

export function convert(amount: number, from: Currency | null | undefined, to: Currency | null | undefined): number {
  if (!from || !to) return 0;
  const usd = toUsd(amount, from);
  const rate = to.usd_rate || 1;
  return to.is_high ? usd / rate : usd * rate;
}

/* ------------------------------------------------------------------ */
/* شرکت / شعبه                                                         */
/* ------------------------------------------------------------------ */

let companyCache: { uid: string; name: string; branchId: string } | null = null;

export async function getCompany(): Promise<{ uid: string; name: string; branchId: string }> {
  if (companyCache) return companyCache;
  let branchId = String((await scalar<string>(`SELECT uid FROM branches WHERE central='yes' LIMIT 1`)) ?? "");
  if (!branchId) branchId = String((await scalar<string>(`SELECT uid FROM branches ORDER BY id LIMIT 1`)) ?? "");
  let uidv = "";
  if (branchId) uidv = String((await scalar<string>(`SELECT company_account FROM branches WHERE uid=? LIMIT 1`, [branchId])) ?? "");
  if (!uidv) {
    uidv = String((await scalar<string>(`SELECT uid FROM customers WHERE built_in='yes' AND COALESCE(is_safe_equalance,'no')<>'yes' ORDER BY id LIMIT 1`)) ?? "");
  }
  if (!uidv) {
    uidv = String((await scalar<string>(`SELECT uid FROM customers WHERE is_safe_equalance='yes' LIMIT 1`)) ?? "");
  }
  const name = String((await scalar<string>(`SELECT TRIM(COALESCE(firstname,'')||' '||COALESCE(lastname,'')) FROM customers WHERE uid=?`, [uidv])) ?? "حساب شرکت");
  companyCache = { uid: uidv, name: name || "حساب شرکت", branchId };
  return companyCache;
}

export function clearCompanyCache() { companyCache = null; }

export function currentBranch(): string {
  return getSession()?.branch_id || "";
}

/* ------------------------------------------------------------------ */
/* قید روزنامچه                                                       */
/* ------------------------------------------------------------------ */

export interface StatementInput {
  customer: string;
  customerName?: string;
  currency: string;
  debit?: number;
  credit?: number;
  date: string;
  description?: string;
  moduleUid: string;
  moduleName: string;
  link?: string;
  hide?: boolean;
  isCommission?: boolean;
  entryType?: "customer" | "company" | "other" | "ob";
  sender?: string | null;
  receiver?: string | null;
  hawala?: number | null;
  sendCurrency?: string | null;
  sendAmount?: number | null;
  recCurrency?: string | null;
  recAmount?: number | null;
  rate?: number | null;
  province?: string | null;
  moduleDetails?: string | null;
  remarks?: string | null;
  mashkok?: boolean;
  crossCheck?: string;
  branchId?: string;
}

let customerNameCache = new Map<string, string>();

export async function customerName(uidv: string): Promise<string> {
  if (!uidv) return "";
  if (customerNameCache.has(uidv)) return customerNameCache.get(uidv)!;
  const r = await first<any>(`SELECT TRIM(COALESCE(firstname,'')||' '||COALESCE(lastname,'')) AS n FROM customers WHERE uid=?`, [uidv]);
  const n = String(r?.n ?? uidv);
  customerNameCache.set(uidv, n);
  return n;
}

export function clearCustomerNameCache() { customerNameCache = new Map(); }

export async function postStatements(entries: StatementInput[]): Promise<void> {
  if (!entries.length) return;
  const sess = getSession();
  const cmap = await currencyMap();
  const company = await getCompany();
  for (const e of entries) {
    const cur = cmap.get(e.currency);
    const cust = e.customer || company.uid;
    const name = e.customerName || (cust === company.uid ? company.name : await customerName(cust));
    const debit = Number(e.debit || 0);
    const credit = Number(e.credit || 0);
    if (!cust || (!debit && !credit)) continue;
    const isCompany = cust === company.uid;
    await insertRow("statement", {
      uid: uid("STMT"),
      branch_id: e.branchId || sess?.branch_id || company.branchId || null,
      entry_type: e.entryType || (isCompany ? "company" : "customer"),
      statement_date: e.date,
      sorting_date_time: nowSql(),
      module_uid: e.moduleUid,
      module_name: e.moduleName,
      currency_name: cur?.name || e.currency,
      currency_symbol: cur?.symbol || cur?.name || e.currency,
      customer_name: name,
      description: e.description || "",
      currency: cur?.uid || e.currency,
      customer: cust,
      debit: String(round2(debit)),
      credit: String(round2(credit)),
      hide: e.hide ? "yes" : "no",
      cross_check_id: e.crossCheck || `${e.moduleName}_${e.moduleUid}`,
      is_commission: e.isCommission ? "yes" : "no",
      is_document: "no",
      link: e.link || null,
      user_id: sess?.uid || null,
      user_name: sess?.name || null,
      show_db: "no",
      sender: e.sender ?? null,
      receiver: e.receiver ?? null,
      hawala: e.hawala ?? null,
      send_currency: e.sendCurrency ?? null,
      send_currency_symbol: e.sendCurrency ? cmap.get(e.sendCurrency)?.symbol ?? null : null,
      send_amount: e.sendAmount != null ? String(e.sendAmount) : null,
      rate: e.rate != null ? String(e.rate) : null,
      rec_currency: e.recCurrency ?? null,
      rec_currency_symbol: e.recCurrency ? cmap.get(e.recCurrency)?.symbol ?? null : null,
      rec_amount: e.recAmount != null ? String(e.recAmount) : null,
      province: e.province ?? null,
      module_details: e.moduleDetails ?? null,
      remarks: e.remarks ?? null,
      check_status: "no",
      mashkok: e.mashkok ? "yes" : "no",
      color_code: "#ffffff",
      color_code_statement: "#ffffff",
      created_at: nowSql(),
      import_query: "no",
    });
  }
}

export function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/* ------------------------------------------------------------------ */
/* ژورنال (جمع / بنام)                                                */
/* ------------------------------------------------------------------ */

export interface JournalInput {
  date: string;
  transType: "debit" | "credit";
  account: string;
  journalType?: "simple" | "exchange";
  currency?: string;
  amount?: number;
  paidCurrency?: string;
  paidAmount?: number;
  recCurrency?: string;
  recAmount?: number;
  rate?: number;
  formula?: "multiply" | "divide";
  description?: string;
  mashkok?: boolean;
  comm?: boolean;
  voucherId?: string;
}

export async function createJournal(rows: JournalInput[]): Promise<number> {
  const sess = getSession();
  const company = await getCompany();
  if (!rows.length) return 0;
  let count = 0;
  await transaction(async () => {
    for (const r of rows) {
      if (!r.account || !r.date) continue;
      const journalUid = uid("JRL");
      const voucher = r.voucherId || uid("JRLVCH");
      const isExchange = r.journalType === "exchange";
      let cur = r.currency || "";
      let amount = toNum(r.amount);
      let paidCur = r.paidCurrency || "";
      let paidAmt = toNum(r.paidAmount);
      let recCur = r.recCurrency || "";
      let recAmt = toNum(r.recAmount);
      const rate = toNum(r.rate);
      const formula = r.formula === "divide" ? "divide" : "multiply";
      if (!isExchange) {
        if (!cur || amount <= 0) continue;
        if (r.transType === "credit") { recCur = cur; recAmt = amount; paidCur = ""; paidAmt = 0; }
        else { paidCur = cur; paidAmt = amount; recCur = ""; recAmt = 0; }
      } else {
        if (!paidCur || !recCur || paidAmt <= 0 || recAmt <= 0) continue;
        if (paidCur === recCur) throw new Error("در تبادله، ارز برد و ارز رسید نباید یکی باشد");
        if (r.transType === "credit") { cur = recCur; amount = recAmt; }
        else { cur = paidCur; amount = paidAmt; }
      }
      await insertRow("journal", {
        uid: journalUid,
        voucher_id: voucher,
        branch_id: sess?.branch_id || company.branchId || null,
        journal_type: isExchange ? "exchange" : "simple",
        journal_date: r.date,
        sorting_date_time: nowSql(),
        transaction_type: r.transType,
        account: r.account,
        account_name: await customerName(r.account),
        calculation_type: isExchange ? formula : null,
        rate: isExchange ? String(rate) : null,
        paid_currency: paidCur || null,
        paid_currency_symbol: paidCur ? (await currencyMap()).get(paidCur)?.symbol ?? null : null,
        paid_currency_name: paidCur ? (await currencyMap()).get(paidCur)?.name ?? null : null,
        paid_amount: paidAmt ? String(paidAmt) : null,
        recieved_currency: recCur || null,
        recieved_currency_symbol: recCur ? (await currencyMap()).get(recCur)?.symbol ?? null : null,
        recieved_currency_name: recCur ? (await currencyMap()).get(recCur)?.name ?? null : null,
        recieved_amount: recAmt ? String(recAmt) : null,
        description: r.description || "",
        user_id: sess?.uid || null,
        user_name: sess?.name || null,
        mashkok: r.mashkok ? "yes" : "no",
        comm: r.comm ? "yes" : "no",
        created_at: nowSql(),
        import_query: "no",
      });

      const entries: StatementInput[] = [];
      const base = {
        date: r.date, moduleUid: journalUid, moduleName: "Journal",
        link: `journal/edit/${journalUid}`, description: r.description || "",
        mashkok: !!r.mashkok,
      };
      if (!isExchange) {
        entries.push({
          ...base, customer: r.account, currency: cur,
          debit: r.transType === "debit" ? amount : 0,
          credit: r.transType === "credit" ? amount : 0,
          isCommission: !!r.comm,
          crossCheck: `journal_account_${r.transType}_simple_type_${r.transType}${journalUid}`,
        });
        if (r.account !== company.uid) {
          entries.push({
            ...base, customer: company.uid, hide: true, currency: cur,
            debit: r.transType === "credit" ? amount : 0,
            credit: r.transType === "debit" ? amount : 0,
            crossCheck: `journal_company_${r.transType}${journalUid}`,
          });
        }
      } else {
        const isCash = r.account === company.uid;
        if (isCash) {
          entries.push({
            ...base, customer: company.uid, currency: recCur, credit: recAmt,
            crossCheck: `journal_account_credit_exchange${journalUid}`,
          });
          entries.push({
            ...base, customer: company.uid, currency: paidCur, debit: paidAmt,
            crossCheck: `journal_account_debit_exchange${journalUid}`,
          });
        } else {
          entries.push({
            ...base, customer: r.account, currency: recCur, credit: recAmt,
            crossCheck: `journal_account_credit_exchange${journalUid}`,
          });
          entries.push({
            ...base, customer: r.account, currency: paidCur, debit: paidAmt,
            crossCheck: `journal_account_debit_exchange${journalUid}`,
          });
          entries.push({
            ...base, customer: company.uid, hide: true, currency: recCur, debit: recAmt,
            crossCheck: `journal_company_debit_exchange${journalUid}`,
          });
          entries.push({
            ...base, customer: company.uid, hide: true, currency: paidCur, credit: paidAmt,
            crossCheck: `journal_company_credit_exchange${journalUid}`,
          });
        }
      }
      await postStatements(entries);
      count++;
    }
  });
  await logActivity("Journal", "New", "", `${count} سند ژورنال ثبت شد`, sess || {});
  return count;
}

/* ------------------------------------------------------------------ */
/* حواله ارسالی                                                       */
/* ------------------------------------------------------------------ */

export interface SentHawalaInput {
  date: string;
  hawalaType: "sent_hawala_cash" | "sent_hawala_account";
  hawalaIsRate?: "simple" | "exchange";
  fromAccount?: string;
  toAccount?: string;
  hawalaNum: string;
  sender: string;
  receiver: string;
  sendCurrency: string;
  sendAmount: number;
  recCurrency?: string;
  recAmount?: number;
  rate?: number;
  formula?: "multiply" | "divide";
  creditCommissionCurrency?: string;
  creditCommission?: number;
  debitCommissionCurrency?: string;
  debitCommission?: number;
  description?: string;
  province?: string;
  status?: string;
  nic?: string;
  senderInfo?: { name?: string; fatherName?: string; mobile?: string; address?: string; tazkira?: string };
  recieverInfo?: { name?: string; fatherName?: string; mobile?: string; address?: string; tazkira?: string };
}

export async function createSentHawala(rows: SentHawalaInput[]): Promise<number> {
  const sess = getSession();
  const company = await getCompany();
  const cmap = await currencyMap();
  let count = 0;
  await transaction(async () => {
    for (const r of rows) {
      if (!r.hawalaNum || !r.sendCurrency || r.sendAmount <= 0) continue;
      if (!r.sender || !r.receiver) throw new Error("نام فرستنده و گیرنده ضروری است");
      if (!/^\d+$/.test(String(r.hawalaNum).trim())) throw new Error("نمبر حواله باید عدد باشد");
      const from = r.hawalaType === "sent_hawala_cash" ? company.uid : (r.fromAccount || "");
      const to = r.toAccount || "";
      if (!from) throw new Error("برای حواله ازحساب، حساب مبدأ را انتخاب کنید");
      if (from && to && from === to) throw new Error("حساب مبدأ و مقصد نباید یکی باشد");
      const recCur = r.recCurrency || r.sendCurrency;
      const rate = toNum(r.rate);
      const formula = r.formula === "divide" ? "divide" : "multiply";
      let recAmt = toNum(r.recAmount);
      if (!recAmt && rate > 0) {
        recAmt = round2(formula === "divide" ? toNum(r.sendAmount) / rate : toNum(r.sendAmount) * rate);
      }
      if (!recAmt) recAmt = toNum(r.sendAmount);
      if (r.hawalaIsRate === "exchange" && recCur === r.sendCurrency) throw new Error("در حوالهٔ تبادله‌ای، ارز ارسال و دریافت نباید یکی باشد");
      const hUid = uid("SHWL");
      const sc = cmap.get(r.sendCurrency);
      const rc = cmap.get(recCur);
      await insertRow("sent_hawala", {
        uid: hUid,
        branch_id: sess?.branch_id || company.branchId || null,
        hawala_type: r.hawalaType,
        hawala_is_rate: r.hawalaIsRate || "simple",
        hawala_date: r.date,
        sorting_date_time: nowSql(),
        from_account: from,
        from_account_name: await customerName(from),
        to_account: to,
        to_account_name: to ? await customerName(to) : null,
        hawala_num: String(r.hawalaNum).trim(),
        sender_name: r.sender,
        reciever_name: r.receiver,
        send_currency: r.sendCurrency,
        send_currency_symbol: sc?.symbol,
        send_currency_name: sc?.name,
        recieved_currency: recCur,
        recieved_currency_symbol: rc?.symbol,
        recieved_currency_name: rc?.name,
        send_amount: String(r.sendAmount),
        recieved_amount: String(recAmt),
        commission: r.creditCommission ? String(r.creditCommission) : null,
        description: r.description || "",
        hawala_doc: "",
        sent_hawala_calculation_type: formula,
        rate: String(toNum(r.rate) || 1),
        credit_commission_currency: r.creditCommissionCurrency || null,
        credit_commission: r.creditCommission ? String(r.creditCommission) : null,
        debit_commission_currency: r.debitCommissionCurrency || null,
        debit_commission: r.debitCommission ? String(r.debitCommission) : null,
        com_account: company.uid,
        is_channel: "no",
        province: r.province || null,
        nic: r.nic || null,
        sender_info_name: r.senderInfo?.name || null,
        sender_info_father_name: r.senderInfo?.fatherName || null,
        sender_info_mobile: r.senderInfo?.mobile || null,
        sender_info_address: r.senderInfo?.address || null,
        sender_info_tazkira: r.senderInfo?.tazkira || null,
        reciever_info_name: r.recieverInfo?.name || null,
        reciever_info_father_name: r.recieverInfo?.fatherName || null,
        reciever_info_mobile: r.recieverInfo?.mobile || null,
        reciever_info_address: r.recieverInfo?.address || null,
        reciever_info_tazkira: r.recieverInfo?.tazkira || null,
        user_id: sess?.uid || null,
        user_name: sess?.name || null,
        status: r.status || "passed",
        created_at: nowSql(),
        import_query: "no",
      });

      const entries: StatementInput[] = [];
      const base = {
        date: r.date, moduleUid: hUid, moduleName: "Sent Hawala",
        link: `sent_hawala/edit/${hUid}`, description: r.description || "",
        sender: r.sender, receiver: r.receiver, hawala: toNum(r.hawalaNum),
        sendCurrency: r.sendCurrency, sendAmount: r.sendAmount,
        recCurrency: recCur, recAmount: recAmt, rate: toNum(r.rate) || 1,
        province: r.province,
      };
      if (from) {
        entries.push({
          ...base, customer: from, currency: r.sendCurrency, debit: r.sendAmount,
          crossCheck: `sent_hawala_from_debit_${hUid}`,
        });
      }
      if (to) {
        entries.push({
          ...base, customer: to, currency: recCur, credit: recAmt,
          crossCheck: `sent_hawala_to_credit_${hUid}`,
        });
      }
      // کمیشن رسید و کمیشن برد ممکن است در دو ارز مختلف باشند؛ هر کدام باید
      // با ارز خودش قید شود، نه با جمع مبالغ و یک ارز.
      const commissionParts = [
        { key: "credit", amount: toNum(r.creditCommission), currency: r.creditCommissionCurrency || r.sendCurrency },
        { key: "debit", amount: toNum(r.debitCommission), currency: r.debitCommissionCurrency || r.sendCurrency },
      ];
      for (const com of commissionParts) {
        if (!(com.amount > 0) || !com.currency) continue;
        if (from && from !== company.uid) {
          // فقط طرف شرکت «عواید کمیشن» است؛ اگر طرف مشتری هم is_commission
          // شود، در گزارش کمیشن با طرف شرکت خنثی می‌شود و عواید صفر می‌ماند.
          entries.push({
            ...base, customer: from, currency: com.currency, debit: com.amount,
            crossCheck: `sent_hawala_commission_${com.key}_from_${hUid}`,
          });
        }
        entries.push({
          ...base, customer: company.uid, currency: com.currency, credit: com.amount, isCommission: true,
          hide: true, crossCheck: `sent_hawala_commission_${com.key}_company_${hUid}`,
        });
      }
      await postStatements(entries);
      count++;
    }
  });
  await logActivity("Sent Hawala", "New", "", `${count} حوالهٔ ارسالی ثبت شد`, sess || {});
  return count;
}

/* ------------------------------------------------------------------ */
/* حواله دریافتی                                                      */
/* ------------------------------------------------------------------ */

export interface ReceivedHawalaInput {
  date: string;
  recHawalaType: "rec_hawala_with_account" | "rec_hawala_without_account";
  /** نوعیتِ ثبت/اجرا؛ در Mastersoft همان hawala_status_type است. */
  hawalaStatusType?: "hawala_status_cash" | "hawala_status_account";
  hawalaIsRate?: "simple" | "exchange";
  fromAccount: string;
  toAccount?: string;
  hawalaNum: string;
  sender: string;
  receiver: string;
  sendCurrency: string;
  sendAmount: number;
  recCurrency?: string;
  recAmount?: number;
  rate?: number;
  formula?: "multiply" | "divide";
  commissionCurrency?: string;
  commission?: number;
  debitCommissionCurrency?: string;
  debitCommission?: number;
  description?: string;
  province?: string;
  status?: "pending" | "passed" | "done";
  /** کمیشن پاس برای حواله‌ای که مستقیم «پاس‌شده» ثبت/ویرایش می‌شود. */
  passCommission?: number;
  passCommissionCurrency?: string;
  statusDate?: string;
  nic?: string;
  nicCopy?: string;
  senderInfo?: { name?: string; fatherName?: string; mobile?: string; address?: string; tazkira?: string };
  recieverInfo?: { name?: string; fatherName?: string; mobile?: string; address?: string; tazkira?: string };
}

/**
 * قاعدهٔ «مقصد = مبدأ»: حواله‌ای که مقصدش همان مشتری مبدأ است (نه حساب شرکت)
 * قید اعتباری جمع برای همان مشتری نمی‌سازد؛ فقط قید بدهکار (بنام) می‌ماند،
 * مطابق Mastersoft. مقصد شرکت از این قاعده مستثناست.
 */
export function isSelfTargetRec(from: unknown, to: unknown, companyUid: string): boolean {
  const f = String(from ?? "").trim();
  const t = String(to ?? "").trim();
  return f !== "" && f === t && t !== String(companyUid);
}

export async function createReceivedHawala(rows: ReceivedHawalaInput[]): Promise<number> {
  const sess = getSession();
  const company = await getCompany();
  const cmap = await currencyMap();
  let count = 0;
  await transaction(async () => {
    for (const r of rows) {
      if (!r.hawalaNum || !r.sendCurrency || r.sendAmount <= 0) continue;
      if (!r.sender || !r.receiver) throw new Error("نام فرستنده و گیرنده ضروری است");
      if (!/^\d+$/.test(String(r.hawalaNum).trim())) throw new Error("نمبر حواله باید عدد باشد");
      if (!r.fromAccount) throw new Error("از نمایندگی را انتخاب کنید");
      if (r.toAccount && r.toAccount === r.fromAccount) throw new Error("از و به حساب نباید یکی باشد");
      const recCur = r.recCurrency || r.sendCurrency;
      const rate = toNum(r.rate);
      const formula = r.formula === "divide" ? "divide" : "multiply";
      let recAmt = toNum(r.recAmount);
      if (!recAmt && rate > 0) {
        recAmt = round2(formula === "divide" ? toNum(r.sendAmount) / rate : toNum(r.sendAmount) * rate);
      }
      if (!recAmt) recAmt = toNum(r.sendAmount);
      if (r.hawalaIsRate === "exchange" && recCur === r.sendCurrency) throw new Error("در حوالهٔ تبادله‌ای، ارز ارسال و دریافت نباید یکی باشد");
      const hUid = uid("RHWL");
      const sc = cmap.get(r.sendCurrency);
      const rc = cmap.get(recCur);
      const status = r.status || "pending";
      await insertRow("recieved_hawala", {
        uid: hUid,
        branch_id: sess?.branch_id || company.branchId || null,
        channel_type: "branch",
        rec_hawala_type: r.recHawalaType,
        // ستون از قبل در اسکیمای Mastersoft وجود دارد؛ فقط مقدار معتبر می‌نویسیم
        // تا ستون‌ها جابه‌جا نشوند و بکاپ ویندوز سازگار بماند.
        hawala_status_type: r.hawalaStatusType
          || (r.recHawalaType === "rec_hawala_with_account" ? "hawala_status_account" : "hawala_status_cash"),
        rec_hawala_is_rate: r.hawalaIsRate || "simple",
        rec_hawala_date: r.date,
        sorting_date_time: nowSql(),
        from_account: r.fromAccount,
        from_account_name: await customerName(r.fromAccount),
        rec_hawala_num: toNum(r.hawalaNum),
        to_account: r.toAccount || null,
        to_account_name: r.toAccount ? await customerName(r.toAccount) : null,
        sender_name: r.sender,
        reciever_name: r.receiver,
        rec_currency: recCur,
        rec_currency_symbol: rc?.symbol,
        rec_currency_name: rc?.name,
        rec_amount: String(recAmt),
        send_currency: r.sendCurrency,
        send_currency_symbol: sc?.symbol,
        send_currency_name: sc?.name,
        send_amount: String(r.sendAmount),
        description: r.description || "",
        hawala_doc: "",
        status,
        status_date: r.statusDate || null,
        pass_commission: r.passCommission != null ? String(r.passCommission) : null,
        pass_commission_currency: r.passCommissionCurrency || null,
        is_checked: "yes",
        rec_hawala_calculation_type: formula === "multiply" ? "multiply" : "divide",
        rate: String(toNum(r.rate) || 1),
        com_currency: r.commissionCurrency || null,
        com: r.commission ? String(r.commission) : null,
        credit_commission_currency: r.commissionCurrency || null,
        credit_commission: r.commission ? String(r.commission) : null,
        debit_commission_currency: r.debitCommissionCurrency || null,
        debit_commission: r.debitCommission ? String(r.debitCommission) : null,
        province: r.province || null,
        nic: r.nic || null,
        nic_copy: r.nicCopy || null,
        sender_info_name: r.senderInfo?.name || null,
        sender_info_father_name: r.senderInfo?.fatherName || null,
        sender_info_mobile: r.senderInfo?.mobile || null,
        sender_info_address: r.senderInfo?.address || null,
        sender_info_tazkira: r.senderInfo?.tazkira || null,
        reciever_info_name: r.recieverInfo?.name || null,
        reciever_info_father_name: r.recieverInfo?.fatherName || null,
        reciever_info_mobile: r.recieverInfo?.mobile || null,
        reciever_info_address: r.recieverInfo?.address || null,
        reciever_info_tazkira: r.recieverInfo?.tazkira || null,
        is_channel: "no",
        cancelled: "no",
        user_id: sess?.uid || null,
        user_name: sess?.name || null,
        created_at: nowSql(),
        import_query: "no",
      });

      const base = {
        date: r.date, moduleUid: hUid, moduleName: "Rec Hawala",
        link: `recieved_hawala/edit/${hUid}`, description: r.description || "",
        sender: r.sender, receiver: r.receiver, hawala: toNum(r.hawalaNum),
        sendCurrency: r.sendCurrency, sendAmount: r.sendAmount,
        recCurrency: recCur, recAmount: recAmt, rate: toNum(r.rate) || 1,
        province: r.province,
      };
      const entries: StatementInput[] = [];
      // نمایندگی (از حساب) همیشه بنام/بدهکار است؛ مطابق Mastersoft این
      // قید در ارز/مبلغ «دریافتی» ثبت می‌شود، نه ارز/مبلغ «ارسالی».
      // در حواله‌های تبادله‌ای این دو ارز یکی نیستند و اشتباه قبلی باعث
      // می‌شد ماندهٔ نمایندگی در ارز مقصد با بکاپ Mastersoft نخواند.
      entries.push({
        ...base, customer: r.fromAccount, currency: recCur, debit: recAmt,
        crossCheck: `rec_hawala_from_debit_${hUid}`,
      });
      // طرف مقصد فقط وقتی پاس/اجرا شده، جمع می‌شود
      if (r.toAccount && (status === "done" || status === "passed") && !isSelfTargetRec(r.fromAccount, r.toAccount, company.uid)) {
        entries.push({
          ...base, customer: r.toAccount, currency: recCur, credit: recAmt, hide: r.toAccount === company.uid,
          crossCheck: `rec_hawala_to_credit_${hUid}`,
        });
      }
      // کمیشن رسید و کمیشن برد جداگانه و هر یک در ارز خودش؛ قبلاً کمیشن برد
      // کاملاً نادیده گرفته می‌شد و ارز کمیشن هم با ارز حواله اشتباه می‌شد.
      const creditCom = toNum(r.commission);
      const creditComCur = r.commissionCurrency || r.sendCurrency;
      if (creditCom > 0 && creditComCur) {
        entries.push({
          ...base, customer: company.uid, currency: creditComCur,
          credit: creditCom, isCommission: true, hide: true,
          crossCheck: `rec_hawala_commission_credit_company_${hUid}`,
        });
      }
      const debitCom = toNum(r.debitCommission);
      const debitComCur = r.debitCommissionCurrency || r.sendCurrency;
      if (debitCom > 0 && debitComCur) {
        entries.push({
          ...base, customer: company.uid, currency: debitComCur,
          debit: debitCom, isCommission: true, hide: true,
          crossCheck: `rec_hawala_commission_debit_company_${hUid}`,
        });
      }
      const passCom = toNum(r.passCommission);
      if ((status === "passed" || status === "done") && passCom > 0 && r.passCommissionCurrency) {
        entries.push({
          ...base, customer: company.uid, currency: r.passCommissionCurrency,
          credit: passCom, isCommission: true, hide: true,
          crossCheck: `rec_hawala_pass_commission_${hUid}`,
        });
      }
      await postStatements(entries);
      count++;
    }
  });
  await logActivity("Rec Hawala", "New", "", `${count} حوالهٔ دریافتی ثبت شد`, sess || {});
  return count;
}

export interface PassHawalaExtra {
  nic?: string; mobile?: string; description?: string; province?: string;
  /** نوعیت انتخاب‌شده در زمان اجرا؛ بر نوعیت ثبت اولیه مقدم است. */
  hawalaStatusType?: "hawala_status_cash" | "hawala_status_account";
  rate?: number; recAmount?: number; recCurrency?: string;
  passCommission?: number; passCommissionCurrency?: string; nicCopy?: string;
  sender?: string; receiver?: string;
}

/** عکس وضعیت پیش از اجرای حواله برای «برگرداندن به انتظار». */
const PASS_SNAPSHOT_PREFIX = "rec_hawala_pass_snapshot_v1:";
const passSnapshotKey = (uid: string) => `${PASS_SNAPSHOT_PREFIX}${uid}`;

function passSnapshot(row: any) {
  return {
    status_date: row.status_date ?? null,
    to_account: row.to_account ?? null,
    to_account_name: row.to_account_name ?? null,
    hawala_status_type: row.hawala_status_type ?? null,
    rate: row.rate ?? null,
    rec_amount: row.rec_amount ?? null,
    rec_currency: row.rec_currency ?? null,
    rec_currency_symbol: row.rec_currency_symbol ?? null,
    rec_currency_name: row.rec_currency_name ?? null,
    pass_commission: row.pass_commission ?? null,
    pass_commission_currency: row.pass_commission_currency ?? null,
    nic: row.nic ?? null,
    nic_copy: row.nic_copy ?? null,
    mobile: row.mobile ?? null,
    description: row.description ?? null,
    province: row.province ?? null,
    sender_name: row.sender_name ?? null,
    reciever_name: row.reciever_name ?? null,
  };
}

/** هستهٔ پاس یک حواله؛ داخل تراکنشِ باز اجرا می‌شود و خودش تراکنش نمی‌سازد. */
async function passReceivedHawalaCore(
  row: any, toAccount: string, date: string | undefined, extra: PassHawalaExtra,
  cmap: Map<string, Currency>, company: any,
): Promise<void> {
  const recCur = extra.recCurrency || row.rec_currency || row.send_currency;
  const recAmt = extra.recAmount != null ? extra.recAmount : (toNum(row.rec_amount) || toNum(row.send_amount));
  const passCommission = extra.passCommission != null ? toNum(extra.passCommission) : toNum(row.pass_commission);
  const passCommissionCur = extra.passCommissionCurrency || row.pass_commission_currency || recCur;
  const hawalaUid = String(row.uid);
  // پیش از نخستین اجرا، وضعیت ثبت اولیه را نگه می‌داریم تا «برگرداندن به
  // انتظار» بتواند مبلغ/ارز/حساب مقصد و اطلاعات اجرا را دقیق بازگرداند.
  const snapshotKey = passSnapshotKey(hawalaUid);
  if (!(await getMeta(snapshotKey))) {
    await setMeta(snapshotKey, JSON.stringify({ ...passSnapshot(row), status: "pending", status_date: null }));
  }
  await run(`DELETE FROM statement WHERE module_uid=? AND (cross_check_id LIKE 'rec_hawala_to_%' OR cross_check_id LIKE 'rec_hawala_pass_%')`, [hawalaUid]);
  await updateRow("recieved_hawala", row.id, {
    to_account: toAccount,
    to_account_name: await customerName(toAccount),
    hawala_status_type: extra.hawalaStatusType || row.hawala_status_type,
    status: "passed",
    status_date: date || todaySql(),
    nic: extra.nic ?? row.nic,
    mobile: extra.mobile ?? row.mobile,
    description: extra.description ?? row.description,
    province: extra.province ?? row.province,
    rate: extra.rate != null ? String(extra.rate) : row.rate,
    rec_amount: extra.recAmount != null ? String(extra.recAmount) : row.rec_amount,
    rec_currency: extra.recCurrency ?? row.rec_currency,
    rec_currency_symbol: cmap.get(recCur)?.symbol ?? row.rec_currency_symbol,
    rec_currency_name: cmap.get(recCur)?.name ?? row.rec_currency_name,
    pass_commission: extra.passCommission != null ? String(extra.passCommission) : row.pass_commission,
    pass_commission_currency: extra.passCommissionCurrency ?? row.pass_commission_currency,
    nic_copy: extra.nicCopy ?? row.nic_copy,
    sender_name: extra.sender ?? row.sender_name,
    reciever_name: extra.receiver ?? row.reciever_name,
  });
  // اگر مبلغ/ارز دریافتی هنگام پاس عوض شود، قید بدهکارِ نمایندگی مبدأ هم
  // باید همان ارز/مبلغ را نشان دهد؛ وگرنه استیتمنت نمایندگی با ماندهٔ
  // Mastersoft اختلاف پیدا می‌کند.
  await run(
    `UPDATE statement SET currency=?, currency_name=?, currency_symbol=?, debit=?,
            rec_currency=?, rec_currency_symbol=?, rec_amount=?, rate=?
     WHERE module_uid=? AND cross_check_id=?`,
    [recCur, cmap.get(recCur)?.name || recCur, cmap.get(recCur)?.symbol || recCur,
      String(round2(recAmt)), recCur, cmap.get(recCur)?.symbol || recCur,
      String(round2(recAmt)), String(toNum(extra.rate) || toNum(row.rate) || 1),
      hawalaUid, `rec_hawala_from_debit_${hawalaUid}`]
  );
  const selfTarget = isSelfTargetRec(row.from_account, toAccount, company.uid);
  const entries: StatementInput[] = selfTarget ? [] : [{
    date: date || row.rec_hawala_date || todaySql(),
    customer: toAccount || company.uid,
    currency: recCur,
    credit: recAmt,
    hide: (toAccount || company.uid) === company.uid,
    moduleUid: hawalaUid,
    moduleName: "Rec Hawala",
    link: `recieved_hawala/edit/${hawalaUid}`,
    description: row.description || "",
    sender: row.sender_name, receiver: row.reciever_name, hawala: Number(row.rec_hawala_num),
    sendCurrency: row.send_currency, sendAmount: toNum(row.send_amount),
    recCurrency: recCur, recAmount: recAmt, rate: toNum(row.rate),
    province: row.province,
    crossCheck: `rec_hawala_pass_to_${hawalaUid}`,
  }];
  if (passCommission > 0 && passCommissionCur) {
    entries.push({
      date: date || row.rec_hawala_date || todaySql(),
      customer: company.uid, currency: passCommissionCur,
      credit: passCommission, hide: true, isCommission: true,
      moduleUid: hawalaUid, moduleName: "Rec Hawala",
      link: `recieved_hawala/edit/${hawalaUid}`,
      description: row.description || "",
      crossCheck: `rec_hawala_pass_commission_${hawalaUid}`,
    });
  }
  await postStatements(entries);
}

export async function passReceivedHawala(hawalaUid: string, toAccount: string, date?: string, extra: PassHawalaExtra = {}): Promise<void> {
  const sess = getSession();
  const company = await getCompany();
  const row = await first<any>(`SELECT * FROM recieved_hawala WHERE uid=?`, [hawalaUid]);
  if (!row) throw new Error("حواله پیدا نشد");
  if (row.cancelled === "yes") throw new Error("حواله لغو شده است");
  const cmap = await currencyMap();
  await transaction(async () => {
    await passReceivedHawalaCore(row, toAccount, date, extra, cmap, company);
  });
  await logActivity("Rec Hawala", "Pass", hawalaUid, `پاس به ${toAccount}`, sess || {});
}

/**
 * اجرای گروهی چند حواله در یک تراکنش. همهٔ ردیف‌ها قبل از تغییر اعتبارسنجی
 * می‌شوند؛ اگر یکی نامعتبر باشد هیچ حواله‌ای پاس نمی‌شود و نتیجه نیمه‌کاره
 * نمی‌ماند. مبلغ/ارز/کمیشن هر ردیف از همان مشخصات ثبت‌شدهٔ خودش می‌آید.
 */
export async function passReceivedHawalaBatch(
  hawalaUids: string[], toAccount: string, date?: string, extra: PassHawalaExtra = {},
): Promise<number> {
  if (!hawalaUids.length) return 0;
  const sess = getSession();
  const company = await getCompany();
  const rows: any[] = [];
  for (const uid of hawalaUids) {
    const row = await first<any>(`SELECT * FROM recieved_hawala WHERE uid=?`, [uid]);
    if (!row) throw new Error(`حواله پیدا نشد: ${uid}`);
    if (row.cancelled === "yes") throw new Error(`حوالهٔ ${row.rec_hawala_num ?? uid} لغو شده است`);
    rows.push(row);
  }
  const cmap = await currencyMap();
  await transaction(async () => {
    for (const row of rows) {
      await passReceivedHawalaCore(row, toAccount, date, extra, cmap, company);
    }
  });
  for (const row of rows) {
    try { await logActivity("Rec Hawala", "Pass", String(row.uid), `پاس گروهی به ${toAccount}`, sess || {}); }
    catch { /* ثبت لاگ نباید موفقیت تراکنش را زیر سؤال ببرد */ }
  }
  return rows.length;
}

/* ------------------------------------------------------------------ */
/* تبادله                                                             */
/* ------------------------------------------------------------------ */

export interface ExchangeInput {
  date: string;
  exchangeType: "cash_exchange" | "account_exchange" | "client_to_client";
  salePurchase?: "purchase" | "sale";
  purchaseCurrency: string;
  saleCurrency: string;
  rate: number;
  purchaseAmount: number;
  saleAmount: number;
  /** فارمول محاسبهٔ طرف دوم؛ پیش‌تر همیشه multiply ذخیره می‌شد. */
  formula?: "multiply" | "divide";
  /** مبنای محاسبه (کدام مبلغ وارد شده است). */
  calculationInput?: "purchase_amount" | "sale_amount";
  purchaseAccount?: string;
  saleAccount?: string;
  description?: string;
  profitLoss?: number;
  profitStatus?: "profit" | "loss" | "neutral";
  customerInfo?: Record<string, string>;
  sourceOfIncome?: string;
  goalOfExchange?: string;
  doc?: string;
}

/** نرمال‌سازی حساب‌های تبادله مطابق Mastersoft؛ برای بازسازی قیدهای قدیمی هم استفاده می‌شود. */
function normalizeExchangeAccounts(
  input: { exchangeType: string; salePurchase?: string | null; purchaseAccount?: string | null; saleAccount?: string | null },
  companyUid: string
): { pacc: string; sacc: string } {
  let pacc = input.exchangeType === "cash_exchange" ? companyUid : String(input.purchaseAccount || "");
  let sacc = input.exchangeType === "cash_exchange" ? companyUid : String(input.saleAccount || "");
  if (input.exchangeType === "account_exchange") {
    const preferred = input.salePurchase === "sale" ? pacc : sacc;
    const fallback = input.salePurchase === "sale" ? sacc : pacc;
    const active = preferred !== companyUid ? preferred : fallback;
    if (active && active !== companyUid) {
      if (input.salePurchase === "sale") { pacc = active; sacc = companyUid; }
      else { pacc = companyUid; sacc = active; }
    } else {
      pacc = companyUid; sacc = companyUid;
    }
  }
  return { pacc, sacc };
}

/** قیدهای استیتمنت یک تبادله؛ مشترک بین ثبت تازه و بازسازی دادهٔ وارد‌شده. */
function exchangeStatementEntries(
  r: {
    uid: string; date: string; exchangeType: string;
    pc: string; sc: string; pa: number; sa: number; rate: number; description?: string | null;
  },
  pacc: string, sacc: string, cmap: Map<string, any>, companyUid: string
): StatementInput[] {
  const entries: StatementInput[] = [];
  const pcName = cmap.get(r.pc)?.name || r.pc;
  const scName = cmap.get(r.sc)?.name || r.sc;
  const rateText = String(Number(r.rate.toFixed(4)));
  const userNote = String(r.description || "").trim();
  const note = (text: string) => userNote ? `${text} — ${userNote}` : text;
  const base = {
    date: r.date, moduleUid: r.uid, moduleName: "Exchange",
    link: `exchange/edit/${r.uid}`,
    sendCurrency: r.pc, sendAmount: r.pa, recCurrency: r.sc, recAmount: r.sa, rate: r.rate,
  };
  const suffixOf = (side: string) => side === "same" ? "" : `_${side}`;
  const addCompanySide = (account: string, side: string) => {
    const suffix = suffixOf(side);
    entries.push({
      ...base, customer: account, currency: r.pc, credit: r.pa,
      description: note(`رسیدگی خرید ${pcName} به ${scName} — نرخ ${rateText}`),
      crossCheck: `exchange_company_purchase_credit${suffix}_${r.uid}`,
    });
    entries.push({
      ...base, customer: account, currency: r.sc, debit: r.sa,
      description: note(`بردگی فروش ${scName} به ${pcName} — نرخ ${rateText}`),
      crossCheck: `exchange_company_sale_debit${suffix}_${r.uid}`,
    });
  };
  const addCustomerSide = (account: string, side: string, seller: boolean) => {
    const suffix = suffixOf(side);
    const debitCurrency = seller ? r.pc : r.sc;
    const creditCurrency = seller ? r.sc : r.pc;
    const debitAmount = seller ? r.pa : r.sa;
    const creditAmount = seller ? r.sa : r.pa;
    entries.push({
      ...base, customer: account, currency: debitCurrency, debit: debitAmount,
      description: note(`${seller ? "بردگی خرید" : "بردگی فروش"} ${seller ? pcName + " به " + scName : scName + " به " + pcName} — نرخ ${rateText}`),
      crossCheck: `exchange_customer_${seller ? "seller_debit" : "buyer_debit"}${suffix}_${r.uid}`,
    });
    entries.push({
      ...base, customer: account, currency: creditCurrency, credit: creditAmount,
      description: note(`${seller ? "رسیدگی فروش" : "رسیدگی خرید"} ${seller ? scName + " به " + pcName : pcName + " به " + scName} — نرخ ${rateText}`),
      crossCheck: `exchange_customer_${seller ? "seller_credit" : "buyer_credit"}${suffix}_${r.uid}`,
    });
  };
  if (pacc === sacc) {
    if (pacc === companyUid) addCompanySide(pacc, "same");
    else addCustomerSide(pacc, "same", true);
  } else if (r.exchangeType === "client_to_client") {
    addCustomerSide(pacc, "purchase", true);
    addCustomerSide(sacc, "sale", false);
  } else {
    if (pacc === companyUid) addCompanySide(pacc, "purchase");
    else addCustomerSide(pacc, "purchase", true);
    if (sacc === companyUid) addCompanySide(sacc, "sale");
    else addCustomerSide(sacc, "sale", true);
  }
  return entries;
}

export async function createExchange(rows: ExchangeInput[]): Promise<number> {
  const sess = getSession();
  const company = await getCompany();
  const cmap = await currencyMap();
  let count = 0;
  await transaction(async () => {
    for (const r of rows) {
      if (!r.purchaseCurrency || !r.saleCurrency || r.purchaseCurrency === r.saleCurrency) {
        throw new Error("ارز خرید و فروش نباید یکی باشد");
      }
      let pc = r.purchaseCurrency, sc = r.saleCurrency;
      let pa = toNum(r.purchaseAmount), sa = toNum(r.saleAmount);
      let rate = toNum(r.rate);
      const formula = r.formula === "divide" ? "divide" : "multiply";
      const hadPurchase = pa > 0, hadSale = sa > 0;
      if (rate > 0) {
        // multiply: sale = purchase × rate، divide: sale = purchase ÷ rate
        if (!pa && sa) pa = round2(formula === "divide" ? sa * rate : sa / rate);
        if (!sa && pa) sa = round2(formula === "divide" ? pa / rate : pa * rate);
      } else if (pa && sa) {
        // اگر نرخ خالی مانده باشد، از دو مبلغ واردشده ساخته می‌شود.
        rate = round2(formula === "divide" ? pa / sa : sa / pa);
      }
      if (!pa || !sa) continue;
      const rawProfit = toNum(r.profitLoss);
      const profitStatus: "profit" | "loss" | "neutral" =
        r.profitStatus === "profit" || r.profitStatus === "loss"
          ? r.profitStatus
          : rawProfit < 0 ? "loss" : rawProfit > 0 ? "profit" : "neutral";
      // علامت مفاد/نقص در profit_status است؛ مبلغ باید همیشه مثبت ذخیره شود
      // تا گزارش‌ها با منفی‌کردن دوباره، علامت را برنگردانند.
      const profitLoss = Math.abs(rawProfit);
      const calculationInput = r.calculationInput
        || (hadSale && !hadPurchase ? "sale_amount" : "purchase_amount");
      const { pacc, sacc } = normalizeExchangeAccounts(r, company.uid);
      if (!pacc || !sacc) throw new Error("حساب خرید و فروش را انتخاب کنید");
      const exUid = uid("EXC");
      await insertRow("exchange", {
        uid: exUid,
        branch_id: sess?.branch_id || company.branchId || null,
        exchange_date: r.date,
        sorting_date_time: nowSql(),
        exchange_type: r.exchangeType,
        exchange_calculation_type: formula,
        purchase_currency: pc,
        purchase_currency_symbol: cmap.get(pc)?.symbol,
        purchase_currency_name: cmap.get(pc)?.name,
        sale_currency: sc,
        sale_currency_symbol: cmap.get(sc)?.symbol,
        sale_currency_name: cmap.get(sc)?.name,
        rate: String(rate),
        purchase_amount: String(pa),
        sale_amount: String(sa),
        purchase_account: pacc,
        purchase_account_name: await customerName(pacc),
        sale_account: sacc,
        sale_account_name: await customerName(sacc),
        exchange_doc: r.doc || "",
        customer_info_name: r.customerInfo?.name || null,
        customer_info_father_name: r.customerInfo?.fatherName || null,
        customer_info_mobile: r.customerInfo?.phone || null,
        customer_info_address: r.customerInfo?.address || null,
        customer_info_tazkira: r.customerInfo?.tazkira || null,
        source_of_income: r.sourceOfIncome || r.customerInfo?.source || null,
        goal_of_exchange: r.goalOfExchange || r.customerInfo?.goal || null,
        sale_purchase_ex: r.salePurchase || "purchase",
        is_journal: "no",
        is_sent_hawala: "no",
        is_rec_hawala: "no",
        user_id: sess?.uid || null,
        user_name: sess?.name || null,
        description: r.description || "",
        rate_field_default: String(rate),
        sale_amount_default: String(sa),
        profit_loss: String(profitLoss),
        profit_status: profitStatus,
        calculation_input: calculationInput,
        created_at: nowSql(),
        import_query: "no",
      });

      const entries = exchangeStatementEntries({
        uid: exUid, date: r.date, exchangeType: r.exchangeType,
        pc, sc, pa, sa, rate, description: r.description || "",
      }, pacc, sacc, cmap, company.uid);
      await postStatements(entries);
      count++;
    }
  });
  await logActivity("Exchange", "New", "", `${count} تبادله ثبت شد`, sess || {});
  return count;
}

/* ------------------------------------------------------------------ */
/* انتقالات                                                           */
/* ------------------------------------------------------------------ */

export interface TransactionInput {
  date: string;
  transactionType?: string;
  num?: string;
  currency: string;
  amount: number;
  fromAccount: string;
  toAccount: string;
  fromCommission?: number;
  toCommission?: number;
  description?: string;
  status?: "pending" | "approved" | "done" | "cancelled";
}

/** قیدهای استیتمنت انتقال؛ کمیشن برد به بدهی حساب مبدأ و کمیشن رسید به بستانکاری حساب مقصد اضافه می‌شود. */
function transactionStatementEntries(row: any, company: { uid: string }): StatementInput[] {
  const rawDebit = toNum(row.transaction_debit_amount);
  const rawCredit = toNum(row.transaction_credit_amount);
  const amount = toNum(row.transaction_amount) || rawDebit || rawCredit;
  // در برخی ردیف‌های قدیمی ستون کمیشن خالی است ولی مبلغ بنام/جمع شامل آن است.
  let fromCommission = toNum(row.transaction_from_commission);
  let toCommission = toNum(row.transaction_to_commission);
  if (!fromCommission && rawDebit > amount) fromCommission = round2(rawDebit - amount);
  if (!toCommission && rawCredit > amount) toCommission = round2(rawCredit - amount);
  const from = row.transaction_from_account || row.transaction_debit_account || "";
  const to = row.transaction_to_account || row.transaction_credit_account || "";
  const currency = row.transaction_currency || row.transaction_debit_currency || row.transaction_credit_currency || "";
  if (!amount && !fromCommission && !toCommission) return [];
  const base = row.description || "";
  const note = (text: string) => base ? `${base} — ${text}` : text;
  const entries: StatementInput[] = [{
    date: row.transaction_date, customer: from, currency,
    debit: amount + fromCommission, moduleUid: row.uid,
    moduleName: "Transaction", link: `transactions/edit/${row.uid}`,
    description: fromCommission > 0 ? note(`شامل کمیشن برد ${round2(fromCommission)}`) : base,
    crossCheck: `transaction_from_debit_${row.uid}`,
  }, {
    date: row.transaction_date, customer: to, currency,
    credit: amount + toCommission, moduleUid: row.uid,
    moduleName: "Transaction", link: `transactions/edit/${row.uid}`,
    description: toCommission > 0 ? note(`شامل کمیشن رسید ${round2(toCommission)}`) : base,
    crossCheck: `transaction_to_credit_${row.uid}`,
  }];
  if (fromCommission > 0) {
    entries.push({
      date: row.transaction_date, customer: company.uid, currency, credit: fromCommission,
      moduleUid: row.uid, moduleName: "Transaction", isCommission: true, hide: true,
      description: note(`کمیشن برد ${round2(fromCommission)}`),
      link: `transactions/edit/${row.uid}`, crossCheck: `transaction_company_from_comm_${row.uid}`,
    });
  }
  if (toCommission > 0) {
    entries.push({
      date: row.transaction_date, customer: company.uid, currency, debit: toCommission,
      moduleUid: row.uid, moduleName: "Transaction", isCommission: true, hide: true,
      description: note(`کمیشن رسید ${round2(toCommission)}`),
      link: `transactions/edit/${row.uid}`, crossCheck: `transaction_company_to_comm_${row.uid}`,
    });
  }
  return entries;
}

export async function createTransactions(rows: TransactionInput[]): Promise<number> {
  const sess = getSession();
  const company = await getCompany();
  const cmap = await currencyMap();
  let count = 0;
  await transaction(async () => {
    for (const r of rows) {
      if (!r.fromAccount || !r.toAccount || r.fromAccount === r.toAccount) throw new Error("حساب مبدأ و مقصد باید متفاوت باشند");
      if (!r.currency || toNum(r.amount) <= 0) continue;
      const txUid = uid("TRC");
      const cur = cmap.get(r.currency);
      const status = r.status || "pending";
      await insertRow("transactions", {
        uid: txUid,
        branch_id: sess?.branch_id || company.branchId || null,
        transaction_type: r.transactionType || "simple_transaction",
        transaction_date: r.date,
        sorting_date_time: nowSql(),
        transaction_num: r.num || null,
        transaction_currency: r.currency,
        transaction_currency_symbol: cur?.symbol,
        transaction_currency_name: cur?.name,
        transaction_amount: toNum(r.amount),
        transaction_from_account: r.fromAccount,
        transaction_from_account_name: await customerName(r.fromAccount),
        transaction_to_account: r.toAccount,
        transaction_to_account_name: await customerName(r.toAccount),
        transaction_from_commission: toNum(r.fromCommission),
        transaction_to_commission: toNum(r.toCommission),
        transaction_debit_account: r.fromAccount,
        transaction_debit_account_name: await customerName(r.fromAccount),
        transaction_debit_currency: r.currency,
        transaction_debit_currency_symbol: cur?.symbol,
        transaction_debit_currency_name: cur?.name,
        transaction_debit_amount: String(round2(toNum(r.amount) + toNum(r.fromCommission))),
        transaction_credit_account: r.toAccount,
        transaction_credit_account_name: await customerName(r.toAccount),
        transaction_credit_currency: r.currency,
        transaction_credit_currency_symbol: cur?.symbol,
        transaction_credit_currency_name: cur?.name,
        transaction_credit_amount: String(round2(toNum(r.amount) + toNum(r.toCommission))),
        description: r.description || "",
        status,
        is_channel: "no",
        mashkok: "no",
        user_id: sess?.uid || null,
        user_name: sess?.name || null,
        created_at: nowSql(),
        import_query: "no",
      });
      if (status !== "cancelled") {
        // مانند Mastersoft، قید استیتمنت حتی برای انتقال «در انتظار» درج می‌شود
        // تا بیلانس مشتری از همان لحظهٔ ثبت درست باشد؛ تأیید فقط وضعیت کاری را عوض می‌کند.
        await postStatements(transactionStatementEntries({
          uid: txUid, transaction_date: r.date, transaction_currency: r.currency,
          transaction_amount: toNum(r.amount), transaction_from_account: r.fromAccount,
          transaction_to_account: r.toAccount, transaction_from_commission: toNum(r.fromCommission),
          transaction_to_commission: toNum(r.toCommission), description: r.description || "",
        }, company));
      }
      count++;
    }
  });
  await logActivity("Transaction", "New", "", `${count} انتقال ثبت شد`, sess || {});
  return count;
}

async function postTransactionStatements(row: any): Promise<void> {
  const company = await getCompany();
  await postStatements(transactionStatementEntries(row, company));
}

export async function setTransactionStatus(txUid: string, status: string): Promise<void> {
  const row = await first<any>(`SELECT * FROM transactions WHERE uid=?`, [txUid]);
  if (!row) return;
  const wasCancelled = String(row.status || "") === "cancelled";
  await transaction(async () => {
    await updateRow("transactions", row.id, { status });
    // لغو باید اثر خود را از استیتمنت برگرداند؛ بازگردانی وضعیت باید دوباره قید کند.
    if (status === "cancelled" && !wasCancelled) {
      await run(`DELETE FROM statement WHERE module_uid=?`, [txUid]);
    } else if (status !== "cancelled" && wasCancelled) {
      await postTransactionStatements(row);
    }
  });
  await logActivity("Transaction", "Status", txUid, `وضعیت: ${status}`, getSession() || {});
}

/**
 * تأیید گروهی انتقالات در انتظار. این عملیات فقط وضعیت کاری را عوض می‌کند و
 * قیدهای موجود استیتمنت را دست‌نخورده نگه می‌دارد؛ اگر برای انتقالی (مثلاً
 * دادهٔ قدیمی) هیچ قیدی پیدا نشود، همان قید استاندارد یک‌بار درج می‌شود.
 */
export async function approvePendingTransactions(uids?: string[]): Promise<number> {
  const sess = getSession();
  const filter = Array.isArray(uids) && uids.length
    ? `uid IN (${uids.map(() => "?").join(",")}) AND `
    : "";
  const rows = await all<any>(
    `SELECT * FROM transactions WHERE ${filter}LOWER(COALESCE(status,'pending'))='pending' ORDER BY transaction_date, id`,
    filter ? uids : []
  );
  if (!rows.length) return 0;
  let count = 0;
  await transaction(async () => {
    for (const row of rows) {
      const posted = Number(await scalar<number>(`SELECT COUNT(*) FROM statement WHERE module_uid=?`, [row.uid]) ?? 0);
      if (!posted) await postTransactionStatements(row);
      await updateRow("transactions", row.id, { status: "approved" });
      count++;
    }
  });
  await logActivity("Transaction", "Approve", "", `${count} انتقال تأیید شد`, sess || {});
  return count;
}

/**
 * ترمیم یکپارچگی استیتمنت: برای حواله‌های ارسالی/دریافتی، انتقالات،
 * تبادله‌ها و چک‌های پاس‌شده‌ای که در جدول ماژول هستند ولی قید مشتری‌شان
 * در استیتمنت گم شده یا پنهان مانده، قید لازم را بازمی‌سازد/آشکار می‌کند.
 * قیدهای موجود — حتی با نام‌گذاری قدیمی Mastersoft — دست‌نخورده می‌مانند؛
 * فقط قید گم‌شده درج می‌شود و شناسه‌های حسابی/ارزی قدیمی یکدست می‌شوند.
 * این کار در شروع برنامه یک‌بار و پس از هر بازیابی اجرا می‌شود.
 */
/**
 * پاک‌سازی قیدهای «جمع» ساختگیِ خودمقصد که نسخه‌های قبلی برنامه ساخته بودند.
 * فقط ردیف‌هایی حذف می‌شوند که خودِ برنامه با نام‌گذاری rec_hawala_to_credit_/
 * rec_hawala_pass_to_ ساخته و به همان مشتری مبدأ خورده، به‌همراه ردیف‌های
 * معکوس لغوِ آن‌ها. ردیف‌های واردشدهٔ Mastersoft (نام‌گذاری متفاوت) دست‌نخورده
 * می‌مانند. متن کامل ردیف‌های حذف‌شده در متای برنامه ثبت می‌شود (قابل بازبینی).
 * idempotent است و در هر اجرای برنامه امن است.
 */
export const SELF_TARGET_CLEANUP_KEY = "selftarget_phantom_cleanup_v1";
export async function cleanupSelfTargetPhantoms(): Promise<number> {
  const company = await getCompany();
  const hs = await all<any>(
    `SELECT uid, from_account FROM recieved_hawala
     WHERE COALESCE(from_account,'')<>'' AND from_account=to_account AND to_account<>?`,
    [company.uid]
  );
  if (!hs.length) return 0;
  const removed: any[] = [];
  await transaction(async () => {
    for (const h of hs) {
      const uidv = String(h.uid);
      const phantoms = await all<any>(
        `SELECT * FROM statement WHERE module_uid=? AND customer=?
           AND COALESCE(is_commission,'no')<>'yes'
           AND cross_check_id IN (?, ?)`,
        [uidv, String(h.from_account), `rec_hawala_to_credit_${uidv}`, `rec_hawala_pass_to_${uidv}`]
      );
      for (const p of phantoms) {
        const rev = await all<any>(
          `SELECT * FROM statement WHERE module_uid=? AND cross_check_id=?`,
          [uidv, `rec_hawala_cancel_${uidv}_${p.id}`]
        );
        for (const r of [p, ...rev]) {
          removed.push(r);
          await run(`DELETE FROM statement WHERE id=?`, [r.id]);
        }
      }
    }
    if (removed.length) {
      let log: any[] = [];
      try { log = JSON.parse((await getMeta(SELF_TARGET_CLEANUP_KEY)) || "[]"); } catch { log = []; }
      log.push({ at: nowSql(), rows: removed });
      await setMeta(SELF_TARGET_CLEANUP_KEY, JSON.stringify(log));
    }
  });
  return removed.length;
}

export async function ensureTradeStatements(force = false): Promise<number> {
  // پاک‌سازی قیدهای جمعِ ساختگی حواله‌های مبدأ=مقصد (با تأیید کاربر). idempotent است.
  try { await cleanupSelfTargetPhantoms(); } catch (e) { console.warn("self-target cleanup", e); }
  // نسخهٔ v2 علاوه بر انتقال/تبادله، حواله‌های ارسالی/دریافتی و چک‌های پاس‌شده
  // را هم بازسازی می‌کند. نسخه عوض شده تا پایگاه‌های موجود که v1 را دارند،
  // یک بار این ترمیم را اجرا کنند.
  const key = "trade_statements_v2";
  if (!force && (await getMeta(key)) === "1") return 0;
  const company = await getCompany();
  const cmap = await currencyMap();
  const customerRows = await all<any>(
    `SELECT uid, account, COALESCE(built_in,'no') AS built_in,
            COALESCE(is_safe_equalance,'no') AS is_safe_equalance,
            TRIM(COALESCE(firstname,'')||' '||COALESCE(lastname,'')) AS name
     FROM customers`
  );
  const knownCustomer = new Set<string>(customerRows.map((r) => String(r.uid)));
  knownCustomer.add(company.uid);
  const knownCustomerLower = new Map<string, string>();
  for (const uidv of knownCustomer) {
    const lower = uidv.toLowerCase();
    if (!knownCustomerLower.has(lower)) knownCustomerLower.set(lower, uidv);
  }
  const nameByUid = new Map<string, string>();
  const accountUids = new Map<string, string[]>();
  for (const c of customerRows) {
    const uidv = String(c.uid);
    const account = String(c.account || "").trim();
    nameByUid.set(uidv, String(c.name || ""));
    if (account) {
      const list = accountUids.get(account) || [];
      list.push(uidv);
      accountUids.set(account, list);
    }
  }
  // فقط حساب‌هایی که دقیقاً یک مشتری دارند به uid تبدیل می‌شوند؛ اگر یک
  // شمارهٔ حساب تکراری باشد، حدس‌زدن می‌تواند قید را به حساب اشتباه ببرد.
  const byAccount = new Map<string, string>();
  for (const [account, uids] of accountUids) {
    if (uids.length === 1) byAccount.set(account, uids[0]);
  }
  const resolveCustomer = (v: any) => {
    const raw = String(v || "").trim();
    return knownCustomer.has(raw) ? raw : byAccount.get(raw) || knownCustomerLower.get(raw.toLowerCase()) || raw;
  };

  // نام/سمبل ارز در بعضی بکاپ‌ها به‌جای uid در ستون currency ذخیره شده و
  // همین باعث می‌شود قید در تب ارزِ استیتمنت دیده نشود. فقط تبدیل قطعی
  // (نام یا سمبلِ یکتا) انجام می‌شود.
  const currencyAlias = new Map<string, string>();
  for (const [alias, cur] of cmap) {
    const uidv = String((cur as any)?.uid || "");
    if (!uidv) continue;
    if (!currencyAlias.has(alias)) currencyAlias.set(alias, uidv);
    const lower = alias.toLowerCase();
    if (!currencyAlias.has(lower)) currencyAlias.set(lower, uidv);
  }
  const resolveCurrency = (v: any) => {
    const raw = String(v || "").trim();
    if (!raw) return "";
    const found = currencyAlias.get(raw) || currencyAlias.get(raw.toLowerCase());
    return found || raw;
  };

  let repaired = 0;
  // فاصلهٔ اضافی در شناسه‌ها باعث می‌شود مقایسهٔ customer/currency با uid
  // شکست بخورد و قید در استیتمنت همان مشتری/ارز دیده نشود.
  for (const [col, table] of [["customer", "statement"], ["currency", "statement"], ["module_uid", "statement"]] as const) {
    const fixed = await run(
      `UPDATE ${table} SET ${col}=TRIM(${col}) WHERE ${col} IS NOT NULL AND ${col}<>TRIM(${col})`
    );
    repaired += Number(fixed.changes || 0);
  }
  // قیدهایی که customer شان شمارهٔ حساب است (نه uid) در صفحهٔ مشتری پیدا
  // نمی‌شوند. تبدیل فقط وقتی انجام می‌شود که شمارهٔ حساب یکتا باشد.
  const unknownCustomers = await all<any>(
    `SELECT id, customer FROM statement
     WHERE COALESCE(customer,'')<>''
       AND customer NOT IN (SELECT uid FROM customers)`
  );
  for (const row of unknownCustomers) {
    const uidv = resolveCustomer(row.customer);
    if (!uidv || !knownCustomer.has(uidv)) continue;
    await run(`UPDATE statement SET customer=?, customer_name=? WHERE id=?`,
      [uidv, nameByUid.get(uidv) || uidv, row.id]);
    repaired++;
  }

  // قیدهایی که ارزشان نام/سمبل است، به uid ارز تبدیل می‌شوند تا در تب و
  // جمع همان ارز دیده شوند.
  const unknownCurrencies = await all<any>(
    `SELECT id, currency FROM statement
     WHERE COALESCE(currency,'')<>''
       AND currency NOT IN (SELECT uid FROM currencies)`
  );
  for (const row of unknownCurrencies) {
    const raw = String(row.currency || "").trim();
    const uidv = resolveCurrency(raw);
    if (!uidv || uidv === raw || !cmap.has(uidv)) continue;
    const cur: any = cmap.get(uidv);
    await run(`UPDATE statement SET currency=?, currency_name=?, currency_symbol=? WHERE id=?`,
      [uidv, cur?.name || raw, cur?.symbol || raw, row.id]);
    repaired++;
  }

  // قیدهای مشتری در بکاپ Mastersoft گاهی hide=yes دارند و در استیتمنت دیده
  // نمی‌شوند. حساب شرکت (built_in و حساب صرافی) همچنان مخفی می‌ماند.
  const unhide = await run(
    `UPDATE statement SET hide='no'
     WHERE COALESCE(hide,'no')='yes'
       AND LOWER(COALESCE(module_name,'')) IN
         ('sent hawala','rec hawala','transaction','exchange','cheque')
       AND (COALESCE(CAST(debit AS REAL),0)<>0 OR COALESCE(CAST(credit AS REAL),0)<>0)
       AND customer IN (
         SELECT uid FROM customers
         WHERE COALESCE(built_in,'no')<>'yes'
           AND COALESCE(is_safe_equalance,'no')<>'yes'
       )`
  );
  repaired += Number(unhide.changes || 0);

  const existing = await all<any>(
    `SELECT id, module_uid, customer, currency, debit, credit,
            COALESCE(is_commission,'no') AS is_commission, cross_check_id
     FROM statement`
  );
  // بعضی ردیف‌های قدیمی module_uid خالی دارند ولی شناسهٔ سند در انتهای
  // cross_check_id هست؛ همان شناسه را استخراج می‌کنیم تا قید موجود دوباره
  // ساخته نشود.
  const trailingUid = (value: any): string => {
    const m = String(value || "").match(/((?:SHWL|RHWL|TRC|EXC|CHQ|JRL|EXP|OB)[A-Z0-9]{6,})$/);
    return m ? m[1] : "";
  };
  const byModule = new Map<string, any[]>();
  for (const row of existing) {
    let moduleUid = String(row.module_uid || "");
    if (!moduleUid) moduleUid = trailingUid(row.cross_check_id);
    if (!moduleUid) continue;
    const list = byModule.get(moduleUid);
    if (list) list.push(row); else byModule.set(moduleUid, [row]);
  }

  const missing: StatementInput[] = [];
  const queueIfMissing = (entry: StatementInput) => {
    if (!entry.moduleUid || !entry.customer || !entry.currency) return;
    if (!knownCustomer.has(String(entry.customer)) || !cmap.has(String(entry.currency))) return;
    const entryDebit = toNum(entry.debit) > 0;
    const entryCredit = toNum(entry.credit) > 0;
    if (!entryDebit && !entryCredit) return;
    const list = byModule.get(entry.moduleUid) || [];
    const entryCross = String(entry.crossCheck || "");
    // کمیشن شرکت با is_commission=yes شناخته می‌شود، ولی کمیشن طرف مشتری
    // در ثبت عادی عمداً is_commission=no است تا در گزارش عواید کمیشن با
    // طرف شرکت خنثی نشود. برای همین هر دو را از cross_check_id هم می‌شناسیم.
    const entryIsCommission = !!entry.isCommission || entryCross.includes("_commission_");
    const has = list.some((s) => {
      if (String(s.customer) !== String(entry.customer)) return false;
      if (String(s.currency) !== String(entry.currency)) return false;
      const rowCross = String(s.cross_check_id || "");
      const rowIsCommission = String(s.is_commission) === "yes" || rowCross.includes("_commission_");
      const sameDirection = entryDebit ? toNum(s.debit) > 0 : toNum(s.credit) > 0;
      if (entryCross && rowCross === entryCross) return sameDirection;
      if (entryIsCommission) return rowIsCommission && sameDirection;
      // جهت (بدهکار/بستانکار) هم باید یکی باشد؛ نسخهٔ قبلی فقط وجود
      // هر قید غیرکمیشن را کافی می‌دانست و اگر یک طرفِ انتقال گم می‌شد،
      // طرف دیگر را «موجود» حساب می‌کرد و قید گم‌شده هیچ‌وقت ساخته نمی‌شد.
      return !rowIsCommission && sameDirection;
    });
    if (has) return;
    missing.push(entry);
    list.push({
      module_uid: entry.moduleUid, customer: entry.customer, currency: entry.currency,
      debit: entryDebit ? 1 : 0, credit: entryCredit ? 1 : 0,
      is_commission: entry.isCommission ? "yes" : "no", cross_check_id: entry.crossCheck,
    });
    byModule.set(entry.moduleUid, list);
  };

  /* ------------------------- حواله‌های ارسالی ------------------------- */
  const sentHawalas = await all<any>(
    `SELECT * FROM sent_hawala
     WHERE LOWER(COALESCE(status,'passed')) NOT IN ('cancelled','canceled','deleted')`
  );
  for (const h of sentHawalas) {
    const hUid = String(h.uid || "");
    if (!hUid) continue;
    const from = resolveCustomer(h.from_account);
    const to = resolveCustomer(h.to_account);
    const sendCur = resolveCurrency(h.send_currency);
    const recCur = resolveCurrency(h.recieved_currency || h.rec_currency || h.send_currency);
    const sendAmt = toNum(h.send_amount);
    const recAmt = toNum(h.recieved_amount || h.rec_amount || h.send_amount);
    const date = String(h.hawala_date || h.date || todaySql());
    const base = {
      date, moduleUid: hUid, moduleName: "Sent Hawala" as const,
      link: `sent_hawala/edit/${hUid}`, description: h.description || "",
      sender: h.sender_name || null, receiver: h.reciever_name || null,
      hawala: h.hawala_num != null ? Number(h.hawala_num) : null,
      sendCurrency: sendCur || null, sendAmount: sendAmt || null,
      recCurrency: recCur || null, recAmount: recAmt || null, rate: toNum(h.rate) || 1,
      province: h.province || null,
    };
    if (from && from !== company.uid && sendCur && sendAmt > 0) {
      queueIfMissing({
        ...base, customer: from, currency: sendCur, debit: sendAmt,
        crossCheck: `sent_hawala_from_debit_${hUid}`,
      });
    }
    if (to && to !== company.uid && recCur && recAmt > 0) {
      queueIfMissing({
        ...base, customer: to, currency: recCur, credit: recAmt,
        crossCheck: `sent_hawala_to_credit_${hUid}`,
      });
    }
    // کمیشن‌های طرف مشتری (کمیشن شرکت عمداً بازسازی نمی‌شود).
    if (from && from !== company.uid) {
      const coms = [
        { key: "credit", amount: toNum(h.credit_commission), currency: h.credit_commission_currency },
        { key: "debit", amount: toNum(h.debit_commission), currency: h.debit_commission_currency },
      ];
      for (const com of coms) {
        const comCur = resolveCurrency(com.currency || h.send_currency);
        if (!(com.amount > 0) || !comCur) continue;
        queueIfMissing({
          ...base, customer: from, currency: comCur, debit: com.amount,
          crossCheck: `sent_hawala_commission_${com.key}_from_${hUid}`,
        });
      }
    }
  }

  /* ------------------------- حواله‌های دریافتی ------------------------ */
  const recHawalas = await all<any>(
    `SELECT * FROM recieved_hawala
     WHERE LOWER(COALESCE(cancelled,'no'))<>'yes'
       AND LOWER(COALESCE(status,'pending')) NOT IN ('cancelled','canceled','deleted')`
  );
  for (const h of recHawalas) {
    const hUid = String(h.uid || "");
    if (!hUid) continue;
    const from = resolveCustomer(h.from_account);
    const to = resolveCustomer(h.to_account);
    const recCur = resolveCurrency(h.rec_currency || h.send_currency);
    const recAmt = toNum(h.rec_amount) || toNum(h.send_amount);
    const date = String(h.rec_hawala_date || h.date || todaySql());
    const base = {
      date, moduleUid: hUid, moduleName: "Rec Hawala" as const,
      link: `recieved_hawala/edit/${hUid}`, description: h.description || "",
      sender: h.sender_name || null, receiver: h.reciever_name || null,
      hawala: h.rec_hawala_num != null ? Number(h.rec_hawala_num) : null,
      sendCurrency: resolveCurrency(h.send_currency) || null, sendAmount: toNum(h.send_amount) || null,
      recCurrency: recCur || null, recAmount: recAmt || null, rate: toNum(h.rate) || 1,
      province: h.province || null,
    };
    // مطابق Mastersoft، حساب نمایندگی مبدأ در ارز و مبلغ «دریافتی» بدهکار
    // می‌شود. نسخه‌های قبلی برنامه این قید را در ارز «ارسالی» می‌ساختند؛
    // ردیف‌های قدیمیِ خودِ برنامه (که با cross_check جدید شناخته می‌شوند)
    // یک‌بار به ارز/مبلغ درست تبدیل می‌شوند، ولی ردیف‌های واردشدهٔ
    // Mastersoft با نام‌گذاری قدیمی دست‌نخورده می‌مانند.
    if (from && from !== company.uid && recCur && recAmt > 0) {
      const list = byModule.get(hUid) || [];
      const oldDebit = list.find((s) =>
        String(s.customer) === from && toNum(s.debit) > 0
        && String(s.is_commission) !== "yes"
        && String(s.cross_check_id) === `rec_hawala_from_debit_${hUid}`
      );
      if (oldDebit && (String(oldDebit.currency) !== recCur || toNum(oldDebit.debit) !== recAmt)) {
        const cur: any = cmap.get(recCur);
        await run(
          `UPDATE statement SET currency=?, currency_name=?, currency_symbol=?, debit=?,
                  rec_currency=?, rec_currency_symbol=?, rec_amount=?, rate=? WHERE id=?`,
          [recCur, cur?.name || recCur, cur?.symbol || recCur, String(round2(recAmt)),
            recCur, cur?.symbol || recCur, String(round2(recAmt)), String(toNum(h.rate) || 1), oldDebit.id]
        );
        oldDebit.currency = recCur;
        oldDebit.debit = String(round2(recAmt));
        repaired++;
      }
      queueIfMissing({
        ...base, customer: from, currency: recCur, debit: recAmt,
        crossCheck: `rec_hawala_from_debit_${hUid}`,
      });
    }
    const passed = String(h.status || "").toLowerCase() === "passed"
      || String(h.status || "").toLowerCase() === "done";
    if (passed && to && to !== company.uid && recCur && recAmt > 0 && !isSelfTargetRec(from, to, company.uid)) {
      queueIfMissing({
        ...base, customer: to, currency: recCur, credit: recAmt,
        crossCheck: `rec_hawala_to_credit_${hUid}`,
      });
    }
  }

  /* ------------------------------ چک‌ها ------------------------------ */
  const cheques = await all<any>(
    `SELECT * FROM cheques WHERE LOWER(COALESCE(status,''))='passed'`
  );
  for (const q of cheques) {
    const qUid = String(q.uid || "");
    if (!qUid) continue;
    const account = resolveCustomer(q.cheque_account);
    const cur = resolveCurrency(q.cheque_currency);
    const amount = toNum(q.cheque_amount);
    if (!account || !cur || !(amount > 0)) continue;
    const date = String(q.cheque_date || todaySql());
    const base = {
      date, moduleUid: qUid, moduleName: "Cheque" as const,
      link: `cheques/edit/${qUid}`, description: q.description || "",
    };
    queueIfMissing({
      ...base, customer: account, currency: cur, debit: amount,
      hide: account === company.uid,
      entryType: account === company.uid ? "company" : undefined,
      crossCheck: `cheque_debit_${qUid}`,
    });
    queueIfMissing({
      ...base, customer: company.uid, currency: cur, credit: amount, hide: true,
      entryType: "company", crossCheck: `cheque_company_${qUid}`,
    });
  }

  /* ----------------------- قیدهای روزنامچه ------------------------- */
  // ژورنال‌های ساده و تبادله‌ای هم مثل بقیهٔ اسناد باید یک قید مشتری در
  // استیتمنت داشته باشند؛ در بکاپ‌های قدیمی/ویرایش‌شده ممکن است این قید
  // گم شده باشد. فقط طرف مشتری بازسازی می‌شود (طرف شرکت مخفی است).
  const journals = await all<any>(`SELECT * FROM journal`);
  for (const j of journals) {
    const jUid = String(j.uid || "");
    if (!jUid) continue;
    const account = resolveCustomer(j.account);
    if (!account || account === company.uid || !knownCustomer.has(account)) continue;
    const date = String(j.journal_date || todaySql());
    const base = {
      date, moduleUid: jUid, moduleName: "Journal" as const,
      link: `journal/edit/${jUid}`, description: j.description || "",
    };
    if (String(j.journal_type || "simple") === "exchange") {
      const paidCur = resolveCurrency(j.paid_currency);
      const recCur = resolveCurrency(j.recieved_currency);
      const paidAmt = toNum(j.paid_amount);
      const recAmt = toNum(j.recieved_amount);
      if (paidCur && paidAmt > 0) {
        queueIfMissing({
          ...base, customer: account, currency: paidCur, debit: paidAmt,
          crossCheck: `journal_account_debit_exchange${jUid}`,
        });
      }
      if (recCur && recAmt > 0) {
        queueIfMissing({
          ...base, customer: account, currency: recCur, credit: recAmt,
          crossCheck: `journal_account_credit_exchange${jUid}`,
        });
      }
    } else {
      const type = String(j.transaction_type || "").toLowerCase();
      if (type !== "debit" && type !== "credit") continue;
      const cur = resolveCurrency(type === "debit" ? j.paid_currency : j.recieved_currency);
      const amount = toNum(type === "debit" ? j.paid_amount : j.recieved_amount);
      if (!cur || !(amount > 0)) continue;
      queueIfMissing({
        ...base, customer: account, currency: cur,
        debit: type === "debit" ? amount : 0,
        credit: type === "credit" ? amount : 0,
        crossCheck: `journal_account_${type}_simple_type_${type}${jUid}`,
      });
    }
  }

  /* ------------------- انتقالات و تبادله‌های موجود ------------------- */
  const txs = await all<any>(
    `SELECT * FROM transactions WHERE LOWER(COALESCE(status,'pending'))<>'cancelled'`
  );
  for (const row of txs) {
    const resolved = {
      ...row,
      transaction_from_account: resolveCustomer(row.transaction_from_account || row.transaction_debit_account),
      transaction_to_account: resolveCustomer(row.transaction_to_account || row.transaction_credit_account),
    };
    for (const entry of transactionStatementEntries(resolved, company)) queueIfMissing(entry);
  }

  const exchanges = await all<any>(`SELECT * FROM exchange`);
  for (const row of exchanges) {
    const pc = resolveCurrency(row.purchase_currency);
    const sc = resolveCurrency(row.sale_currency);
    const pa = toNum(row.purchase_amount);
    const sa = toNum(row.sale_amount);
    if (!pc || !sc || !pa || !sa) continue;
    const { pacc, sacc } = normalizeExchangeAccounts({
      exchangeType: String(row.exchange_type || "cash_exchange"),
      salePurchase: row.sale_purchase_ex,
      purchaseAccount: resolveCustomer(row.purchase_account),
      saleAccount: resolveCustomer(row.sale_account),
    }, company.uid);
    const entries = exchangeStatementEntries({
      uid: String(row.uid), date: String(row.exchange_date || ""), exchangeType: String(row.exchange_type || "cash_exchange"),
      pc, sc, pa, sa, rate: toNum(row.rate), description: row.description,
    }, pacc, sacc, cmap, company.uid);
    for (const entry of entries) queueIfMissing(entry);
  }

  if (missing.length) {
    await transaction(async () => { await postStatements(missing); });
  }
  await setMeta(key, "1");
  if (missing.length || repaired) {
    await logActivity("System", "Repair", "",
      `${missing.length + repaired} قید استیتمنت (حواله/انتقال/تبادله/چک/روزنامچه) بازسازی یا آشکار شد`,
      getSession() || {});
  }
  return missing.length + repaired;
}

/* ------------------------------------------------------------------ */
/* چک، مصارف، افتتاحیه                                                */
/* ------------------------------------------------------------------ */

export async function createCheque(input: {
  date: string; num: string; account: string; currency: string; amount: number;
  description?: string; status?: string; img?: string;
}): Promise<number> {
  const sess = getSession();
  const company = await getCompany();
  const cmap = await currencyMap();
  const qUid = uid("CHQ");
  await insertRow("cheques", {
    uid: qUid,
    branch_id: sess?.branch_id || company.branchId || null,
    cheque_date: input.date,
    sorting_date_time: nowSql(),
    cheque_num: input.num,
    cheque_account: input.account,
    account_name: await customerName(input.account),
    cheque_currency: input.currency,
    currency_symbol: cmap.get(input.currency)?.symbol,
    currency_name: cmap.get(input.currency)?.name,
    cheque_amount: String(input.amount),
    cheque_img: input.img || null,
    description: input.description || "",
    status: input.status || "pending",
    user_id: sess?.uid || null,
    user_name: sess?.name || null,
    created_at: nowSql(),
    import_query: "no",
  });
  if ((input.status || "pending") === "passed") {
    await postStatements([
      { date: input.date, customer: input.account, currency: input.currency, debit: input.amount, moduleUid: qUid, moduleName: "Cheque", link: `cheques/edit/${qUid}`, description: input.description || "", crossCheck: `cheque_debit_${qUid}` },
      { date: input.date, customer: company.uid, currency: input.currency, credit: input.amount, hide: true, moduleUid: qUid, moduleName: "Cheque", link: `cheques/edit/${qUid}`, crossCheck: `cheque_company_${qUid}` },
    ]);
  }
  await logActivity("Cheque", "New", qUid, input.num, sess || {});
  return 1;
}

/** ویرایش چک؛ قیدهای استیتمنت قبلی حذف و در صورت پاس‌شدن دوباره ثبت می‌شوند */
export async function updateCheque(chequeUid: string, input: {
  date: string; num: string; account: string; currency: string; amount: number;
  description?: string; status?: string; img?: string;
}): Promise<void> {
  const row = await first<any>(`SELECT * FROM cheques WHERE uid=?`, [chequeUid]);
  if (!row) throw new Error("چک پیدا نشد");
  const sess = getSession();
  const company = await getCompany();
  const cmap = await currencyMap();
  const status = input.status || "pending";
  await transaction(async () => {
    await run(`DELETE FROM statement WHERE module_uid=?`, [chequeUid]);
    await updateRow("cheques", row.id, {
      cheque_date: input.date,
      cheque_num: input.num,
      cheque_account: input.account,
      account_name: await customerName(input.account),
      cheque_currency: input.currency,
      currency_symbol: cmap.get(input.currency)?.symbol || null,
      currency_name: cmap.get(input.currency)?.name || null,
      cheque_amount: String(input.amount),
      description: input.description || "",
      status,
      cheque_img: input.img || row.cheque_img || null,
      user_id: sess?.uid || null,
      user_name: sess?.name || null,
    });
    if (status === "passed") {
      await postStatements([
        { date: input.date, customer: input.account, currency: input.currency, debit: input.amount, moduleUid: chequeUid, moduleName: "Cheque", link: `cheques/edit/${chequeUid}`, description: input.description || "", crossCheck: `cheque_debit_${chequeUid}` },
        { date: input.date, customer: company.uid, currency: input.currency, credit: input.amount, hide: true, moduleUid: chequeUid, moduleName: "Cheque", link: `cheques/edit/${chequeUid}`, description: input.description || "", crossCheck: `cheque_company_${chequeUid}` },
      ]);
    }
  });
  await logActivity("Cheque", "Edit", chequeUid, input.num, sess || {});
}

/** حساب مصرف: انتخاب فرم، سپس تنظیمات، سپس جدول expense_account */
async function expenseAccountUid(): Promise<string> {
  const meta = await getMeta("expense_account");
  if (meta) return meta;
  const row = await first<any>(`SELECT account FROM expense_account WHERE COALESCE(account,'')<>'' ORDER BY id LIMIT 1`);
  return String(row?.account || "");
}

export async function createExpense(input: {
  date: string; category: string; account?: string; currency: string; amount: number;
  description?: string; recipient?: string; expenseType?: string;
  currency2?: string; amount2?: number;
}): Promise<number> {
  const sess = getSession();
  const company = await getCompany();
  const cmap = await currencyMap();
  const eUid = uid("EXP");
  // در مصرف تبادله‌ای، مبلغ/ارز دوم همان ارزش واقعی مصرف است و باید قید شود.
  const isExchangeExpense = input.expenseType === "exchange_expense";
  const postCurrency = isExchangeExpense && input.currency2 && toNum(input.amount2) > 0 ? input.currency2 : input.currency;
  const postAmount = isExchangeExpense && input.currency2 && toNum(input.amount2) > 0 ? toNum(input.amount2) : toNum(input.amount);
  const postAccount = input.account || await expenseAccountUid();
  const cur = cmap.get(input.currency);
  await insertRow("expenses", {
    uid: eUid,
    branch_id: sess?.branch_id || company.branchId || null,
    expense_type: input.expenseType || "normal",
    account: input.account || null,
    expense_date: input.date,
    sorting_date_time: nowSql(),
    expense_title: input.recipient || input.category || "مصرف",
    expense_category: input.category,
    expense_category_name: input.category,
    expense_amount_1: input.amount,
    expense_currency_1: input.currency,
    expense_currency_symbol_1: cur?.symbol,
    expense_currency_name_1: cur?.name,
    expense_amount_2: input.amount2 ? String(input.amount2) : null,
    expense_currency_2: input.currency2 || null,
    expense_currency_symbol_2: input.currency2 ? cmap.get(input.currency2)?.symbol : null,
    expense_currency_name_2: input.currency2 ? cmap.get(input.currency2)?.name : null,
    description: input.description || "",
    paid: "yes",
    user_id: sess?.uid || null,
    user_name: sess?.name || null,
    created_at: nowSql(),
    import_query: "no",
  });
  const entries: StatementInput[] = [
    { date: input.date, customer: company.uid, currency: postCurrency, credit: postAmount, hide: true, moduleUid: eUid, moduleName: "Expense", link: `expenses/edit/${eUid}`, description: input.description || "", crossCheck: `expense_company_${eUid}` },
  ];
  if (postAccount) {
    entries.push({ date: input.date, customer: postAccount, currency: postCurrency, debit: postAmount, moduleUid: eUid, moduleName: "Expense", link: `expenses/edit/${eUid}`, description: input.description || "", crossCheck: `expense_account_${eUid}` });
  }
  await postStatements(entries);
  await logActivity("Expense", "New", eUid, `مصرف ${postAmount}`, sess || {});
  return 1;
}

/** ویرایش مصرف؛ قیدهای استیتمنت قبلی حذف و دوباره ثبت می‌شوند */
export async function updateExpense(expenseUid: string, input: {
  date: string; category: string; account?: string; currency: string; amount: number;
  description?: string; recipient?: string; expenseType?: string;
  currency2?: string; amount2?: number;
}): Promise<void> {
  const row = await first<any>(`SELECT * FROM expenses WHERE uid=?`, [expenseUid]);
  if (!row) throw new Error("مصرف پیدا نشد");
  const sess = getSession();
  const company = await getCompany();
  const cmap = await currencyMap();
  const isExchangeExpense = input.expenseType === "exchange_expense";
  const postCurrency = isExchangeExpense && input.currency2 && toNum(input.amount2) > 0 ? input.currency2 : input.currency;
  const postAmount = isExchangeExpense && input.currency2 && toNum(input.amount2) > 0 ? toNum(input.amount2) : toNum(input.amount);
  const postAccount = input.account || await expenseAccountUid();
  const cur = cmap.get(input.currency);
  await transaction(async () => {
    await run(`DELETE FROM statement WHERE module_uid=?`, [expenseUid]);
    await updateRow("expenses", row.id, {
      expense_type: input.expenseType || "normal",
      account: input.account || null,
      expense_date: input.date,
      expense_title: input.recipient || input.category || "مصرف",
      expense_category: input.category,
      expense_category_name: input.category,
      expense_amount_1: input.amount,
      expense_currency_1: input.currency,
      expense_currency_symbol_1: cur?.symbol,
      expense_currency_name_1: cur?.name,
      expense_amount_2: input.amount2 ? String(input.amount2) : null,
      expense_currency_2: input.currency2 || null,
      expense_currency_symbol_2: input.currency2 ? cmap.get(input.currency2)?.symbol : null,
      expense_currency_name_2: input.currency2 ? cmap.get(input.currency2)?.name : null,
      description: input.description || "",
      paid: "yes",
      user_id: sess?.uid || null,
      user_name: sess?.name || null,
    });
    const entries: StatementInput[] = [
      { date: input.date, customer: company.uid, currency: postCurrency, credit: postAmount, hide: true, moduleUid: expenseUid, moduleName: "Expense", link: `expenses/edit/${expenseUid}`, description: input.description || "", crossCheck: `expense_company_${expenseUid}` },
    ];
    if (postAccount) {
      entries.push({ date: input.date, customer: postAccount, currency: postCurrency, debit: postAmount, moduleUid: expenseUid, moduleName: "Expense", link: `expenses/edit/${expenseUid}`, description: input.description || "", crossCheck: `expense_account_${expenseUid}` });
    }
    await postStatements(entries);
  });
  await logActivity("Expense", "Edit", expenseUid, `مصرف ${postAmount}`, sess || {});
}

/** ثبت/به‌روزرسانی ماندهٔ افتتاحیه مشتری (هم در جدول مخصوص و هم در statement) */
export async function setOpeningBalance(customerUid: string, currencyUid: string, debit: number, credit: number, date?: string): Promise<void> {
  const company = await getCompany();
  const sess = getSession();
  const existing = await first<any>(`SELECT * FROM customer_opening_balance WHERE customer_id=? AND currency=?`, [customerUid, currencyUid]);
  const obUid = existing?.uid || uid("OB");
  if (existing) {
    await updateRow("customer_opening_balance", existing.id, { debit: String(debit), credit: String(credit) });
  } else {
    await insertRow("customer_opening_balance", {
      uid: obUid,
      customer_id: customerUid,
      currency: currencyUid,
      credit: String(credit),
      debit: String(debit),
      branch_id: sess?.branch_id || company.branchId || null,
      created_at: nowSql(),
      import_query: "no",
    });
  }
  // هر قید افتتاحیهٔ قبلی همین حساب/ارز — حتی اگر از بکاپ قدیمی باشد — جایگزین می‌شود.
  await run(`DELETE FROM statement WHERE customer=? AND currency=? AND module_name='Opening Balance'`, [customerUid, currencyUid]);
  if (debit || credit) {
    const cmap = await currencyMap();
    await postStatements([{
      date: date || todaySql(), customer: customerUid, currency: currencyUid,
      debit, credit, moduleUid: obUid, moduleName: "Opening Balance", entryType: "ob",
      link: `customers/edit/${customerUid}`, description: "ماندهٔ افتتاحیه",
      hide: false, crossCheck: `customer_opening_balance${obUid}`,
      remarks: "ماندهٔ افتتاحیه",
    }]);
  }
  await logActivity("Customer", "Opening", customerUid, `افتتاحیه ${currencyUid}: ${debit}/${credit}`, sess || {});
}

/**
 * بکاپ‌های قدیمی گاهی ماندهٔ افتتاحیه را در `customer_opening_balance`
 * دارند ولی سطر متناظر در `statement` ندارند. این تابع فقط برای همان
 * حساب/ارزهایی که در استیتمنت قید افتتاحیه ندارند (یا قیدشان صفر است)
 * سطر لازم را می‌سازد و تاریخ قید را از خود رکورد یا created_at می‌گیرد.
 * ردیف‌های سالمِ موجود را دست نمی‌زند و یک‌بار اجرا می‌شود.
 */
export async function ensureOpeningBalanceStatements(force = false): Promise<number> {
  const key = "opening_balance_statements_v1";
  if (!force && (await getMeta(key)) === "1") return 0;
  type Group = {
    customer_id: string; currency: string; d: number; c: number;
    created_at?: string | null; branch_id?: string | null;
    needsTable?: boolean;
  };
  const groups = new Map<string, Group>();
  const addGroup = (g: Group) => {
    const k = `${g.customer_id}|${g.currency}`;
    const old = groups.get(k);
    if (!old) { groups.set(k, g); return; }
    old.d += g.d; old.c += g.c;
    if (!old.created_at && g.created_at) old.created_at = g.created_at;
    if (!old.branch_id && g.branch_id) old.branch_id = g.branch_id;
    if (g.needsTable) old.needsTable = true;
  };

  // جدول رسمی افتتاحیه: برای هر مشتری/ارز یک گروه
  const tableRows = await all<any>(
    `SELECT o.customer_id, o.currency,
            SUM(CAST(COALESCE(o.debit,'0') AS REAL)) AS d,
            SUM(CAST(COALESCE(o.credit,'0') AS REAL)) AS c,
            MIN(o.created_at) AS created_at,
            MIN(o.branch_id) AS branch_id
     FROM customer_opening_balance o
     JOIN customers c ON c.uid=o.customer_id
     WHERE COALESCE(CAST(o.debit AS REAL),0)<>0 OR COALESCE(CAST(o.credit AS REAL),0)<>0
     GROUP BY o.customer_id, o.currency`
  );
  const tableKeys = new Set<string>();
  for (const r of tableRows) {
    const g = {
      customer_id: String(r.customer_id), currency: String(r.currency),
      d: Number(r.d || 0), c: Number(r.c || 0),
      created_at: r.created_at, branch_id: r.branch_id,
    };
    tableKeys.add(`${g.customer_id}|${g.currency}`);
    addGroup(g);
  }

  // بکاپ‌های قدیمی همین مبالغ را در ستون JSON مشتری هم نگه می‌دارند؛ اگر
  // جدول رسمی برای آن مشتری/ارز مبلغی نداشت، از JSON استفاده می‌کنیم.
  const jsonRows = await all<any>(
    `SELECT uid, opening_balance, created_at, branch_id FROM customers
     WHERE opening_balance LIKE '%{%'`
  );
  for (const row of jsonRows) {
    let parsed: any;
    try { parsed = JSON.parse(String(row.opening_balance || "")); } catch { continue; }
    if (!parsed || typeof parsed !== "object") continue;
    for (const [field, raw] of Object.entries(parsed)) {
      const m = /^(debit|credit)_(.+)$/.exec(field);
      if (!m) continue;
      const amount = Number(raw || 0);
      if (!Number.isFinite(amount) || amount === 0) continue;
      const currency = m[2];
      const k = `${row.uid}|${currency}`;
      if (tableKeys.has(k)) continue;
      addGroup({
        customer_id: String(row.uid), currency,
        d: m[1] === "debit" ? amount : 0,
        c: m[1] === "credit" ? amount : 0,
        created_at: row.created_at, branch_id: row.branch_id,
        needsTable: true,
      });
    }
  }

  // قیدهای افتتاحیهٔ غیرصفر باید در استیتمنت دیده شوند؛ در بعضی بکاپ‌ها
  // hide=yes مانده‌اند و همین باعث می‌شود «ثبت نشده» به نظر برسند.
  await run(`UPDATE statement SET hide='no'
    WHERE module_name='Opening Balance'
      AND (COALESCE(CAST(debit AS REAL),0)<>0 OR COALESCE(CAST(credit AS REAL),0)<>0)`);

  let posted = 0;
  for (const g of groups.values()) {
    if (!g.customer_id || !g.currency || (!g.d && !g.c)) continue;
    // اگر مبلغ فقط در JSON مشتری بود، جدول رسمی را هم پر می‌کنیم؛ وگرنه
    // پنجرهٔ «ماندهٔ افتتاحیه» خالی نشان می‌دهد و ذخیرهٔ بعدی آن را صفر می‌کند.
    if (g.needsTable) {
      const ob = await first<any>(
        `SELECT id FROM customer_opening_balance WHERE customer_id=? AND currency=?`,
        [g.customer_id, g.currency]
      );
      if (ob?.id) {
        await updateRow("customer_opening_balance", ob.id, { debit: String(g.d), credit: String(g.c) });
      } else {
        await insertRow("customer_opening_balance", {
          uid: uid("OB"), customer_id: g.customer_id, currency: g.currency,
          debit: String(g.d), credit: String(g.c),
          branch_id: g.branch_id || null,
          created_at: g.created_at || nowSql(), import_query: "no",
        });
      }
    }
    const existing = await all<any>(
      `SELECT id, module_uid, statement_date, cross_check_id, debit, credit
       FROM statement
       WHERE customer=? AND currency=? AND module_name='Opening Balance'
       ORDER BY id`,
      [g.customer_id, g.currency]
    );
    // اگر قید غیرصفر از قبل هست، به دادهٔ موجود دست نمی‌زنیم.
    if (existing.some((r) => Math.abs(Number(r.debit || 0)) + Math.abs(Number(r.credit || 0)) > 0.0001)) continue;
    if (existing.length) {
      await run(`DELETE FROM statement WHERE customer=? AND currency=? AND module_name='Opening Balance'`,
        [g.customer_id, g.currency]);
    }
    const moduleUid = existing[0]?.module_uid || uid("OB");
    const rawDate = String(existing[0]?.statement_date || g.created_at || "").slice(0, 10);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todaySql();
    await postStatements([{
      date, customer: g.customer_id, currency: g.currency, debit: g.d, credit: g.c,
      moduleUid, moduleName: "Opening Balance", entryType: "ob",
      link: `customers/edit/${g.customer_id}`, description: "Customer Opening Balance",
      hide: false, crossCheck: existing[0]?.cross_check_id || `customer_opening_balance${moduleUid}`,
      branchId: g.branch_id || undefined,
      remarks: "ماندهٔ افتتاحیه",
    }]);
    posted++;
  }
  await setMeta(key, "1");
  return posted;
}

/* ------------------------------------------------------------------ */
/* حذف                                                                 */
/* ------------------------------------------------------------------ */

const MODULE_TABLES: Record<string, string> = {
  Journal: "journal",
  "Sent Hawala": "sent_hawala",
  "Rec Hawala": "recieved_hawala",
  Exchange: "exchange",
  Transaction: "transactions",
  Cheque: "cheques",
  Expense: "expenses",
};

export async function deleteByUid(moduleName: string, moduleUid: string): Promise<void> {
  const table = MODULE_TABLES[moduleName];
  if (!table) throw new Error("این نوع سند قابل حذف نیست");
  await transaction(async () => {
    await run(`DELETE FROM statement WHERE module_uid=?`, [moduleUid]);
    await run(`DELETE FROM "${table}" WHERE uid=?`, [moduleUid]);
  });
  await logActivity(moduleName, "Delete", moduleUid, "", getSession() || {});
}

/** جدول سند ← نام ماژول. با همان نامی که deleteByUid استفاده می‌کند یکی است. */
const TABLE_MODULE: Record<string, string> = {
  journal: "Journal",
  sent_hawala: "Sent Hawala",
  recieved_hawala: "Rec Hawala",
  exchange: "Exchange",
  transactions: "Transaction",
  cheques: "Cheque",
  expenses: "Expense",
};

/**
 * حذف یک سند از ردیف استیتمنت. همان مسیر حذف ماژول خودِ سند است: سند و همهٔ قیدهایش
 * (در استیتمنت) با هم حذف می‌شوند و ماندهٔ مشتری‌ها خودبه‌خود به‌روز می‌شود.
 * پنهان‌کردن ردیف عمداً حذف شده است چون ماندهٔ مشتری را بی‌صدا تغییر می‌داد.
 */
export async function deleteStatementDocument(table: string, uid: string): Promise<void> {
  const moduleName = TABLE_MODULE[table];
  if (!moduleName || !uid) throw new Error("این ردیف به سندی وصل نیست و از اینجا حذف نمی‌شود");
  await deleteByUid(moduleName, uid);
}

export async function updateRowByUid(table: string, uidv: string, data: Record<string, any>): Promise<void> {
  const row = await first<any>(`SELECT id FROM "${table}" WHERE uid=?`, [uidv]);
  if (!row) throw new Error("سند پیدا نشد");
  await updateRow(table, row.id, data);
}

export async function cancelSentHawala(hawalaUid: string): Promise<void> {
  const row = await first<any>(`SELECT * FROM sent_hawala WHERE uid=?`, [hawalaUid]);
  if (!row) return;
  await transaction(async () => {
    await run(`DELETE FROM statement WHERE module_uid=?`, [hawalaUid]);
    await updateRow("sent_hawala", row.id, {
      status: "cancelled",
      status_details: `لغو شده در ${todaySql()}`,
    });
  });
  await logActivity("Sent Hawala", "Cancel", hawalaUid, "", getSession() || {});
}

/**
 * لغو حوالهٔ دریافتیِ در انتظار.
 *
 * قیدهای اصلی حذف نمی‌شوند؛ در تاریخ لغو برای هر قید یک سطر معکوس با
 * شرح «حواله کنسلی» ثبت می‌شود تا ماندهٔ مشتری/نمایندگی به حالت قبل برگردد
 * و سابقهٔ اصلی هم برای مطابقت با Mastersoft باقی بماند.
 *
 * حوالهٔ اجراشده ابتدا باید با undoReceivedHawalaPass به انتظار برگردد؛
 * لغو مستقیم آن مجاز نیست تا اثر دخل/حساب نیمه‌کاره نماند.
 */
export async function cancelReceivedHawala(hawalaUid: string): Promise<void> {
  const row = await first<any>(`SELECT * FROM recieved_hawala WHERE uid=?`, [hawalaUid]);
  if (!row) return;
  if (row.cancelled === "yes" || String(row.status || "").toLowerCase() === "cancelled") return;
  const currentStatus = String(row.status || "").toLowerCase();
  if (currentStatus === "passed" || currentStatus === "done") {
    throw new Error("این حواله اجرا شده است؛ ابتدا آن را به حالت در انتظار برگردانید");
  }
  const today = todaySql();
  await transaction(async () => {
    const existing = await all<any>(`SELECT * FROM statement WHERE module_uid=? ORDER BY id`, [hawalaUid]);
    const entries: StatementInput[] = [];
    for (const s of existing) {
      const debit = toNum(s.debit);
      const credit = toNum(s.credit);
      if (!debit && !credit) continue;
      entries.push({
        date: today,
        customer: String(s.customer || row.from_account || ""),
        currency: String(s.currency || row.rec_currency || row.send_currency || ""),
        debit: credit,
        credit: debit,
        moduleUid: hawalaUid,
        moduleName: "Rec Hawala",
        link: `recieved_hawala/edit/${hawalaUid}`,
        description: `حواله کنسلی نمبر ${row.rec_hawala_num}${s.description ? ` — ${s.description}` : ""}`,
        hide: s.hide === "yes",
        isCommission: s.is_commission === "yes",
        entryType: (s.entry_type || undefined) as any,
        crossCheck: `rec_hawala_cancel_${hawalaUid}_${s.id}`,
        branchId: s.branch_id || undefined,
        sender: row.sender_name,
        receiver: row.reciever_name,
        hawala: Number(row.rec_hawala_num),
        sendCurrency: row.send_currency,
        sendAmount: toNum(row.send_amount),
        recCurrency: row.rec_currency,
        recAmount: toNum(row.rec_amount),
        rate: toNum(row.rate),
        province: row.province,
        remarks: "حواله کنسلی",
      });
    }
    await postStatements(entries);
    await updateRow("recieved_hawala", row.id, {
      cancelled: "yes",
      status: "cancelled",
      status_date: today,
      status_details: `حواله کنسلی در ${today}`,
    });
  });
  await logActivity("Rec Hawala", "Cancel", hawalaUid, "", getSession() || {});
}

/**
 * برگرداندن حوالهٔ دریافتیِ اجراشده به حالت انتظار (undo).
 * قیدهای اجرا/دخل حذف می‌شوند و قید بدهکار نمایندگی به مبلغ/ارز ثبت اولیه
 * برمی‌گردد؛ سپس وضعیت pending می‌شود تا تأثیر نقدی/حسابی اجرا صفر شود.
 */
export async function undoReceivedHawalaPass(hawalaUid: string): Promise<void> {
  const row = await first<any>(`SELECT * FROM recieved_hawala WHERE uid=?`, [hawalaUid]);
  if (!row) throw new Error("حواله پیدا نشد");
  if (row.cancelled === "yes" || String(row.status || "").toLowerCase() === "cancelled") throw new Error("حواله لغو شده است");
  const currentStatus = String(row.status || "").toLowerCase();
  if (currentStatus !== "passed" && currentStatus !== "done") throw new Error("این حواله در حالت انتظار است");
  const raw = await getMeta(passSnapshotKey(hawalaUid));
  let snap: any = null;
  if (raw) { try { snap = JSON.parse(raw); } catch { snap = null; } }
  const isExchange = row.rec_hawala_is_rate === "exchange";
  const fallbackCur = !isExchange && row.send_currency ? row.send_currency : row.rec_currency;
  const fallbackAmt = !isExchange && toNum(row.send_amount) ? toNum(row.send_amount) : toNum(row.rec_amount);
  const recCur = snap?.rec_currency || fallbackCur;
  const recAmt = snap ? toNum(snap.rec_amount) : fallbackAmt;
  const cmap = await currencyMap();
  const today = todaySql();
  await transaction(async () => {
    // قیدهای اجرا (پاس به حساب، کمیشن پاس و قیدهای قدیمی to_) برداشته می‌شوند.
    await run(`DELETE FROM statement WHERE module_uid=? AND (cross_check_id LIKE 'rec_hawala_to_%' OR cross_check_id LIKE 'rec_hawala_pass_%')`, [hawalaUid]);
    // قید بدهکار نمایندگی در زمان ثبت اولیه، مبلغ/ارز «دریافتی» اولیه را داشت.
    await run(
      `UPDATE statement SET currency=?, currency_name=?, currency_symbol=?, debit=?,
              rec_currency=?, rec_currency_symbol=?, rec_amount=?, rate=?
       WHERE module_uid=? AND cross_check_id=?`,
      [recCur, cmap.get(recCur)?.name || recCur, cmap.get(recCur)?.symbol || recCur,
        String(round2(recAmt)), recCur, cmap.get(recCur)?.symbol || recCur,
        String(round2(recAmt)), String(toNum(snap?.rate) || toNum(row.rate) || 1),
        hawalaUid, `rec_hawala_from_debit_${hawalaUid}`]
    );
    await updateRow("recieved_hawala", row.id, {
      status: "pending",
      status_date: snap?.status_date ?? null,
      to_account: snap?.to_account ?? null,
      to_account_name: snap?.to_account_name ?? null,
      hawala_status_type: snap?.hawala_status_type ?? row.hawala_status_type,
      rate: snap?.rate ?? row.rate,
      rec_amount: snap?.rec_amount ?? String(fallbackAmt),
      rec_currency: recCur,
      rec_currency_symbol: cmap.get(recCur)?.symbol ?? row.rec_currency_symbol,
      rec_currency_name: cmap.get(recCur)?.name ?? row.rec_currency_name,
      pass_commission: snap?.pass_commission ?? null,
      pass_commission_currency: snap?.pass_commission_currency ?? null,
      nic: snap?.nic ?? row.nic,
      nic_copy: snap?.nic_copy ?? row.nic_copy,
      mobile: snap?.mobile ?? row.mobile,
      description: snap?.description ?? row.description,
      province: snap?.province ?? row.province,
      sender_name: snap?.sender_name ?? row.sender_name,
      reciever_name: snap?.reciever_name ?? row.reciever_name,
      status_details: `اجرا برگردانده شد در ${today}`,
    });
    await run(`DELETE FROM ${META_TABLE} WHERE k=?`, [passSnapshotKey(hawalaUid)]);
  });
  await logActivity("Rec Hawala", "UndoPass", hawalaUid, "", getSession() || {});
}

export async function setChequeStatus(chequeUid: string, status: "pending" | "passed" | "cancelled"): Promise<void> {
  const row = await first<any>(`SELECT * FROM cheques WHERE uid=?`, [chequeUid]);
  if (!row) return;
  const company = await getCompany();
  await transaction(async () => {
    await run(`DELETE FROM statement WHERE module_uid=?`, [chequeUid]);
    await updateRow("cheques", row.id, { status });
    if (status === "passed") {
      const amount = toNum(row.cheque_amount);
      await postStatements([
        { date: row.cheque_date || todaySql(), customer: row.cheque_account, currency: row.cheque_currency, debit: amount, moduleUid: chequeUid, moduleName: "Cheque", link: `cheques/edit/${chequeUid}`, description: row.description || "", crossCheck: `cheque_debit_${chequeUid}` },
        { date: row.cheque_date || todaySql(), customer: company.uid, currency: row.cheque_currency, credit: amount, hide: true, moduleUid: chequeUid, moduleName: "Cheque", link: `cheques/edit/${chequeUid}`, crossCheck: `cheque_company_${chequeUid}` },
      ]);
    }
  });
  await logActivity("Cheque", "Status", chequeUid, status, getSession() || {});
}

export async function nextNumber(table: string, column: string): Promise<string> {
  const row = await first<any>(`SELECT MAX(CAST(${column} AS INTEGER)) AS m FROM ${table}`);
  return String(Number(row?.m ?? 0) + 1);
}

/**
 * نمبر حساب مشتری بعدی از آخرین مشتریِ ثبت‌شده (نه بزرگ‌ترین شمارهٔ تاریخی)
 * گرفته می‌شود؛ اگر آن شماره قبلاً استفاده شده باشد، تا اولین شمارهٔ آزاد
 * جلو می‌رویم تا duplicate ساخته نشود.
 */
export async function nextCustomerAccount(): Promise<string> {
  const last = await first<any>(
    `SELECT account FROM customers
     WHERE TRIM(COALESCE(CAST(account AS TEXT),'')) <> ''
       AND CAST(account AS INTEGER) > 0
     ORDER BY id DESC LIMIT 1`
  );
  let n = Math.floor(Number(String(last?.account ?? "").replace(/[^0-9]/g, ""))) + 1;
  if (!Number.isFinite(n) || n < 1) n = 1;
  for (let guard = 0; guard < 100000; guard++) {
    if (!(await customerAccountExists(String(n)))) return String(n);
    n++;
  }
  return String(n);
}

/** آیا این نمبر حساب قبلاً در جدول مشتریان استفاده شده است؟ */
export async function customerAccountExists(account: string, excludeUid?: string): Promise<boolean> {
  const value = String(account ?? "").trim();
  if (!value) return false;
  const params: any[] = [value];
  let where = `TRIM(COALESCE(CAST(account AS TEXT),''))=?`;
  // «۰۴۷۹» و «479» یک نمبر حساب‌اند و نباید دو مشتری بگیرند.
  if (/^\d+$/.test(value)) {
    where = `(${where} OR CAST(account AS INTEGER)=?)`;
    params.push(Number(value));
  }
  if (excludeUid) { where += ` AND uid<>?`; params.push(excludeUid); }
  return !!(await first<any>(`SELECT uid FROM customers WHERE ${where} LIMIT 1`, params));
}

export type HawalaNumberKind = "sent" | "rec";

/**
 * نمبر حواله در Mastersoft برای هر نمایندگی جداگانه است؛ نه یک شمارندهٔ
 * سراسری. برای حوالهٔ ارسالی نمایندگیِ مقصد (`to_account`) و برای حوالهٔ
 * دریافتی نمایندگیِ مبدأ (`from_account`) مبنا است. ردیف‌های قدیمی دست
 * نمی‌خورند و شمارش از نمبرِ آخرین رکوردِ همان نمایندگی (بر اساس تاریخ)
 * ادامه می‌یابد؛ چون شماره‌ها ممکن است قبلاً از نو شروع شده باشند.
 */
export async function nextHawalaNumber(kind: HawalaNumberKind, repAccount: string): Promise<string> {
  if (!repAccount) return nextNumber(
    kind === "sent" ? "sent_hawala" : "recieved_hawala",
    kind === "sent" ? "hawala_num" : "rec_hawala_num"
  );
  const cfg = kind === "sent"
    ? { table: "sent_hawala", column: "hawala_num", account: "to_account", date: "hawala_date" }
    : { table: "recieved_hawala", column: "rec_hawala_num", account: "from_account", date: "rec_hawala_date" };
  // ملاک «آخرین» تاریخِ ثبت است، نه بزرگ‌ترین عدد. ممکن است شماره‌گذاری یک
  // نمایندگی قبلاً به ۱۰۰۰ رسیده و بعد از نو شروع شده باشد و اکنون آخرین
  // تاریخ آن ۱۳۶ باشد؛ در این حالت شمارهٔ بعدی باید ۱۳۷ باشد.
  const row = await first<any>(
    `SELECT ${cfg.column} AS n FROM ${cfg.table}
     WHERE ${cfg.account}=?
     ORDER BY COALESCE(${cfg.date},'') DESC, COALESCE(sorting_date_time,'') DESC, id DESC
     LIMIT 1`,
    [repAccount]
  );
  const last = Number(String(row?.n ?? "").replace(/[^0-9.-]/g, ""));
  return String((Number.isFinite(last) && last > 0 ? Math.floor(last) : 0) + 1);
}
