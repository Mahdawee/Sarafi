// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SupervisorTab } from "../src/components/SupervisorSettings";
import { BackgroundTasksProvider } from "../src/state/tasks";
import { getSupervisorStatus } from "../src/lib/supervisorPublisher";

const mounted: Array<() => void> = [];
function mount(el: JSX.Element) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  // در برنامه، BackgroundTasksProvider در ریشه است؛ تست هم همان ساختار را دارد.
  act(() => root.render(<BackgroundTasksProvider>{el}</BackgroundTasksProvider>));
  mounted.push(() => act(() => root.unmount()));
  return host;
}

describe("تب سایت ناظران در تنظیمات (دسکتاپ)", () => {
  beforeEach(() => {
    (window as any).__TAURI_INTERNALS__ = {};
    localStorage.clear();
  });
  afterEach(() => {
    while (mounted.length) mounted.pop()!();
    delete (window as any).__TAURI_INTERNALS__;
  });

  it("بدون خطا رندر می‌شود و صفحه خالی نیست", () => {
    const host = mount(<SupervisorTab />);
    expect(host.textContent).toContain("وضعیت");
    expect(host.textContent).toContain("پوشهٔ سایت");
    expect(host.textContent).toContain("رمز ناظر");
    expect(host.textContent).toContain("همگام‌سازی همین حالا");
  });

  it("دو بخش جدا برای GitHub Pages و Cloudflare با دکمه‌های جمع‌کردن دارد", () => {
    const host = mount(<SupervisorTab />);
    const heads = [...host.querySelectorAll("button.sup-head")];
    expect(heads.map((b) => b.getAttribute("aria-expanded"))).toEqual(["true", "true"]);
    expect(host.textContent).toContain("GitHub Pages");
    expect(host.textContent).toContain("Cloudflare Worker");
    expect(host.textContent).toContain("انتشار همین حالا");
    const toggles = [...host.querySelectorAll('input[role="switch"]')];
    // ارسال خودکار محلی + GitHub (فعال، خودکار) + Cloudflare (فعال، خودکار)
    expect(toggles.length).toBe(5);
  });

  it("جمع‌کردن یک بخش آن را بسته می‌کند و وضعیت ذخیره می‌شود", () => {
    const host = mount(<SupervisorTab />);
    const head = host.querySelector("button.sup-head") as HTMLButtonElement;
    act(() => head.click());
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(JSON.parse(localStorage.getItem("sarafi.supervisor.sections.v1") || "{}").github).toBe(false);
  });

  it("getSnapshot پایدار است (شیء یکسان بین دو فراخوانی، بدون حلقهٔ بی‌نهایت)", () => {
    expect(getSupervisorStatus()).toBe(getSupervisorStatus());
  });
});
