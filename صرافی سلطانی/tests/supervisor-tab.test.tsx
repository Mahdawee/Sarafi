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

  it("getSnapshot پایدار است (شیء یکسان بین دو فراخوانی، بدون حلقهٔ بی‌نهایت)", () => {
    expect(getSupervisorStatus()).toBe(getSupervisorStatus());
  });
});
