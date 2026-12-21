// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AutoColumns } from "../src/components/AutoColumns";

const KEY = "soltani.autoColumns.v1";
let unmount: (() => void) | null = null;

function Table({ rows }: { rows: number }) {
  return (
    <div className="card">
      <div className="card-head"><span>جدول آزمایشی</span></div>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>A</th><th>B</th></tr></thead>
          <tbody>
            {Array.from({ length: rows }, (_, i) => (
              <tr key={i}><td>{i + 1}</td><td>ردیف {i + 1}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <AutoColumns />
    </div>
  );
}

function renderApp(rows: number) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(<Table rows={rows} />); });
  return {
    host,
    root,
    rerender: (next: number) => act(() => { root.render(<Table rows={next} />); }),
  };
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  document.body.innerHTML = "";
});

afterEach(() => {
  if (unmount) act(() => unmount!());
  unmount = null;
});

it("تنظیم ستون‌ها از بار اول اعمال می‌شود و بعد از تغییر ردیف‌ها هم می‌ماند", async () => {
  localStorage.setItem(KEY, JSON.stringify({ "/|A|B": { hidden: [1], widths: {} } }));
  const app = renderApp(2);
  unmount = () => app.root.unmount();

  const table = app.host.querySelector("table.tbl") as HTMLTableElement;
  expect(table).toBeTruthy();
  expect(table.rows[0].cells[1].classList.contains("row-hidden")).toBe(true);
  expect(table.rows[1].cells[1].classList.contains("row-hidden")).toBe(true);
  expect(app.host.querySelector(".auto-col-btn")).toBeTruthy();

  // افزودن ردیف جدید باید کلاس ستون پنهان را دوباره بگیرد.
  app.rerender(4);
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  expect(table.rows[3].cells[1].classList.contains("row-hidden")).toBe(true);
  expect(table.rows[3].cells[0].classList.contains("row-hidden")).toBe(false);
});
