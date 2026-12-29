import { useEffect, useMemo, useState } from "react";
import { todaySql } from "../db/util";
import { useSearchParams } from "react-router-dom";
import { Download, Printer } from "lucide-react";
import { useApp } from "../state/app";
import { useAsync } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all } from "../db/database";
import { trialBalance } from "../db/queries";
import { currencies, toUsd, dailyExchangeUsd } from "../db/accounting";
import { DatePicker, DateText, Empty, Loading, PageHead, Tabs, useToast } from "../components/ui";
import { fmt, num } from "../lib/format";
import { exportCsv, exportExcel } from "../lib/csv";
import { printPage } from "../lib/print";
import { monthRange, todayJalali } from "../lib/jalali";

export default function Reports() {
  const { revision, company } = useApp();
  const toast = useToast();
  const [params] = useSearchParams();
  const normTab = (q: string | null) => {
    if (q === "dollar") return "dollar";
    if (q === "balance") return "statement";
    if (q === "general") return "balance";
    if (q === "pnl" || q === "income") return "profit";
    if (q === "daily-capital") return "daily";
    if (q === "hawala-statement") return "hawala";
    if (["customers", "commission", "trial", "branches", "mashkok", "daily", "hawala", "grand", "currency", "dollar", "statement"].includes(String(q))) return String(q);
    return "balance";
  };
  const [tab, setTab] = usePageMemory("reports.tab", () => normTab(params.get("tab")), { reset: params.has("tab") });
  const [from, setFrom] = usePageMemory("reports.from", "");
  const [to, setTo] = usePageMemory("reports.to", "");
  const [ccy, setCcy] = usePageMemory("reports.ccy", "");

  useEffect(() => {
    const q = params.get("tab");
    if (!q) return;
    setTab(normTab(q));
  }, [params]);

  const { data, loading } = useAsync(async () => {
    const cs = await currencies();
    const cmap = new Map(cs.map((c) => [c.uid, c]));
    const trial = await trialBalance({ from, to });

    const dateWhere = [from ? "statement_date >= ?" : "", to ? "statement_date <= ?" : ""].filter(Boolean);
    const dateParams = [from, to].filter(Boolean);
    const datedWhere = (column: string) =>
      dateWhere.map((w) => w.replace("statement_date", `date(${column})`));
    const datedRows = async (table: string, column: string) => {
      const where = datedWhere(column);
      return all<any>(`SELECT * FROM ${table}${where.length ? " WHERE " + where.join(" AND ") : ""}`, dateParams);
    };
    // ماندهٔ مشتریان؛ حساب شرکت با قیدهای پنهانش نباید در طلب/بدهی مشتریان بیاید.
    const balanceWhere = [
      ...dateWhere,
      "customer<>?",
    ];
    const balances = await all<any>(
      `SELECT customer, currency, MAX(currency_name) AS currency_name, MAX(currency_symbol) AS currency_symbol,
              SUM(CAST(debit AS REAL)) AS d, SUM(CAST(credit AS REAL)) AS c
       FROM statement WHERE ${balanceWhere.join(" AND ")}
       GROUP BY customer, currency`,
      [...dateParams, company.uid]
    );
    const custNames = new Map<string, string>();
    const custInfo = new Map<string, any>();
    (await all<any>(`SELECT uid, firstname, lastname, account, is_safe_equalance, type FROM customers`)).forEach((c) => {
      custNames.set(c.uid, `${c.firstname || ""} ${c.lastname || ""}`.trim() || c.uid);
      custInfo.set(c.uid, c);
    });
    const custUSD = new Map<string, number>();
    let recv = 0, pay = 0;
    for (const b of balances) {
      const net = num(b.d) - num(b.c);
      const usd = toUsd(net, cmap.get(String(b.currency)));
      custUSD.set(b.customer, (custUSD.get(b.customer) || 0) + usd);
      if (net > 0) recv += usd; else pay += -usd;
    }
    const customerRows = [...custUSD.entries()].map(([uid, usd]) => ({
      uid, name: custNames.get(uid) || uid, usd,
      isCompany: uid === company.uid,
      isSafe: false,
    })).sort((a, b) => Math.abs(b.usd) - Math.abs(a.usd));

    const [capital, liabilities, assets, taxes, expenses] = await Promise.all([
      datedRows("capital", "event_date"),
      datedRows("liabilities", "event_date"),
      datedRows("assets", "event_date"),
      datedRows("taxes", "event_date"),
      datedRows("expenses", "expense_date"),
    ]);
    const sumUSD = (rows: any[], field = "amount") => rows.reduce((s, r) => s + toUsd(field === "rate" ? num(r.rate) : num(r[field]), cmap.get(r.currency)), 0);

    const commissionWhere = ["is_commission='yes'", ...dateWhere];
    const commission = await all<any>(
      `SELECT COALESCE(SUM(CAST(credit AS REAL) - CAST(debit AS REAL)),0) AS v, currency
       FROM statement WHERE ${commissionWhere.join(" AND ")} GROUP BY currency`,
      dateParams
    );
    const commissionUSD = commission.reduce((s, r) => s + toUsd(num(r.v), cmap.get(r.currency)), 0);
    const commissionRows = await all<any>(
      `SELECT * FROM statement WHERE ${commissionWhere.join(" AND ")} ORDER BY statement_date DESC, id DESC LIMIT 250`,
      dateParams
    );
    const exProfit = await datedRows("exchange", "exchange_date");
    const exPL = exProfit.reduce((s, r) => {
      const v = Math.abs(num(r.profit_loss));
      const c = cmap.get(String(r.purchase_currency));
      return s + toUsd(r.profit_status === "loss" ? -v : r.profit_status === "profit" ? v : 0, c);
    }, 0);

    const accountRows = balances
      .filter((b: any) => b.customer !== company.uid)
      .map((b: any) => {
        const info = custInfo.get(String(b.customer)) || {};
        const d = num(b.d), c = num(b.c);
        return {
          uid: b.customer, currency: b.currency,
          name: custNames.get(String(b.customer)) || String(b.customer),
          account: info.account ?? "—", isSafe: info.is_safe_equalance === "yes",
          currency_name: b.currency_name || cmap.get(String(b.currency))?.name || b.currency,
          symbol: b.currency_symbol || cmap.get(String(b.currency))?.symbol || "",
          debit: d, credit: c, balance: d - c,
        };
      })
      .filter((r: any) => Math.abs(r.balance) > 0.00001);

    const grandMap = new Map<string, any>();
    for (const r of accountRows) {
      const g = grandMap.get(r.uid) || { uid: r.uid, name: r.name, account: r.account, vals: {} as Record<string, number> };
      g.vals[r.currency] = (g.vals[r.currency] || 0) + r.balance;
      grandMap.set(r.uid, g);
    }
    const grandRows = [...grandMap.values()].sort((a, b) => (Number(a.account) || 0) - (Number(b.account) || 0) || a.name.localeCompare(b.name, "fa"));
    const safeRows = accountRows.filter((r: any) => r.isSafe);

    const branchRows = await all<any>(
      `SELECT COALESCE(b.name, 'مرکزی') AS branch, s.branch_id, s.currency,
              MAX(s.currency_name) AS currency_name, MAX(s.currency_symbol) AS currency_symbol,
              SUM(CAST(s.debit AS REAL)) AS d, SUM(CAST(s.credit AS REAL)) AS c
       FROM statement s LEFT JOIN branches b ON b.uid = s.branch_id
       ${dateWhere.length ? "WHERE " + dateWhere.map((w) => w.replace("statement_date", "s.statement_date")).join(" AND ") : ""}
       GROUP BY s.branch_id, s.currency ORDER BY branch, s.currency`,
      dateParams
    );
    const mashkokRows = await all<any>(
      `SELECT s.*, c.account AS customer_account
       FROM statement s LEFT JOIN customers c ON c.uid = s.customer
       WHERE s.mashkok='yes'
       ${dateWhere.length ? "AND " + dateWhere.map((w) => w.replace("statement_date", "s.statement_date")).join(" AND ") : ""}
       ORDER BY s.statement_date DESC, s.id DESC LIMIT 300`,
      dateParams
    );
    const sentRows = await all<any>(
      `SELECT h.*, 'ارسالی' AS kind FROM sent_hawala h
       ${dateWhere.length ? "WHERE " + dateWhere.map((w) => w.replace("statement_date", "hawala_date")).join(" AND ") : ""}
       ORDER BY h.hawala_date DESC, h.id DESC LIMIT 200`,
      dateParams
    );
    const recRows = await all<any>(
      `SELECT h.*, 'دریافتی' AS kind FROM recieved_hawala h
       ${dateWhere.length ? "WHERE " + dateWhere.map((w) => w.replace("statement_date", "rec_hawala_date")).join(" AND ") : ""}
       ORDER BY h.rec_hawala_date DESC, h.id DESC LIMIT 200`,
      dateParams
    );
    const hawalaRows = [...sentRows, ...recRows].sort((a, b) =>
      String(b.hawala_date || b.rec_hawala_date || "").localeCompare(String(a.hawala_date || a.rec_hawala_date || ""))
    ).slice(0, 300);
    // هر گروه با ارز خودش به دالر تبدیل می‌شود (مانند «مفاد / نقص»)؛ جمع خام چندارزی نادرست است.
    const dailyGroups = await all<any>(
      `SELECT exchange_date AS date, purchase_currency AS pc, sale_currency AS sc, COUNT(*) AS cnt,
              SUM(CAST(purchase_amount AS REAL)) AS purchase, SUM(CAST(sale_amount AS REAL)) AS sale,
              SUM(CASE WHEN profit_status='loss' THEN -ABS(CAST(profit_loss AS REAL))
                       WHEN profit_status='profit' THEN ABS(CAST(profit_loss AS REAL)) ELSE 0 END) AS profit
       FROM exchange
       ${dateWhere.length ? "WHERE " + dateWhere.map((w) => w.replace("statement_date", "exchange_date")).join(" AND ") : ""}
       GROUP BY exchange_date, purchase_currency, sale_currency ORDER BY exchange_date DESC`,
      dateParams
    );
    const dailyRows = dailyExchangeUsd(dailyGroups, cmap).slice(0, 90);

    return {
      trial, customerRows, recv, pay, accountRows, grandRows, safeRows,
      capital: sumUSD(capital), liabilities: sumUSD(liabilities),
      assets: sumUSD(assets, "rate"), taxes: sumUSD(taxes),
      expenses: expenses.reduce((sum: number, r: any) => {
        const isExchange = r.expense_type === "exchange_expense" && r.expense_currency_2;
        return sum + toUsd(num(isExchange ? r.expense_amount_2 : r.expense_amount_1), cmap.get(String(isExchange ? r.expense_currency_2 : r.expense_currency_1)));
      }, 0),
      commissionUSD, commissionRows, exPL, cmap, branchRows, mashkokRows, hawalaRows, dailyRows,
      counts: {
        capital: capital.length, liabilities: liabilities.length, assets: assets.length,
        taxes: taxes.length, expenses: expenses.length,
      },
    };
  }, [revision, from, to]);

  const netProfit = (data?.commissionUSD || 0) + (data?.exPL || 0) - (data?.expenses || 0);
  const netProfitAfterTax = netProfit - (data?.taxes || 0);
  const equity = (data?.capital || 0) + netProfit - (data?.taxes || 0);

  async function doExport(format: "csv" | "xls" = "csv") {
    if (!data) return;
    try {
      const stamp = todaySql();
      if (tab === "trial") {
        await (format === "csv" ? exportCsv : exportExcel)(`trial-balance-${stamp}`, [
          { key: "currency_name", title: "ارز" },
          { key: "d", title: "جمع بنام" },
          { key: "c", title: "جمع جمع" },
          { key: "currency", title: "مانده", value: (r: any) => num(r.d) - num(r.c) },
          { key: "usd_d", title: "بنام (USD)" },
          { key: "usd_c", title: "جمع (USD)" },
        ], data.trial);
      } else if (tab === "customers") {
        await (format === "csv" ? exportCsv : exportExcel)(`customer-balances-${stamp}`, [
          { key: "name", title: "مشتری" },
          { key: "usd", title: "مانده (USD)" },
        ], data.customerRows);
      } else if (tab === "currency" || tab === "grand") {
        await (format === "csv" ? exportCsv : exportExcel)(`${tab === "currency" ? "currency-balance" : "grand-balance"}-${stamp}`, [
          { key: "account", title: "شماره حساب" },
          { key: "name", title: "حساب" },
          { key: "currency_name", title: "ارز" },
          { key: "debit", title: "بنام" },
          { key: "credit", title: "بستانکار" },
          { key: "balance", title: "بیلانس" },
        ], data.accountRows);
      } else if (tab === "commission") {
        await (format === "csv" ? exportCsv : exportExcel)(`commissions-${stamp}`, [
          { key: "statement_date", title: "تاریخ" },
          { key: "module_name", title: "ماژول" },
          { key: "customer_name", title: "حساب" },
          { key: "description", title: "شرح" },
          { key: "debit", title: "بنام" },
          { key: "credit", title: "جمع" },
          { key: "currency_name", title: "ارز" },
        ], data.commissionRows);
      } else {
        const rows = tab === "profit"
          ? [
              { t: "عواید کمیشن", v: data.commissionUSD },
              { t: "مفاد / نقص تبادله", v: data.exPL },
              { t: "مصارف", v: -data.expenses },
              { t: "مالیه", v: -data.taxes },
              { t: "سود خالص", v: netProfitAfterTax },
            ]
          : [
              { t: "دارایی‌های ثابت", v: data.assets },
              { t: "طلب از مشتریان", v: data.recv },
              { t: "بدهی به مشتریان", v: -data.pay },
              { t: "قرض و بدهی‌ها", v: -data.liabilities },
              { t: "مالیه", v: -data.taxes },
              { t: "سرمایه", v: data.capital },
              { t: "سود انباشته", v: netProfit },
            ];
        await (format === "csv" ? exportCsv : exportExcel)(`${tab === "profit" ? "profit-loss" : "balance-sheet"}-${stamp}`, [
          { key: "t", title: "عنوان" },
          { key: "v", title: "مبلغ (USD)" },
        ], rows);
      }
      toast.push(format === "csv" ? "خروجی CSV ذخیره شد" : "خروجی Excel ذخیره شد");
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  const head = ({
    balance: ["ترازنامه عمومی", "ترازنامه، صورت حساب و کمیشن‌ها"],
    currency: ["ترازنامه اسعار", "بیلانس هر واحد پول"],
    grand: ["گرند بیلانس", "بیلانس کل و معادل دالری"],
    customers: ["بیلانس دالری", "موجودی مشتریان بر اساس دالر"],
    trial: ["تراز آزمایشی", "جمع بنام و جمع اقلام"],
    profit: ["صورت حساب سود و زیان", "عواید، مصارف و مفاد"],
    commission: ["گزارش کمیشن ها", "کمیشن حواله و تبادله"],
    branches: ["ترازنامه نمایندگی ها", "مانده هر نمایندگی به تفکیک ارز"],
    statement: ["ترازنامه جمع/بنام", "جمع و بنام هر حساب"],
    dollar: ["موجودی بر اساس دالر", "بیلانس مشتریان معادل دالر"],
    mashkok: ["گزارش معاملات مشکوک", "معاملات علامت‌گذاری‌شده"],
    hawala: ["استیتمنت حواله ها", "فهرست حواله‌های ارسالی و دریافتی"],
    daily: ["گزارش سرمایه به اساس روز نرخ", "مفاد و نقص روزانه تبادله"],
  } as Record<string, [string, string]>)[tab] || ["ترازنامه عمومی", "ترازنامه، صورت حساب و کمیشن‌ها"];

  return (
    <>
      <PageHead title={head[0]} desc={head[1]}
        actions={<><button className="btn" onClick={() => printPage()}><Printer size={15} /> چاپ</button><button className="btn" onClick={() => doExport("csv")} disabled={!data}><Download size={15} /> CSV</button><button className="btn" onClick={() => doExport("xls")} disabled={!data}><Download size={15} /> Excel</button></>} />

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="toolbar" style={{ borderRadius: 16 }}>
          <span style={{ fontSize: 11, color: "var(--muted)" }}>بازهٔ گزارش:</span>
          <DatePicker className="input" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 145 }} />
          <span style={{ color: "var(--muted-2)" }}>—</span>
          <DatePicker className="input" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 145 }} />
          <button className="btn btn-sm" onClick={() => { const [a, b] = monthRange(); setFrom(a); setTo(b); }}>ماه جاری</button>
          {(from || to) && <button className="btn btn-sm btn-ghost" onClick={() => { setFrom(""); setTo(""); }}>همه زمان‌ها</button>}
          <span style={{ marginRight: "auto", fontSize: 10.5, color: "var(--muted-2)" }}>تاریخ گزارش: {todayJalali()}</span>
        </div>
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        { id: "balance", label: "ترازنامه" },
        { id: "currency", label: "بیلانس اسعار" },
        { id: "grand", label: "گرند بیلانس" },
        { id: "customers", label: "بیلانس دالری" },
        { id: "trial", label: "تراز آزمایشی" },
        { id: "profit", label: "سود و زیان" },
        { id: "commission", label: "کمیشن‌ها" },
        { id: "statement", label: "ترازنامه جمع/بنام" },
        { id: "dollar", label: "موجودی بر اساس دالر" },
        { id: "branches", label: "ترازنامه نمایندگی ها" },
        { id: "mashkok", label: "معاملات مشکوک" },
        { id: "hawala", label: "استیتمنت حواله ها" },
        { id: "daily", label: "روز نرخ" },
      ]} />

      {loading ? <Loading text="در حال محاسبهٔ گزارش…" /> : data && (
        <>
          {(tab === "balance" || tab === "statement") && (
            <>
              <div className="grid grid-4" style={{ marginBottom: 16 }}>
                <div className="stat"><div className="label">دارایی‌ها</div><div className="value" dir="ltr">${fmt(data.assets)}</div><div className="foot">املاک و دارایی‌های ثابت</div></div>
                <div className="stat"><div className="label">طلب از مشتریان</div><div className="value" dir="ltr">${fmt(data.recv)}</div><div className="foot">حساب‌های بنام</div></div>
                <div className="stat"><div className="label">بدهی‌ها</div><div className="value" dir="ltr">${fmt(data.liabilities + data.pay)}</div><div className="foot">قرض + حساب‌های جمع</div></div>
                <div className="stat hero"><div className="label">سرمایه و اندوخته</div><div className="value" dir="ltr">${fmt(equity)}</div><div className="foot">سرمایه + سود − مالیه</div></div>
              </div>
              <div className="grid grid-2">
                <div className="card">
                  <div className="card-head"><h3>دارایی‌ها</h3></div>
                  <div className="table-wrap">
                    <table className="tbl">
                      <tbody>
                        <tr><td>دارایی‌های ثابت</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.assets)}</td></tr>
                        <tr><td>طلب از مشتریان (بنام)</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.recv)}</td></tr>
                        <tr><td>موجودی نقدی / صندوق</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(Math.max(0, data.pay - data.recv))}</td></tr>
                      </tbody>
                      <tfoot><tr><td>جمع دارایی‌ها</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.assets + data.recv + Math.max(0, data.pay - data.recv))}</td></tr></tfoot>
                    </table>
                  </div>
                </div>
                <div className="card">
                  <div className="card-head"><h3>بدهی و سرمایه</h3></div>
                  <div className="table-wrap">
                    <table className="tbl">
                      <tbody>
                        <tr><td>بدهی به مشتریان (جمع)</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.pay)}</td></tr>
                        <tr><td>قرض و بدهی‌ها</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.liabilities)}</td></tr>
                        <tr><td>مالیات</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.taxes)}</td></tr>
                        <tr><td>سرمایه</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.capital)}</td></tr>
                        <tr><td>سود انباشتهٔ دوره</td><td className="ltr" style={{ textAlign: "left", color: netProfit >= 0 ? "var(--green)" : "var(--red)" }}>${fmt(netProfit)}</td></tr>
                      </tbody>
                      <tfoot><tr><td>جمع بدهی و سرمایه</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.pay + data.liabilities + data.taxes + data.capital + netProfit)}</td></tr></tfoot>
                    </table>
                  </div>
                </div>
              </div>
              <div className="notice info" style={{ marginTop: 14 }}>
                <div>ترازنامه بر اساس قیدهای استیتمنت (debit/credit) و جدول‌های سرمایه، بدهی، دارایی و مالیات محاسبه می‌شود. ارزش‌ها با نرخ «نرخ دالر» اسعار به دالر تبدیل شده‌اند.</div>
              </div>
            </>
          )}

          {tab === "currency" && (() => {
            const cs = [...new Set(data.accountRows.map((r: any) => r.currency))];
            const active = ccy || String(data.accountRows.find((r: any) => r.currency_name === "USD")?.currency || cs[0] || "");
            const rows = data.accountRows.filter((r: any) => String(r.currency) === String(active));
            const symbol = rows[0]?.symbol || data.cmap.get(active)?.symbol || "";
            const d = rows.reduce((s: number, r: any) => s + r.debit, 0);
            const c = rows.reduce((s: number, r: any) => s + r.credit, 0);
            const safe = data.safeRows.filter((r: any) => String(r.currency) === String(active)).reduce((s: number, r: any) => s + r.balance, 0);
            return (
              <div className="card">
                <div className="card-head">
                  <h3>بیلانس اسعار — بدهکار / بستانکار</h3>
                  <div className="spacer" />
                  <select className="select" style={{ width: 150 }} value={active} onChange={(e) => setCcy(e.target.value)}>
                    {cs.map((u: any) => <option key={u} value={u}>{data.cmap.get(u)?.name || u}</option>)}
                  </select>
                </div>
                <div className="table-wrap">
                  <table className="tbl balance">
                    <thead><tr><th style={{ width: 55 }}>شماره</th><th>حساب</th><th className="ltr">جمع (بستانکار)</th><th className="ltr">بنام (بدهکار)</th><th className="ltr">بیلانس</th></tr></thead>
                    <tbody>
                      {rows.map((r: any, i: number) => (
                        <tr key={r.uid}>
                          <td>{i + 1}</td>
                          <td>{r.account} ({r.name})</td>
                          <td className="ltr money" style={{ color: "var(--green)" }}>{symbol} {fmt(r.credit, 2)}</td>
                          <td className="ltr money" style={{ color: "var(--red)" }}>{symbol} {fmt(r.debit, 2)}</td>
                          <td className="ltr money" style={{ color: r.balance >= 0 ? "#0e9f98" : "#f64e60" }}>{symbol} {fmt(r.balance, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr><td /><td>جمع</td><td className="ltr">{fmt(c, 2)}</td><td className="ltr">{fmt(d, 2)}</td><td className="ltr">{fmt(c - d, 2)}</td></tr>
                      <tr><td /><td>نقدهٔ صندوق</td><td /><td /><td className="ltr">{symbol} {fmt(safe, 2)}</td></tr>
                    </tfoot>
                  </table>
                  {!rows.length && <Empty title="مانده‌ای برای این ارز نیست" />}
                </div>
              </div>
            );
          })()}

          {tab === "grand" && (() => {
            const cs: any[] = [];
            for (const r of data.accountRows) if (!cs.find((x) => x.uid === r.currency)) cs.push({ uid: r.currency, name: r.currency_name, symbol: r.symbol });
            const totals = new Map<string, number>();
            for (const r of data.accountRows) totals.set(r.currency, (totals.get(r.currency) || 0) + r.balance);
            return (
              <div className="card">
                <div className="card-head"><h3>گرند بیلانس — ماندهٔ همهٔ حساب‌ها به تفکیک ارز</h3><div className="spacer" /><span className="chip gray">{data.grandRows.length} حساب</span></div>
                <div className="table-wrap">
                  <table className="tbl balance">
                    <thead><tr><th style={{ width: 55 }}>شماره</th><th>حساب</th>{cs.map((c) => <th key={c.uid} className="ltr">{c.name}</th>)}</tr></thead>
                    <tbody>
                      {data.grandRows.map((g: any, i: number) => (
                        <tr key={g.uid}>
                          <td>{i + 1}</td>
                          <td>{g.account} ({g.name})</td>
                          {cs.map((c) => <td key={c.uid} className="ltr money" style={{ color: (g.vals[c.uid] || 0) >= 0 ? "#0e9f98" : "#f64e60" }}>{g.vals[c.uid] ? fmt(g.vals[c.uid], 2) : "—"}</td>)}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr><td /><td>جمع بیلانس</td>{cs.map((c) => <td key={c.uid} className="ltr">{fmt(totals.get(c.uid) || 0, 2)}</td>)}</tr>
                      <tr><td /><td>جمع بنام (بدهکار)</td>{cs.map((c) => <td key={c.uid} className="ltr" style={{ color: "var(--red)" }}>{fmt(data.accountRows.filter((r: any) => r.currency === c.uid && r.balance < 0).reduce((s: number, r: any) => s - r.balance, 0), 2)}</td>)}</tr>
                      <tr><td /><td>جمع بستانکار</td>{cs.map((c) => <td key={c.uid} className="ltr" style={{ color: "var(--green)" }}>{fmt(data.accountRows.filter((r: any) => r.currency === c.uid && r.balance > 0).reduce((s: number, r: any) => s + r.balance, 0), 2)}</td>)}</tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            );
          })()}

          {tab === "trial" && (
            <div className="card">
              <div className="card-head"><h3>تراز آزمایشی به تفکیک ارز</h3><div className="spacer" /><span className="chip gold">{data.trial.length} ارز</span></div>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>ارز</th><th className="ltr">جمع بنام</th><th className="ltr">جمع جمع</th><th className="ltr">مانده</th><th className="ltr">بنام (USD)</th><th className="ltr">جمع (USD)</th><th className="ltr">تعداد قید</th></tr></thead>
                  <tbody>
                    {data.trial.map((r: any) => (
                      <tr key={r.currency}>
                        <td><b>{r.currency_name || r.currency}</b></td>
                        <td className="ltr">{fmt(r.d)}</td>
                        <td className="ltr">{fmt(r.c)}</td>
                        <td className="ltr money" style={{ color: r.d - r.c > 0 ? "#a4401f" : "var(--green)" }}>{fmt(Math.abs(r.d - r.c))}</td>
                        <td className="ltr">${fmt(r.usd_d)}</td>
                        <td className="ltr">${fmt(r.usd_c)}</td>
                        <td className="ltr">{Number(r.n).toLocaleString("fa-AF")}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr><td colSpan={4}>جمع کل (معادل دالر)</td><td className="ltr">${fmt(data.trial.reduce((s: number, r: any) => s + r.usd_d, 0))}</td><td className="ltr">${fmt(data.trial.reduce((s: number, r: any) => s + r.usd_c, 0))}</td><td /></tr></tfoot>
                </table>
              </div>
            </div>
          )}

          {(tab === "customers" || tab === "dollar") && (
            <div className="grid grid-2">
              <div className="card">
                <div className="card-head"><h3>بنام — طلب از مشتریان</h3><div className="spacer" /><span className="chip red">${fmt(data.recv)}</span></div>
                <div className="table-wrap">
                  <table className="tbl">
                    <thead><tr><th>مشتری</th><th className="ltr">مانده (USD)</th></tr></thead>
                    <tbody>
                      {data.customerRows.filter((r: any) => r.usd > 0.5).slice(0, 60).map((r: any) => (
                        <tr key={r.uid}><td>{r.name}</td><td className="ltr" style={{ color: "var(--red)" }}>${fmt(r.usd)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="card">
                <div className="card-head"><h3>جمع — قابل پرداخت</h3><div className="spacer" /><span className="chip green">${fmt(data.pay)}</span></div>
                <div className="table-wrap">
                  <table className="tbl">
                    <thead><tr><th>مشتری</th><th className="ltr">مانده (USD)</th></tr></thead>
                    <tbody>
                      {data.customerRows.filter((r: any) => r.usd < -0.5).slice(0, 60).map((r: any) => (
                        <tr key={r.uid}><td>{r.name}</td><td className="ltr" style={{ color: "var(--green)" }}>${fmt(Math.abs(r.usd))}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === "profit" && (
            <>
              <div className="grid grid-3" style={{ marginBottom: 16 }}>
                <div className="stat"><div className="label">عواید کمیشن</div><div className="value" dir="ltr">${fmt(data.commissionUSD)}</div><div className="foot">کمیشن حواله‌ها و انتقالات</div></div>
                <div className="stat"><div className="label">مصارف</div><div className="value" dir="ltr">${fmt(data.expenses)}</div><div className="foot">{data.counts.expenses} قید مصرف</div></div>
                <div className="stat hero"><div className="label">سود / زیان خالص</div><div className="value" dir="ltr" style={{ color: netProfitAfterTax >= 0 ? "#c7d2fe" : "#fca5a5" }}>${fmt(Math.abs(netProfitAfterTax))}</div><div className="foot">{netProfitAfterTax >= 0 ? "سود دوره" : "زیان دوره"}</div></div>
              </div>
              <div className="card">
                <div className="card-head"><h3>صورت سود و زیان</h3></div>
                <div className="table-wrap">
                  <table className="tbl">
                    <tbody>
                      <tr><td>عواید کمیشن</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(data.commissionUSD)}</td></tr>
                      <tr><td>مفاد / نقص تبادله</td><td className="ltr" style={{ textAlign: "left", color: data.exPL >= 0 ? "var(--green)" : "var(--red)" }}>${fmt(data.exPL)}</td></tr>
                      <tr><td>مصارف عملیاتی</td><td className="ltr" style={{ textAlign: "left", color: "var(--red)" }}>(${fmt(data.expenses)})</td></tr>
                      <tr><td>مالیات</td><td className="ltr" style={{ textAlign: "left", color: "var(--red)" }}>(${fmt(data.taxes)})</td></tr>
                    </tbody>
                    <tfoot><tr><td>سود خالص</td><td className="ltr" style={{ textAlign: "left" }}>${fmt(netProfitAfterTax)}</td></tr></tfoot>
                  </table>
                </div>
              </div>
            </>
          )}

          {tab === "commission" && (
            <div className="card">
              <div className="card-head"><h3>فهرست کمیشن‌ها</h3><div className="spacer" /><span className="chip gold">${fmt(data.commissionUSD)}</span></div>
              <div className="table-wrap">
                {data.commissionRows.length ? (
                  <table className="tbl">
                    <thead><tr><th>تاریخ</th><th>ماژول</th><th>حساب</th><th>شرح</th><th className="ltr">بنام</th><th className="ltr">جمع</th><th>ارز</th></tr></thead>
                    <tbody>
                      {data.commissionRows.map((r: any) => (
                        <tr key={r.id}>
                          <td><DateText value={r.statement_date} /></td>
                          <td><span className="chip blue">{r.module_name}</span></td>
                          <td style={{ fontSize: 11 }}>{r.customer_name}</td>
                          <td style={{ fontSize: 11, color: "var(--muted)" }}>{r.description || "—"}</td>
                          <td className="ltr">{num(r.debit) ? fmt(r.debit) : "—"}</td>
                          <td className="ltr" style={{ color: "var(--green)" }}>{num(r.credit) ? fmt(r.credit) : "—"}</td>
                          <td style={{ fontSize: 11 }}>{r.currency_name}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : <Empty title="کمیشنی ثبت نشده" />}
              </div>
            </div>
          )}

          {tab === "branches" && (
            <div className="card">
              <div className="card-head"><h3>ترازنامه نمایندگی ها</h3></div>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>نمایندگی</th><th>واحد پول</th><th className="ltr">بنام</th><th className="ltr">جمع</th><th className="ltr">بیلانس</th></tr></thead>
                  <tbody>
                    {data.branchRows.map((r: any, i: number) => (
                      <tr key={i}>
                        <td style={{ fontWeight: 700 }}>{r.branch}</td>
                        <td>{r.currency_name || data.cmap.get(String(r.currency))?.name || r.currency}</td>
                        <td className="ltr">{fmt(num(r.d))}</td>
                        <td className="ltr">{fmt(num(r.c))}</td>
                        <td className="ltr" style={{ color: num(r.d) - num(r.c) >= 0 ? "var(--green)" : "var(--red)" }}>{fmt(num(r.d) - num(r.c))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!data.branchRows.length && <Empty title="داده‌ای برای نمایندگی‌ها نیست" />}
              </div>
            </div>
          )}

          {tab === "mashkok" && (
            <div className="card">
              <div className="card-head"><h3>گزارش معاملات مشکوک</h3><div className="spacer" /><span className="chip red">{data.mashkokRows.length}</span></div>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>#</th><th>تاریخ</th><th>مشتری</th><th>ماژول</th><th>جزئیات</th><th className="ltr">بنام</th><th className="ltr">جمع</th></tr></thead>
                  <tbody>
                    {data.mashkokRows.map((r: any, i: number) => (
                      <tr key={r.id}>
                        <td>{i + 1}</td><td><DateText value={r.statement_date} /></td>
                        <td>{r.customer_name || r.customer}</td><td>{r.module_name}</td>
                        <td style={{ fontSize: 11 }}>{r.description || "—"}</td>
                        <td className="ltr">{fmt(num(r.debit))}</td><td className="ltr">{fmt(num(r.credit))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!data.mashkokRows.length && <Empty title="معاملهٔ مشکوکی ثبت نشده" />}
              </div>
            </div>
          )}

          {tab === "hawala" && (
            <div className="card">
              <div className="card-head"><h3>استیتمنت حواله ها</h3><div className="spacer" /><span className="chip gray">{data.hawalaRows.length}</span></div>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>#</th><th>تاریخ</th><th>نوعیت</th><th>حواله#</th><th>فرستنده</th><th>گیرنده</th><th>ولایت</th><th className="ltr">مبلغ</th><th className="ltr">نرخ</th><th className="ltr">مبلغ تبادله</th><th className="ltr">کمیشن</th><th>جزئیات</th></tr></thead>
                  <tbody>
                    {data.hawalaRows.map((r: any, i: number) => {
                      const sent = r.kind === "ارسالی";
                      return (
                        <tr key={`${r.kind}-${r.uid}`}>
                          <td>{i + 1}</td>
                          <td><DateText value={sent ? r.hawala_date : r.rec_hawala_date} /></td>
                          <td><span className={`chip ${sent ? "amber" : "blue"}`}>{r.kind}</span></td>
                          <td className="ltr">{sent ? r.hawala_num : r.rec_hawala_num}</td>
                          <td>{r.sender_name}</td><td>{r.reciever_name}</td><td>{r.province || "—"}</td>
                          <td className="ltr">{fmt(sent ? r.send_amount : r.send_amount)}</td>
                          <td className="ltr">{fmt(r.rate, 2)}</td>
                          <td className="ltr">{fmt(sent ? r.recieved_amount : r.rec_amount)}</td>
                          <td className="ltr">{fmt(sent ? r.credit_commission : r.credit_commission)}</td>
                          <td style={{ fontSize: 10.5 }}>{r.description || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!data.hawalaRows.length && <Empty title="حواله‌ای در این بازه نیست" />}
              </div>
            </div>
          )}

          {tab === "daily" && (
            <div className="card">
              <div className="card-head"><h3>گزارش سرمایه به اساس روز نرخ</h3></div>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>تاریخ</th><th className="ltr">تعداد تبادله</th><th className="ltr">مبلغ خرید</th><th className="ltr">مبلغ فروش</th><th className="ltr">مفاد / نقص</th></tr></thead>
                  <tbody>
                    {data.dailyRows.map((r: any) => (
                      <tr key={r.date}>
                        <td><DateText value={r.date} /></td><td className="ltr">{fmt(r.cnt)}</td>
                        <td className="ltr">${fmt(num(r.purchase))}</td><td className="ltr">${fmt(num(r.sale))}</td>
                        <td className="ltr" style={{ color: num(r.profit) >= 0 ? "var(--green)" : "var(--red)" }}>${fmt(num(r.profit))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!data.dailyRows.length && <Empty title="تبادله‌ای در این بازه نیست" />}
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
