// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { CustomerPicker } from "../src/components/ui";
import { hawalaRepCustomers, isHawalaRepCustomer } from "../src/lib/hawala";

const customers = Array.from({ length: 120 }, (_, i) => ({
  uid: `c${i + 1}`,
  account: String(1000 + i + 1),
  firstname: `مشتری ${i + 1}`,
  lastname: "آزمایشی",
  name_full: `مشتری ${i + 1} آزمایشی`,
  type_label: "مشتری",
}));

const mounted: Array<() => void> = [];

function mount(allowEmpty = false) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  function Harness() {
    const [value, setValue] = useState("");
    return (
      <>
        <CustomerPicker customers={customers} value={value} onChange={(uid) => setValue(uid)} allowEmpty={allowEmpty} />
        <span data-testid="selected">{value}</span>
      </>
    );
  }
  act(() => { root.render(<Harness />); });
  mounted.push(() => act(() => root.unmount()));
  return {
    input: () => host.querySelector(".customer-picker input") as HTMLInputElement,
    panel: () => document.querySelector(".drop-panel") as HTMLElement | null,
    selected: () => (host.querySelector('[data-testid="selected"]') as HTMLElement).textContent,
  };
}

function open(input: HTMLInputElement) {
  // فوکوس برای بازکردن است؛ کلیک هم مسیر کاربر واقعی را شبیه‌سازی می‌کند
  // (کاربر بعد از انتخاب، دوباره روی همان جعبه کلیک می‌کند).
  act(() => { input.focus(); input.click(); });
}

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = "";
});

it("فهرست مشتریان با دکمهٔ نمایش همه کامل می‌شود و پیام گمراه‌کننده ندارد", () => {
  const ui = mount();
  open(ui.input());
  expect(ui.panel()).toBeTruthy();
  expect(document.body.textContent || "").not.toContain("جستجو را دقیق‌تر");
  // در انتخاب‌گر حواله (allowEmpty=false) گزینهٔ «بدون حساب / نقد» نباید باشد.
  expect(document.body.textContent || "").not.toContain("بدون حساب");
  expect(ui.panel()!.querySelectorAll(".drop-row").length).toBe(60);

  const more = ui.panel()!.querySelector(".drop-more-btn") as HTMLButtonElement;
  expect(more.textContent || "").toContain("نمایش همه");
  act(() => { more.click(); });
  expect(ui.panel()!.querySelectorAll(".drop-row").length).toBe(120);
});

it("کلیک روی ردیف، انتخاب را عوض می‌کند و نیازی به پاک‌کردن متن نیست", () => {
  const ui = mount();
  open(ui.input());
  const rows = ui.panel()!.querySelectorAll(".drop-row");
  act(() => { (rows[0] as HTMLElement).click(); });
  expect(ui.selected()).toBe("c1");
  expect(ui.input().value).toContain("مشتری 1");

  open(ui.input());
  expect(ui.panel()!.querySelectorAll(".drop-row").length).toBe(60);
  const next = ui.panel()!.querySelectorAll(".drop-row");
  act(() => { (next[1] as HTMLElement).click(); });
  expect(ui.selected()).toBe("c2");
  expect(ui.input().value).toContain("مشتری 2");
});

it("ظاهر جعبهٔ انتخاب، chevron و حالت باز/غیرفعال را نشان می‌دهد", () => {
  const ui = mount();
  const wrap = ui.input().closest(".select-wrap")!;
  expect(wrap.querySelector(".select-chev")).toBeTruthy();
  expect(wrap.className).not.toContain("is-open");
  open(ui.input());
  expect(wrap.className).toContain("is-open");
});

it("انتخاب‌گر حواله فقط نمایندگی‌ها را پیشنهاد می‌کند و حساب قدیمی را حفظ می‌کند", () => {
  const rows = [
    { uid: "b", type: "branch" },
    { uid: "r", type: "rep" },
    { uid: "c", type: "customer" },
    { uid: "k", type: "bank" },
  ];
  expect(rows.filter(isHawalaRepCustomer).map((c) => c.uid)).toEqual(["b", "r"]);
  expect(hawalaRepCustomers(rows).map((c) => c.uid)).toEqual(["b", "r"]);
  expect(hawalaRepCustomers(rows, "b").map((c) => c.uid)).toEqual(["b", "r"]);
  // حوالهٔ قدیمی که طرفش نمایندگی نیست، در ویرایش باید همچنان قابل نمایش باشد.
  expect(hawalaRepCustomers(rows, "c").map((c) => c.uid)).toEqual(["c", "b", "r"]);
  const company = { uid: "co", type: "customer", name_full: "حساب شرکت" };
  expect(hawalaRepCustomers(rows, "", [company]).map((c) => c.uid)).toEqual(["b", "r", "co"]);
  expect(hawalaRepCustomers(rows, "b", [company]).map((c) => c.uid)).toEqual(["b", "r", "co"]);
});

it("گزینهٔ بدون حساب فقط وقتی allowEmpty باشد نمایش داده می‌شود", () => {
  const ui = mount(true);
  open(ui.input());
  expect(document.body.textContent || "").toContain("بدون حساب");
});
