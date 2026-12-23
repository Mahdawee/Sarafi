import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useApp } from "../state/app";
import { t } from "../i18n/runtime";
import { useAsync } from "../lib/hooks";
import { dashboardData } from "../db/queries";
import { ErrorBox, Loading } from "../components/ui";
import { fmt, faDigits } from "../lib/format";
import { formatCalendarDate } from "../lib/jalali";

export default function Dashboard() {
  const { user, revision, currencies, branchName } = useApp();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useAsync(() => dashboardData(), [revision]);

  const ccy = useMemo(() => {
    const m = new Map<string, any>();
    currencies.forEach((c: any) => m.set(c.uid, c));
    (data?.byCur ?? []).forEach((r: any) => m.set(r.uid, { ...(m.get(r.uid) || {}), ...r }));
    return m;
  }, [currencies, data]);

  const rows = (data?.byCur ?? []).slice(0, 9);
  const totalUsd = (data?.byCur ?? []).reduce((s: number, r: any) => s + r.usd, 0);
  const debt = (data?.byCur ?? []).reduce((s: number, r: any) => s + Math.max(0, r.net), 0);
  const credit = (data?.byCur ?? []).reduce((s: number, r: any) => s + Math.max(0, -r.net), 0);

  // موجودی تا امروز و گردش روزانه از موتور نقدی روزنامچه می‌آید؛
  // ماندهٔ مشتریان (byCur) قرض/طلب است، نه پول نقد صندوق.
  const cashRows = currencies;
  const cashStock = useMemo(
    () => new Map<string, number>((data?.cashStock ?? []).map((r: any) => [r.currency, r.net])),
    [data]
  );
  const cashToday = useMemo(
    () => new Map<string, number>((data?.cashToday ?? []).map((r: any) => [r.currency, r.net])),
    [data]
  );
  const cashYesterday = useMemo(
    () => new Map<string, number>((data?.cashYesterday ?? []).map((r: any) => [r.currency, r.net])),
    [data]
  );
  const cashDiff = useMemo(() => {
    const m = new Map<string, number>();
    for (const uid of new Set([...cashToday.keys(), ...cashYesterday.keys()])) {
      m.set(uid, (cashToday.get(uid) || 0) - (cashYesterday.get(uid) || 0));
    }
    return m;
  }, [cashToday, cashYesterday]);

  function lines(
    pick: (r: any) => number,
    symbol = true,
    skipUsd = false,
    source = rows,
    showZero = false
  ) {
    return source.map((r: any) => {
      const c: any = ccy.get(r.uid);
      if (skipUsd && (c?.name === "دالر" || c?.symbol === "$" || String(c?.code || "").toUpperCase() === "USD")) return null;
      const raw = pick(r);
      // منفی‌صفر و باقی‌مانده‌های ممیز شناور در موبایل «-۰» نشان داده می‌شدند.
      const v = Object.is(raw, -0) || Math.abs(raw) < 0.005 ? 0 : raw;
      return (
        <div className={`ms-dash-line${v === 0 && !showZero ? " is-zero" : ""}${showZero ? " cash-line" : ""}`} key={r.uid}>
          <span>{fmt(v, 0)}</span>
          {symbol && <small>{ccy.get(r.uid)?.symbol || r.symbol || ""}</small>}
        </div>
      );
    });
  }

  function cashLines(vals: Map<string, number>) {
    // صفرها در کارت نقد پنهان نمی‌شوند؛ «همهٔ ارزها» یعنی همان ارزهایی که
    // در تنظیمات وجود دارند، حتی وقتی گردش امروزشان صفر است.
    return lines((r) => vals.get(r.uid) || 0, true, false, cashRows, true);
  }

  return (
    <>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data && <Loading text="در حال محاسبهٔ آمار…" />}
      {data && (
        <div className="ms-dashboard">
          <div className="ms-dash-row4">
            <div className="card card-custom ms-dash-card">
              <div className="card-body">
                <div className="ms-dash-stack">
                  <a className="ms-dash-title">دخل/کیش</a>
                  {lines((r) => cashStock.get(r.uid) || 0, true, false, cashRows, true)}
                </div>
              </div>
            </div>
            <div className="card card-custom ms-dash-card">
              <div className="card-body">
                <div className="ms-dash-stack">
                  <a className="ms-dash-title">توتل قرض بر مردم</a>
                  <div className="ms-dash-line red"><span>{fmt(debt, 0)}</span><small>دالر</small></div>
                  {lines((r) => Math.max(0, r.net), true, true)}
                </div>
              </div>
            </div>
            <div className="card card-custom ms-dash-card">
              <div className="card-body">
                <div className="ms-dash-stack">
                  <a className="ms-dash-title">توتل طلب مردم</a>
                  <div className="ms-dash-line green"><span>{fmt(credit, 0)}</span><small>دالر</small></div>
                  {lines((r) => Math.max(0, -r.net), true, true)}
                </div>
              </div>
            </div>
            <div className="card card-custom ms-dash-card">
              <div className="card-body">
                <div className="ms-dash-stack">
                  <a className="ms-dash-title">حواله های نا اجراٰ</a>
                  <div className="ms-dash-line"><span>{faDigits(data.pendingRec)}</span><small>حواله</small></div>
                  {lines(() => 0)}
                </div>
              </div>
            </div>
          </div>

          <div className="ms-dash-row-main">
            <div className="card card-custom ms-dash-sheet">
              <div className="card-body">
                <h3 className="ms-sheet-title">موجودی حساب ها</h3>
                <div className="table-wrap">
                  <table className="tbl ms-sheet-tbl">
                    <thead>
                      <tr>
                        <th>جمع</th><th>منبع</th><th>مبلغ</th><th>مبلغ به دالر</th><th>نرخ</th>
                        <th>بنام</th><th>منبع</th><th>مبلغ</th><th>مبلغ به دالر</th><th>نرخ</th>
                        <th>بلانس</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r: any) => {
                        const c = ccy.get(r.uid);
                        return (
                          <tr key={r.uid}>
                            <td className="ms-sheet-ccy">{c?.name || r.name}</td>
                            <td>مشتریان</td>
                            <td className="ltr">{fmt(-r.net, 0)}</td>
                            <td className="ltr">{fmt(-r.usd, 0)}</td>
                            <td className="ltr">{fmt(r.rate, 2)}</td>
                            <td>مشتریان</td>
                            <td className="ltr">{fmt(r.net, 0)}</td>
                            <td className="ltr">{fmt(r.usd, 0)}</td>
                            <td className="ltr">{fmt(r.rate, 2)}</td>
                            <td className={`ltr ${r.usd >= 0 ? "green" : "red"}`}>{fmt(r.usd, 0)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td>مجموع جمع</td><td colSpan={3} className="ltr">{fmt(credit, 0)}</td>
                        <td colSpan={4}>مجموع بنام</td><td colSpan={2} className="ltr">{fmt(debt, 0)}</td>
                        <td className="ltr">{fmt(totalUsd, 0)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <div className="ms-sheet-profit"><span>مفاد خالص</span><b>{fmt(totalUsd, 0)} دالر</b></div>
              </div>
            </div>

            <div className="card card-custom ms-dash-activities">
              <div className="card-head">
                <h3>فعالیت ها</h3>
                <select className="select" style={{ width: 100, height: 30 }} defaultValue="All">
                  <option value="All">همه</option><option>روزنامچه</option><option>مبادله</option>
                  <option>ارسال حواله</option><option>دریافت حواله</option><option>معاملات</option>
                  <option>مصارف</option><option>چک ها</option>
                </select>
              </div>
              <div className="ms-activity-list">
                {(data.activity ?? []).slice(0, 10).map((a: any, i: number) => (
                  <div className="ms-activity" key={a.id || i}>
                    <div className="ms-activity-head">
                      <span className={`ms-dot ${String(a.type || "").toLowerCase().includes("rec") ? "green" : "blue"}`} />
                      <b>{a.title || a.description || t("فعالیت")}</b>
                    </div>
                    <div className="ms-activity-meta">{a.created_at ? formatCalendarDate(a.created_at, { withTime: true }) : ""} · {a.user_name || user?.name || ""}</div>
                  </div>
                ))}
                {!(data.activity ?? []).length && <div className="ms-activity-empty">هنوز فعالیتی ثبت نشده است.</div>}
              </div>
            </div>
          </div>

          <div className="ms-dash-row-bottom">
            <div className="ms-dash-cash3">
              <div className="card card-custom ms-dash-card">
                <div className="card-body"><div className="ms-dash-stack">
                  <a className="ms-dash-title">دخل دیروز</a>
                  {cashLines(cashYesterday)}
                </div></div>
              </div>
              <div className="card card-custom ms-dash-card">
                <div className="card-body"><div className="ms-dash-stack">
                  <a className="ms-dash-title">دخل امروز</a>
                  {cashLines(cashToday)}
                </div></div>
              </div>
              <div className="card card-custom ms-dash-card">
                <div className="card-body"><div className="ms-dash-stack">
                  <a className="ms-dash-title">تفاوت دیروز و امروز</a>
                  {cashLines(cashDiff)}
                </div></div>
              </div>
            </div>
            <div className="card card-custom ms-dash-quick">
              <div className="card-head"><h3>دسترسی سریع</h3></div>
              <div className="card-body ms-quick-grid">
                <button className="btn" onClick={() => navigate("/journal?new=1")}>جمع /بنام</button>
                <button className="btn" onClick={() => navigate("/exchange?new=1")}>تبادله</button>
                <button className="btn" onClick={() => navigate("/transactions?new=1")}>انتقالات</button>
                <button className="btn" onClick={() => navigate("/sent?new=1")}>ارسال حواله</button>
                <button className="btn" onClick={() => navigate("/received?new=1")}>دریافت حواله</button>
                <button className="btn" onClick={() => navigate("/customers/new")}>مشتری جدید</button>
              </div>
              <div className="ms-dash-branch">{branchName} · {user?.name}</div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
