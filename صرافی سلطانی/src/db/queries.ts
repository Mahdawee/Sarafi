import { all, first, scalar, db, dataVersionNow } from "./database";
import { currencies, getCompany, toUsd, type Currency } from "./accounting";
import { cashEffectsFromRows, summarizeCash } from "../lib/cash";
import { searchSql } from "../lib/search";
import { toNum } from "./util";
import { addDays, monthRange } from "../lib/jalali";
import { todaySql } from "./util";
import { listOrderBy, type ListSortDir } from "../lib/listSort";
import { runTemporaryCustomerMaintenance } from "./customerLifecycle";

export interface CurrencyBalance {
  uid: string;
  name: string;
  symbol: string;
  is_high: boolean;
  rate: number;
  debit: number;
  credit: number;
  net: number;
  usd: number;
  recv: number;
  pay: number;
}

/* کش مانده‌ها: کلید = مشتری/همه؛ باطل‌سازی با نسخهٔ داده و هویت آداپتور.
   هر فراخوانی یک کپی تازه برمی‌گرداند تا تغییر نتیجه روی کش اثر نگذارد. */
type BalanceCacheEntry = { v: number; a: unknown; rows: CurrencyBalance[] };
const balanceCache = new Map<string, BalanceCacheEntry>();
const BALANCE_CACHE_MAX = 64;

export async function balancesByCurrency(opts: { customer?: string; onlyCustomers?: boolean } = {}): Promise<CurrencyBalance[]> {
  const key = JSON.stringify([opts.customer ?? null, !!opts.onlyCustomers]);
  const v = dataVersionNow();
  const a = db();
  const hit = balanceCache.get(key);
  if (hit && hit.v === v && hit.a === a) return hit.rows.map((r) => ({ ...r }));
  const rows = await computeBalancesByCurrency(opts);
  if (balanceCache.size >= BALANCE_CACHE_MAX) {
    const oldest = balanceCache.keys().next().value;
    if (oldest !== undefined) balanceCache.delete(oldest);
  }
  balanceCache.set(key, { v, a, rows });
  return rows.map((r) => ({ ...r }));
}

async function computeBalancesByCurrency(opts: { customer?: string; onlyCustomers?: boolean }): Promise<CurrencyBalance[]> {
  const cs = await currencies();
  const cmap = new Map(cs.map((c) => [c.uid, c]));
  let sql = `SELECT currency, SUM(CAST(debit AS REAL)) AS d, SUM(CAST(credit AS REAL)) AS c,
                    SUM(CASE WHEN CAST(debit AS REAL) > CAST(credit AS REAL) THEN CAST(debit AS REAL)-CAST(credit AS REAL) ELSE 0 END) AS recv,
                    SUM(CASE WHEN CAST(credit AS REAL) > CAST(debit AS REAL) THEN CAST(credit AS REAL)-CAST(debit AS REAL) ELSE 0 END) AS pay
             FROM statement WHERE 1=1`;
  const params: any[] = [];
  if (opts.customer) {
    sql += ` AND customer=?`;
    params.push(opts.customer);
  } else {
    // ماندهٔ مشتریان؛ ردیف‌های حساب شرکت نباید در جمع مشتریان بیایند،
    // وگرنه قیدهای دوطرفه یکدیگر را خنثی می‌کنند و داشبورد صفر نشان می‌دهد.
    // ردیف‌های hidden مشتری حذف نمی‌شوند؛ hide فقط نمایش استیتمنت است.
    sql += ` AND customer<>?`;
    params.push((await getCompany()).uid);
  }
  sql += ` GROUP BY currency`;
  const rows = await all<any>(sql, params);
  const map = new Map(rows.map((r) => [String(r.currency), r]));
  return cs.map((c) => {
    const r = map.get(c.uid);
    const debit = toNum(r?.d), credit = toNum(r?.c);
    const net = debit - credit;
    return {
      uid: c.uid, name: c.name, symbol: c.symbol, is_high: c.is_high, rate: c.usd_rate,
      debit, credit, net, usd: toUsd(net, c),
      recv: toNum(r?.recv), pay: toNum(r?.pay),
    };
  }).filter((r) => r.debit || r.credit || !cs.find((c) => c.uid === r.uid)?.is_hide);
}

export async function customerBalances(customerUid: string): Promise<CurrencyBalance[]> {
  const rows = await balancesByCurrency({ customer: customerUid });
  return rows.filter((r) => r.debit || r.credit);
}

export async function totalReceivablesPayables(): Promise<{ recv: number; pay: number; net: number }> {
  const cs = await currencies();
  const cmap = new Map(cs.map((c) => [c.uid, c]));
  const company = await getCompany();
  const rows = await all<any>(
    `SELECT currency,
       SUM(CASE WHEN net > 0 THEN net ELSE 0 END) AS recv,
       SUM(CASE WHEN net < 0 THEN -net ELSE 0 END) AS pay
     FROM (
       SELECT customer, currency, SUM(CAST(debit AS REAL)) - SUM(CAST(credit AS REAL)) AS net
       FROM statement
       WHERE customer<>?
       GROUP BY customer, currency
     ) GROUP BY currency`,
    [company.uid]
  );
  let recv = 0, pay = 0;
  for (const r of rows) {
    const c = cmap.get(String(r.currency));
    recv += toUsd(toNum(r.recv), c);
    pay += toUsd(toNum(r.pay), c);
  }
  return { recv, pay, net: recv - pay };
}


/**
 * موجودی نقدی و گردش امروز/دیروز را از همان منابع روزنامچه می‌سازد.
 *
 * قیدهای شرکت در جدول statement برای این محاسبه کافی نیستند: در Mastersoft
 * بعضی حواله‌های نقدی دو طرف شرکت را خنثی می‌کنند و در عین حال اثر نقدی دارند،
 * ضمن اینکه حساب افتتاحیه هم در statement قید می‌شود ولی نباید در کیش بیاید.
 * بنابراین اینجا اثر ماژول‌ها (نه ماندهٔ مشتریان) جمع می‌شود.
 */
export async function cashSummary() {
  const today = todaySql();
  const yesterday = addDays(today, -1);
  const company = await getCompany();
  const cs = await currencies();
  const endCond = (col: string) => `(COALESCE(${col},'')='' OR date(${col}) <= ?)`;
  const [journals, cashExchanges, sentCash, receivedCash, expenses, passedCheques] = await Promise.all([
    all<any>(`SELECT * FROM journal WHERE ${endCond("journal_date")} ORDER BY id`, [today]),
    all<any>(`SELECT * FROM exchange WHERE exchange_type='cash_exchange' AND ${endCond("exchange_date")} ORDER BY id`, [today]),
    all<any>(`SELECT * FROM sent_hawala WHERE hawala_type='sent_hawala_cash'
               AND COALESCE(status,'passed')<>'cancelled' AND ${endCond("hawala_date")} ORDER BY id`, [today]),
    company.uid ? receivedCashHawalas(company.uid, today) : Promise.resolve([]),
    all<any>(`SELECT * FROM expenses WHERE ${endCond("expense_date")} ORDER BY id`, [today]),
    all<any>(`SELECT * FROM cheques WHERE status='passed' AND ${endCond("cheque_date")} ORDER BY id`, [today]),
  ]);

  const alias = new Map<string, string>();
  for (const c of cs) {
    for (const key of [c.uid, c.name, c.symbol, String(c.name || "").toLowerCase(), String(c.symbol || "").toLowerCase()]) {
      if (key && !alias.has(key)) alias.set(key, c.uid);
    }
  }
  const resolve = (v: string) => alias.get(v) || alias.get(v.toLowerCase()) || v;
  const effects = cashEffectsFromRows({
    companyUid: company.uid,
    journals,
    cashExchanges,
    sentCashHawalas: sentCash,
    receivedCashHawalas: receivedCash,
    expenses,
    passedCheques,
  });
  return summarizeCash(effects, cs, today, yesterday, resolve);
}

export async function dashboardData() {
  const today = todaySql();
  const [mStart] = monthRange();
  const company = await getCompany();
  const cs = await currencies();
  const cmap = new Map(cs.map((c) => [c.uid, c]));

  const [
    customerCount, journalCount, sentCount, recCount, exchangeCount,
    pendingRec, pendingTx, pendingCheque,
    recentJournal, activity, monthCounts, rates,
  ] = await Promise.all([
    scalar<number>(`SELECT COUNT(*) FROM customers
      WHERE COALESCE(is_temporary,'no')<>'yes' AND COALESCE(status,'active')<>'archived'`
    ).then((v) => Number(v ?? 0)),
    scalar<number>(`SELECT COUNT(*) FROM journal`).then((v) => Number(v ?? 0)),
    scalar<number>(`SELECT COUNT(*) FROM sent_hawala`).then((v) => Number(v ?? 0)),
    scalar<number>(`SELECT COUNT(*) FROM recieved_hawala`).then((v) => Number(v ?? 0)),
    scalar<number>(`SELECT COUNT(*) FROM exchange`).then((v) => Number(v ?? 0)),
    scalar<number>(`SELECT COUNT(*) FROM recieved_hawala WHERE status='pending' AND COALESCE(cancelled,'no')<>'yes'`).then((v) => Number(v ?? 0)),
    scalar<number>(`SELECT COUNT(*) FROM transactions WHERE COALESCE(status,'pending')='pending'`).then((v) => Number(v ?? 0)),
    scalar<number>(`SELECT COUNT(*) FROM cheques WHERE COALESCE(status,'pending')='pending'`).then((v) => Number(v ?? 0)),
    all<any>(`SELECT uid, journal_date, transaction_type, account, account_name, description, paid_currency, paid_amount, recieved_currency, recieved_amount, created_at FROM journal ORDER BY journal_date DESC, id DESC LIMIT 7`),
    all<any>(`SELECT * FROM activity_alerts ORDER BY id DESC LIMIT 8`),
    all<any>(`SELECT substr(journal_date,1,7) AS m, COUNT(*) AS n FROM journal WHERE journal_date >= ? GROUP BY m ORDER BY m`, [addDays(today, -220)]),
    all<any>(`SELECT uid, name, symbol, usd_rate, is_high, db_rate FROM currencies ORDER BY is_high DESC, id`),
  ]);

  const byCur = await balancesByCurrency();
  const { recv, pay, net } = await totalReceivablesPayables();
  const volume = byCur.reduce((s, r) => s + Math.abs(r.usd), 0);

  // فعالیت ماهانه (ژورنال + حواله + تبادله + انتقال)
  const months: { key: string; label: string; count: number; amount: number }[] = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const j = monthCounts.find((x) => x.m === key)?.n ?? 0;
    months.push({ key, label: new Intl.DateTimeFormat("fa-AF", { month: "short" }).format(d), count: Number(j), amount: 0 });
  }

  const topRows = await all<any>(
    `SELECT s.customer, TRIM(COALESCE(c.firstname,'')||' '||COALESCE(c.lastname,'')) AS name, c.type,
            SUM(ABS(CAST(s.debit AS REAL)) + ABS(CAST(s.credit AS REAL))) AS vol, COUNT(*) AS n
     FROM statement s LEFT JOIN customers c ON c.uid = s.customer
     WHERE s.entry_type='customer'
     GROUP BY s.customer ORDER BY vol DESC LIMIT 6`
  );
  const top = [];
  for (const r of topRows) {
    const balances = await all<any>(
      `SELECT currency, SUM(CAST(debit AS REAL)) - SUM(CAST(credit AS REAL)) AS net
       FROM statement WHERE customer=? GROUP BY currency`, [r.customer]
    );
    const usd = balances.reduce((s, b) => s + toUsd(toNum(b.net), cmap.get(String(b.currency))), 0);
    top.push({ uid: r.customer, name: r.name || "—", type: r.type, vol: toNum(r.vol), n: Number(r.n), usd });
  }

  const todayJournal = await all<any>(
    `SELECT uid, journal_date, transaction_type, account_name, description, paid_currency, paid_amount, recieved_currency, recieved_amount
     FROM journal WHERE journal_date=? ORDER BY id DESC LIMIT 6`, [today]
  );

  const cash = await cashSummary();

  return {
    company, customerCount, journalCount, sentCount, recCount, exchangeCount,
    pendingRec, pendingTx, pendingCheque,
    recentJournal, todayJournal, activity, months, rates, byCur,
    cashStock: cash.stock,
    cashToday: cash.today,
    cashYesterday: cash.yesterday,
    recv, pay, net, volume,
    top, cmap,
    monthJournals: Number(await scalar<number>(`SELECT COUNT(*) FROM journal WHERE journal_date >= ?`, [mStart]) ?? 0),
  };
}

export async function journalList(opts: {
  q?: string; type?: string; from?: string; to?: string; currency?: string; account?: string;
  page?: number; pageSize?: number; sortKey?: string; sortDir?: ListSortDir;
}) {
  const page = opts.page ?? 1;
  const pageSize = opts.pageSize ?? 100;
  const where: string[] = ["1=1"];
  const params: any[] = [];
  if (opts.q) {
    const clause = searchSql([
      "j.account", "j.account_name", "j.description", "j.uid", "j.voucher_id",
      "j.journal_date", "j.sorting_date_time", "j.transaction_type", "j.journal_type",
      "j.paid_currency", "j.paid_currency_name", "j.paid_currency_symbol", "j.paid_amount",
      "j.recieved_currency", "j.recieved_currency_name", "j.recieved_currency_symbol",
      "j.recieved_amount", "j.rate", "j.user_name", "j.mashkok", "j.comm",
    ], opts.q, params);
    if (clause) where.push(clause);
  }
  if (opts.type === "debit" || opts.type === "credit") { where.push(`j.transaction_type=?`); params.push(opts.type); }
  if (opts.currency) { where.push(`(j.paid_currency=? OR j.recieved_currency=?)`); params.push(opts.currency, opts.currency); }
  if (opts.account) { where.push(`j.account=?`); params.push(opts.account); }
  if (opts.from) { where.push(`j.journal_date >= ?`); params.push(opts.from); }
  if (opts.to) { where.push(`j.journal_date <= ?`); params.push(opts.to); }
  const w = where.join(" AND ");
  const order = listOrderBy(opts.sortKey || "", opts.sortDir, {
    journal_date: "j.journal_date", account_name: "j.account_name",
    recieved_amount: "CAST(j.recieved_amount AS REAL)",
    paid_amount: "CAST(j.paid_amount AS REAL)",
    description: "j.description", voucher_id: "j.voucher_id",
  }, "j.id", "ORDER BY j.journal_date DESC, j.id DESC");
  const total = Number(await scalar<number>(`SELECT COUNT(*) FROM journal j WHERE ${w}`, params) ?? 0);
  const rows = await all<any>(
    `SELECT j.*, c.firstname, c.lastname, cu.name AS ccy_name, cu.symbol AS ccy_symbol
     FROM journal j
     LEFT JOIN customers c ON c.uid = j.account
     LEFT JOIN currencies cu ON cu.uid = COALESCE(j.paid_currency, j.recieved_currency)
     WHERE ${w} ${order} LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  return { rows, total, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function hawalaList(kind: "sent" | "rec", opts: {
  q?: string; status?: string; from?: string; to?: string; currency?: string; account?: string;
  page?: number; pageSize?: number; sortKey?: string; sortDir?: ListSortDir;
}) {
  const table = kind === "sent" ? "sent_hawala" : "recieved_hawala";
  const dateCol = kind === "sent" ? "hawala_date" : "rec_hawala_date";
  const numCol = kind === "sent" ? "hawala_num" : "rec_hawala_num";
  const recCcyCol = kind === "sent" ? "recieved_currency" : "rec_currency";
  const page = opts.page ?? 1;
  const pageSize = opts.pageSize ?? 100;
  // sent_hawala در دامپ MasterSoft ستون cancelled ندارد؛ لغو در ستون status است.
  // فیلتر «لغوشده» باید لغوها را نشان دهد؛ فیلتر پیش‌فرض آن‌ها را کنار می‌گذارد.
  const where: string[] = opts.status === "cancelled"
    ? ["1=1"]
    : kind === "rec"
      ? ["COALESCE(h.cancelled,'no') <> 'yes'"]
      : ["COALESCE(h.status,'') <> 'cancelled'"];
  const params: any[] = [];
  if (opts.q) {
    const common = [
      "h.uid", "h.from_account", "h.from_account_name", "h.to_account", "h.to_account_name",
      "h.sender_name", "h.reciever_name", "h.description", "h.province", "h.mobile", "h.nic",
      "h.send_currency", "h.send_currency_name", "h.send_currency_symbol", "h.send_amount",
      "h.rate", "h.status", "h.status_details", "h.user_name", "h.sender_info_name", "h.sender_info_mobile",
      "h.reciever_info_name", "h.reciever_info_mobile",
    ];
    const sentOnly = [
      "h.hawala_num", "h.hawala_date", "h.sorting_date_time", "h.commission", "h.credit_commission", "h.credit_commission_currency",
      "h.debit_commission", "h.debit_commission_currency",
      "h.recieved_currency", "h.recieved_currency_name", "h.recieved_currency_symbol", "h.recieved_amount",
    ];
    const recOnly = [
      "h.rec_hawala_num", "h.hawala_num_manual", "h.rec_hawala_date", "h.sorting_date_time", "h.status_date", "h.rec_amount",
      "h.rec_currency", "h.rec_currency_name", "h.rec_currency_symbol",
      "h.com", "h.commission", "h.credit_commission", "h.credit_commission_currency",
      "h.debit_commission", "h.debit_commission_currency",
      "h.pass_commission", "h.pass_commission_currency", "h.transfer_details",
    ];
    const clause = searchSql([...common, ...(kind === "sent" ? sentOnly : recOnly)], opts.q, params);
    if (clause) where.push(clause);
  }
  if (opts.status) { where.push(`h.status=?`); params.push(opts.status); }
  if (opts.currency) {
    const recCol = kind === "sent" ? "recieved_currency" : "rec_currency";
    where.push(`(h.send_currency=? OR h.${recCol}=?)`);
    params.push(opts.currency, opts.currency);
  }
  if (opts.account) { where.push(`(h.from_account=? OR h.to_account=?)`); params.push(opts.account, opts.account); }
  if (opts.from) { where.push(`h.${dateCol} >= ?`); params.push(opts.from); }
  if (opts.to) { where.push(`h.${dateCol} <= ?`); params.push(opts.to); }
  const w = where.join(" AND ");
  // ستون‌های مبلغی در SQLite متن‌اند؛ CAST تضمین می‌کند ۱۲۵۴ زیر ۱۲۵۳ و
  // نه به ترتیب حروف الفبا بیاید. ستون‌های مجاز فقط از این نقشه می‌آیند.
  const columns: Record<string, string> = {
    hawala_date: "h.hawala_date", rec_hawala_date: "h.rec_hawala_date", status_date: "h.status_date",
    sender_name: "h.sender_name", reciever_name: "h.reciever_name", province: "h.province",
    from_account_name: "h.from_account_name", to_account_name: "h.to_account_name",
    hawala_num: "CAST(h.hawala_num AS INTEGER)", rec_hawala_num: "CAST(h.rec_hawala_num AS INTEGER)",
    send_amount: "CAST(h.send_amount AS REAL)", recieved_amount: "CAST(h.recieved_amount AS REAL)",
    rec_amount: "CAST(h.rec_amount AS REAL)", rate: "CAST(h.rate AS REAL)",
    credit_commission: "CAST(h.credit_commission AS REAL)", debit_commission: "CAST(h.debit_commission AS REAL)",
    pass_commission: "CAST(h.pass_commission AS REAL)", description: "h.description",
    status: "h.status", user_name: "h.user_name",
  };
  const order = listOrderBy(opts.sortKey || "", opts.sortDir, columns, "h.id", `ORDER BY h.${dateCol} DESC, h.id DESC`);
  const total = Number(await scalar<number>(`SELECT COUNT(*) FROM ${table} h WHERE ${w}`, params) ?? 0);
  const rows = await all<any>(
    `SELECT h.*, sc.name AS send_ccy, rc.name AS rec_ccy
     FROM ${table} h
     LEFT JOIN currencies sc ON sc.uid = h.send_currency
     LEFT JOIN currencies rc ON rc.uid = h.${recCcyCol}
     WHERE ${w} ${order} LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  return { rows, total, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function customerList(opts: {
  q?: string; type?: string; temp?: boolean; scope?: "permanent" | "temporary" | "archived" | "all";
  page?: number; pageSize?: number;
}) {
  const page = opts.page ?? 1;
  const pageSize = opts.pageSize ?? 100;
  let scope = opts.scope;
  if (!scope && opts.type === "temporary") scope = "temporary";
  if (!scope && opts.temp) scope = "temporary";
  if (scope) await runTemporaryCustomerMaintenance();
  // در دامپ MasterSoft همهٔ ۴۴۹ حساب در جدول customers هستند؛ پرچم is_customer
  // فقط دسترسی پورتال مشتری را نشان می‌دهد، نه حساب بودن را.
  const where: string[] = ["1=1"];
  const params: any[] = [];
  if (opts.q) {
    const clause = searchSql([
      "c.firstname", "c.lastname", "c.phone", "c.whatsapp", "c.email", "c.account",
      "c.uid", "c.business_name", "c.tazkira", "c.address", "c.branch_address",
      "c.type", "c.type_h_k", "c.customer_type", "c.father_name", "c.tin",
      "c.business_phone", "c.office_number", "c.position", "c.username", "c.status",
      "TRIM(COALESCE(c.firstname,'') || ' ' || COALESCE(c.lastname,''))",
    ], opts.q, params);
    if (clause) where.push(clause);
  }
  if (scope === "permanent") {
    where.push(`COALESCE(c.is_temporary,'no')<>'yes' AND COALESCE(c.status,'active')<>'archived'`);
  } else if (scope === "temporary") {
    where.push(`c.is_temporary='yes' AND COALESCE(c.status,'active')<>'archived'`);
  } else if (scope === "archived") {
    where.push(`COALESCE(c.status,'active')='archived'`);
  }
  if (opts.type === "temporary") { /* scope بالا این کار را انجام می‌دهد */ }
  else if (opts.type === "customer") { where.push(`COALESCE(c.type,'') IN ('customer','general','hakiki','hokmy','')`); }
  else if (opts.type === "sarafy") { where.push(`COALESCE(c.type,'') IN ('sarafy','sarafi')`); }
  else if (opts.type === "branch") { where.push(`COALESCE(c.type,'') IN ('branch','rep')`); }
  else if (opts.type) { where.push(`c.type=?`); params.push(opts.type); }
  const w = where.join(" AND ");
  const total = Number(await scalar<number>(`SELECT COUNT(*) FROM customers c WHERE ${w}`, params) ?? 0);
  const rows = await all<any>(
    `SELECT c.*, TRIM(COALESCE(c.firstname,'')||' '||COALESCE(c.lastname,'')) AS name_full
     FROM customers c WHERE ${w} ORDER BY c.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  const cs = await currencies();
  const cmap = new Map(cs.map((c) => [c.uid, c]));
  // همهٔ مانده‌های صفحهٔ جاری را با یک کوئری می‌گیریم (نه یک کوئری برای هر مشتری)
  const byCustomer = new Map<string, number>();
  if (rows.length) {
    const marks = rows.map(() => "?").join(",");
    const groups = await all<any>(
      `SELECT customer, currency, SUM(CAST(debit AS REAL))-SUM(CAST(credit AS REAL)) AS net
       FROM statement WHERE customer IN (${marks}) GROUP BY customer, currency`,
      rows.map((r) => r.uid)
    );
    for (const b of groups) {
      const usd = toUsd(toNum(b.net), cmap.get(String(b.currency)));
      byCustomer.set(String(b.customer), (byCustomer.get(String(b.customer)) || 0) + usd);
    }
  }
  const withBalances = rows.map((r) => ({ ...r, balance_usd: byCustomer.get(String(r.uid)) || 0 }));
  return { rows: withBalances, total, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function statementRows(customerUid: string, opts: { from?: string; to?: string; currency?: string; module?: string }) {
  const where = ["customer=?"];
  const params: any[] = [customerUid];
  if (opts.from) { where.push("statement_date >= ?"); params.push(opts.from); }
  if (opts.to) { where.push("statement_date <= ?"); params.push(opts.to); }
  if (opts.currency) { where.push("currency=?"); params.push(opts.currency); }
  if (opts.module) { where.push("module_name=?"); params.push(opts.module); }
  return all<any>(
    `SELECT * FROM statement WHERE ${where.join(" AND ")} ORDER BY statement_date ASC, sorting_date_time ASC, id ASC`,
    params
  );
}

export async function accountSummaryByModule(customerUid: string) {
  return all<any>(
    `SELECT module_name, COUNT(*) AS n, SUM(CAST(debit AS REAL)) AS d, SUM(CAST(credit AS REAL)) AS c
     FROM statement WHERE customer=? GROUP BY module_name ORDER BY n DESC`, [customerUid]
  );
}

export async function trialBalance(opts: { from?: string; to?: string } = {}) {
  const where = ["1=1"];
  const params: any[] = [];
  if (opts.from) { where.push("statement_date >= ?"); params.push(opts.from); }
  if (opts.to) { where.push("statement_date <= ?"); params.push(opts.to); }
  const rows = await all<any>(
    `SELECT currency, currency_name, currency_symbol, SUM(CAST(debit AS REAL)) AS d, SUM(CAST(credit AS REAL)) AS c, COUNT(*) AS n
     FROM statement WHERE ${where.join(" AND ")} GROUP BY currency`, params
  );
  const cs = await currencies();
  const cmap = new Map(cs.map((c) => [c.uid, c]));
  const rank = new Map(cs.map((c, i) => [c.uid, i]));
  return rows
    .map((r) => {
      const c = cmap.get(String(r.currency));
      return { ...r, d: toNum(r.d), c: toNum(r.c), usd_d: toUsd(toNum(r.d), c), usd_c: toUsd(toNum(r.c), c), cur: c };
    })
    .sort((a, b) => (rank.get(String(a.currency)) ?? 999) - (rank.get(String(b.currency)) ?? 999));
}

export async function moduleTotals(from?: string, to?: string) {
  const p = (col: string, tbl: string) => {
    const where: string[] = [];
    const params: any[] = [];
    if (from) { where.push(`${col} >= ?`); params.push(from); }
    if (to) { where.push(`${col} <= ?`); params.push(to); }
    return scalar<number>(`SELECT COUNT(*) FROM ${tbl} ${where.length ? "WHERE " + where.join(" AND ") : ""}`, params);
  };
  const [j, s, r, e, t, c, x] = await Promise.all([
    p("journal_date", "journal"), p("hawala_date", "sent_hawala"), p("rec_hawala_date", "recieved_hawala"),
    p("exchange_date", "exchange"), p("transaction_date", "transactions"), p("cheque_date", "cheques"), p("expense_date", "expenses"),
  ]);
  return { journal: Number(j ?? 0), sent: Number(s ?? 0), rec: Number(r ?? 0), exchange: Number(e ?? 0), tx: Number(t ?? 0), cheques: Number(c ?? 0), expenses: Number(x ?? 0) };
}

/**
 * حواله‌های دریافتیِ اجراشده‌ای که واقعاً از صندوق/کیش نقد خارج شده‌اند.
 *
 * در Mastersoft نوع «نقده» با `rec_hawala_without_account` ذخیره می‌شود و
 * ردیف‌های قدیمیِ اجراشده اغلب `to_account` خالی دارند؛ فیلتر قدیمی
 * `to_account = حساب شرکت` همین ردیف‌ها را از روزنامچه حذف می‌کرد.
 * نوعیت حواله تعیین‌کننده است، نه حساب مبدا/مقصد: حوالهٔ «نقده» حتی اگر
 * به حساب مشتری پاس شود، در روزنامچه می‌آید؛ حوالهٔ «به حساب» نمی‌آید.
 * فقط برای ردیف‌های قدیمی بدون نوع، نبودِ حساب مقصد نشانهٔ نقد است.
 */
export async function receivedCashHawalas(companyUid: string, end?: string): Promise<any[]> {
  const params: any[] = [];
  let sql = `SELECT * FROM recieved_hawala
             WHERE status IN ('done','passed')
               AND COALESCE(cancelled,'no')<>'yes'
               -- نوعیتِ اجرا (hawala_status_type) بر نوعیتِ ثبت اولیه مقدم است:
               -- اگر در زمان اجرا «از حساب» انتخاب شده باشد، حواله حتی اگر
               -- ابتدا «نقده» ثبت شده بود، از روزنامچه بیرون می‌ماند.
               AND LOWER(COALESCE(hawala_status_type,'')) NOT LIKE '%account%'
               AND (
                 LOWER(COALESCE(hawala_status_type,'')) LIKE '%cash%'
                 OR LOWER(TRIM(COALESCE(rec_hawala_type,''))) = 'rec_hawala_without_account'
                 OR LOWER(COALESCE(rec_hawala_type,'')) LIKE '%without_account%'
                 OR LOWER(COALESCE(rec_hawala_type,'')) LIKE '%cash%'
                 OR (
                   TRIM(COALESCE(rec_hawala_type,'')) = ''
                   AND TRIM(COALESCE(to_account,'')) = ''
                 )
               )`;
  if (end) {
    sql += ` AND date(COALESCE(NULLIF(status_date,''), rec_hawala_date)) <= ?`;
    params.push(end);
  }
  sql += ` ORDER BY COALESCE(NULLIF(status_date,''), rec_hawala_date), id`;
  return all<any>(sql, params);
}

/** نوعیت «نقده» در Mastersoft و برنامه: rec_hawala_without_account (یا هر نوع دارای cash). */
export function isRecHawalaCash(h: any): boolean {
  // در Mastersoft دو فیلد نوعیت وجود دارد: یکی هنگام ثبت و یکی هنگام اجرا.
  // فیلد اجرا (hawala_status_type) مرجع نهایی است؛ NULL یعنی ردیف قدیمی و
  // باید با نوعیت ثبت اولیه (rec_hawala_type) سنجیده شود.
  const statusType = String(h?.hawala_status_type || "").trim().toLowerCase();
  if (statusType.includes("account")) return false;
  if (statusType.includes("cash")) return true;
  const type = String(h?.rec_hawala_type || "").trim().toLowerCase();
  if (!type) return !String(h?.to_account || "").trim();
  return type.includes("without_account") || type.includes("cash");
}

/** آیا این حوالهٔ دریافتیِ حسابی، اجراشده و به حساب یک مشتری (غیر شرکت) پاس شده است؟ */
export function isRecHawalaPassedToCustomer(h: any, companyUid: string): boolean {
  if (isRecHawalaCash(h)) return false;
  const status = String(h?.status || "").toLowerCase();
  if (status !== "done" && status !== "passed") return false;
  if (String(h?.cancelled || "no").toLowerCase() === "yes") return false;
  const to = String(h?.to_account || "");
  return !!to && to !== String(companyUid || "");
}
