// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  clearPageMemory, clearScrollMemory, readPageMemory, readScroll, saveScroll, usePageMemory,
} from "../src/lib/pageMemory";

type Api = { value: any; set: (v: any) => void };

function Probe({ api, k, initial, reset }: { api: { current: Api | null }; k: string; initial: any; reset?: boolean }) {
  const [value, set] = usePageMemory(k, initial, { reset });
  api.current = { value, set };
  return <span>{String(value)}</span>;
}

function mount(k: string, initial: any, reset?: boolean) {
  const api: { current: Api | null } = { current: null };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(<Probe api={api} k={k} initial={initial} reset={reset} />); });
  return { api, root, host };
}

beforeEach(() => {
  sessionStorage.clear();
});

it("مقدار ذخیره‌شدهٔ صفحه پس از unmount و mount دوباره برمی‌گردد", () => {
  const first = mount("journal.q", "");
  act(() => { first.api.current!.set("احمد"); });
  // مثل رفتن به صفحهٔ دیگر: unmount باید آخرین مقدار را فوراً flush کند.
  act(() => { first.root.unmount(); });
  expect(readPageMemory("journal.q", "")).toBe("احمد");

  const second = mount("journal.q", "");
  expect(second.api.current!.value).toBe("احمد");
  act(() => { second.root.unmount(); });
});

it("reset پارامتر URL را بر حافظه مقدم می‌کند", () => {
  const first = mount("sent-hawala.status", "");
  act(() => { first.api.current!.set("pending"); });
  act(() => { first.root.unmount(); });

  const second = mount("sent-hawala.status", "done", true);
  expect(second.api.current!.value).toBe("done");
  act(() => { second.root.unmount(); });
});

it("با عوض‌شدن کلید (پروندهٔ مشتری) حافظهٔ کلید جدید خوانده می‌شود", () => {
  sessionStorage.setItem("soltani.pageMemory.v1.customer-1.tab", JSON.stringify("hawala"));
  sessionStorage.setItem("soltani.pageMemory.v1.customer-2.tab", JSON.stringify("statement"));

  const api: { current: Api | null } = { current: null };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(<Probe api={api} k="customer-1.tab" initial="statement" />); });
  expect(api.current!.value).toBe("hawala");
  act(() => { root.render(<Probe api={api} k="customer-2.tab" initial="statement" />); });
  expect(api.current!.value).toBe("statement");
  act(() => { root.unmount(); });
});

it("پاک‌کردن حافظهٔ صفحه‌ها فقط کلیدهای همان حافظه را حذف می‌کند", () => {
  sessionStorage.setItem("soltani.pageMemory.v1.a", JSON.stringify(1));
  sessionStorage.setItem("soltani.pageMemory.v1.b", JSON.stringify(2));
  sessionStorage.setItem("soltani.columns.v2", "keep");
  clearPageMemory();
  expect(sessionStorage.getItem("soltani.pageMemory.v1.a")).toBeNull();
  expect(sessionStorage.getItem("soltani.pageMemory.v1.b")).toBeNull();
  expect(sessionStorage.getItem("soltani.columns.v2")).toBe("keep");
});


it("نوشتن‌های پشت‌سرهم را throttle می‌کند و آخرین مقدار را flush می‌کند", async () => {
  const key = "soltani.pageMemory.v1.throttle.q";
  const spy = vi.spyOn(Storage.prototype, "setItem");
  try {
    const view = mount("throttle.q", "");
    spy.mockClear();
    // ۲۰ تغییر سریع (مثل تایپ) نباید ۲۰ بار synchronous storage بنویسد.
    for (let i = 1; i <= 20; i += 1) {
      act(() => { view.api.current!.set(`متن ${i}`); });
    }
    expect(spy.mock.calls.filter(([k]) => k === key).length).toBe(0);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(spy.mock.calls.filter(([k]) => k === key).length).toBe(1);
    act(() => { view.root.unmount(); });
    expect(JSON.parse(sessionStorage.getItem(key) || '""')).toBe("متن 20");
  } finally {
    spy.mockRestore();
  }
});

it("حافظهٔ اسکرول هر مسیر جدا ذخیره و پاک می‌شود", () => {
  saveScroll("#/journal", 640);
  saveScroll("#/customers", 120);
  expect(readScroll("#/journal")).toBe(640);
  expect(readScroll("#/customers")).toBe(120);
  expect(readScroll("#/missing")).toBe(0);
  clearScrollMemory();
  expect(readScroll("#/journal")).toBe(0);
  expect(readScroll("#/customers")).toBe(0);
});
