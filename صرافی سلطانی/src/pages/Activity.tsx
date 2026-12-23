import { useRef, useState } from "react";
import { Clock3 } from "lucide-react";
import { useApp } from "../state/app";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all, scalar } from "../db/database";
import { searchSql } from "../lib/search";
import { DatePicker, DateText, Empty, Loading, PageHead, Pagination, SearchInput, SearchSelect } from "../components/ui";
import { ColumnHider, ColumnMenu, ExportTools, SortTh, useColumnVisibility, useSortable } from "../components/DataTools";

export default function Activity() {
  const { revision } = useApp();
  const [q, setQ] = usePageMemory("activity.q", "");
  const dq = useDebounced(q);
  const [module, setModule] = usePageMemory("activity.module", "");
  const [from, setFrom] = usePageMemory("activity.from", "");
  const [to, setTo] = usePageMemory("activity.to", "");
  const [page, setPage] = usePageMemory("activity.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["زمان", "ماژول", "عملیات", "شرح", "کاربر"];
  const cols = useColumnVisibility("activity");
  const { data, loading } = useAsync(async () => {
    const where = ["1=1"]; const p: any[] = [];
    if (dq) {
      const clause = searchSql(["activity", "module", "details", "user_name", "activity_time"], dq, p);
      if (clause) where.push(clause);
    }
    if (module) { where.push("module=?"); p.push(module); }
    if (from) { where.push("date(activity_time) >= ?"); p.push(from); }
    if (to) { where.push("date(activity_time) <= ?"); p.push(to); }
    const w = where.join(" AND ");
    const n = Number(await scalar<number>(`SELECT COUNT(*) FROM activity_alerts WHERE ${w}`, p) ?? 0);
    const rows = await all<any>(`SELECT * FROM activity_alerts WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...p, pageSize, (page - 1) * pageSize]);
    const modules = await all<any>(`SELECT module, COUNT(*) n FROM activity_alerts GROUP BY module ORDER BY n DESC`);
    return { rows, total: n, pages: Math.max(1, Math.ceil(n / pageSize)), modules };
  }, [dq, module, from, to, page, pageSize, revision]);
  const sorted = useSortable<any>(data?.rows || []);

  return (
    <>
      <PageHead title="فعالیت‌های سیستم" desc="گزارش کامل عملیات کاربران و تغییرات" />
      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="جستجو در شرح، کاربر یا عملیات…" style={{ flex: 1, minWidth: 220 }} />
          <SearchSelect value={module} onChange={(v) => { setModule(v); setPage(1); }} allowEmpty emptyLabel="همه ماژول‌ها"
            options={(data?.modules || []).map((m: any) => ({ value: m.module, label: m.module || "—", sub: String(m.n) }))} />
          <DatePicker className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} style={{ width: 135 }} title="از تاریخ" />
          <DatePicker className="input" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} style={{ width: 135 }} title="تا تاریخ" />
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <ExportTools scopeRef={tableScope} filename="activity" title="فعالیت‌های سیستم" />
        </div>
        {loading ? <Loading /> : (
          <div className="table-wrap" ref={tableScope}><ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            {data?.rows.length ? (
              <table className="tbl">
                <thead><tr>
                    <SortTh label="زمان" col="activity_time" sort={sorted.sort} onSort={sorted.toggle} />
                    <SortTh label="ماژول" col="module" sort={sorted.sort} onSort={sorted.toggle} />
                    <SortTh label="عملیات" col="activity" sort={sorted.sort} onSort={sorted.toggle} />
                    <SortTh label="شرح" col="details" sort={sorted.sort} onSort={sorted.toggle} />
                    <SortTh label="کاربر" col="user_name" sort={sorted.sort} onSort={sorted.toggle} />
                  </tr></thead>
                <tbody>
                  {sorted.rows.map((a) => (
                    <tr key={a.id}>
                      <td><DateText value={a.activity_time} withTime /></td>
                      <td><span className="chip gray">{a.module || "—"}</span></td>
                      <td><span className="chip blue">{a.activity || "—"}</span></td>
                      <td style={{ fontSize: 11, maxWidth: 420 }}>{a.details || "—"}</td>
                      <td style={{ fontSize: 11 }}>{a.user_name || "سیستم"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <Empty title="فعالیتی ثبت نشده" />}
          </div>
        )}
        {data && data.total > 0 && <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="فعالیت" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />}
      </div>
    </>
  );
}
