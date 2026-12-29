// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BackgroundTasksProvider, useBackgroundTasks } from "../src/state/tasks";

type Ctx = ReturnType<typeof useBackgroundTasks>;

function Probe({ api }: { api: { current: Ctx | null } }) {
  const ctx = useBackgroundTasks();
  api.current = ctx;
  return <span>{ctx.tasks.map((task) => `${task.id}:${task.status}`).join(",")}</span>;
}

const mounted: Array<{ unmount: () => void }> = [];

function mountTasks() {
  const api: { current: Ctx | null } = { current: null };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(<BackgroundTasksProvider><Probe api={api} /></BackgroundTasksProvider>);
  });
  mounted.push({ unmount: () => act(() => root.unmount()) });
  return api;
}

afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
});

it("کار پس‌زمینه پیشرفت را ثبت می‌کند و نتیجه را برمی‌گرداند", async () => {
  const api = mountTasks();
  let result: any;
  await act(async () => {
    result = await api.current!.startTask({
      id: "backup-export-sql",
      title: "خروجی کامل SQL",
      run: async (report) => {
        report({ percent: 45, message: "نوشتن جدول‌ها…" });
        return "saved";
      },
    });
  });
  expect(result).toBe("saved");
  const task = api.current!.tasks.find((item) => item.id === "backup-export-sql")!;
  expect(task.status).toBe("done");
  expect(task.progress.percent).toBe(100);
  expect(task.result).toBe("saved");
});

it("خطای کار در نوار پس‌زمینه می‌ماند و promise را نمی‌شکند", async () => {
  const api = mountTasks();
  let result: any = "not-set";
  await act(async () => {
    result = await api.current!.startTask({
      id: "backup-import",
      title: "بازیابی بکاپ",
      run: async () => { throw new Error("فایل خراب است"); },
    });
  });
  expect(result).toBeUndefined();
  const task = api.current!.tasks.find((item) => item.id === "backup-import")!;
  expect(task.status).toBe("error");
  expect(task.error).toContain("خراب");
});

it("کار تکراری با همان شناسه دوباره اجرا نمی‌شود", async () => {
  const api = mountTasks();
  let runs = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await act(async () => {
    const one = api.current!.startTask({
      id: "backup-export-json",
      title: "خروجی JSON",
      run: async () => { runs += 1; await gate; return 1; },
    });
    const two = api.current!.startTask({
      id: "backup-export-json",
      title: "خروجی JSON",
      run: async () => { runs += 1; await gate; return 2; },
    });
    expect(two).toBe(one);
    release();
    expect(await one).toBe(1);
    expect(await two).toBe(1);
  });
  expect(runs).toBe(1);
  expect(api.current!.tasks).toHaveLength(1);
});

it("پاک‌کردن تمام‌شده‌ها کار در حال اجرا را نگه می‌دارد", async () => {
  const api = mountTasks();
  await act(async () => {
    await api.current!.startTask({ id: "done-task", title: "الف", run: async () => 1 });
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let running: Promise<any>;
  await act(async () => {
    running = api.current!.startTask({ id: "running-task", title: "ب", run: async () => { await gate; return 2; } });
  });
  act(() => { api.current!.clearFinished(); });
  expect(api.current!.tasks.map((task) => task.id)).toEqual(["running-task"]);
  await act(async () => { release(); await running; });
  act(() => { api.current!.dismiss("running-task"); });
  expect(api.current!.tasks).toHaveLength(0);
});

it("لغو کاربر کار لغوپذیر را با وضعیت «لغو شده» تمام می‌کند و خطا نیست", async () => {
  const api = mountTasks();
  let result: any = "not-set";
  const pending = api.current!.startTask({
    id: "backup-cancel-me",
    title: "خروجی JSON",
    cancellable: true,
    run: (_report, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        const err = new Error("aborted"); err.name = "AbortError"; reject(err);
      });
    }),
  }).then((value) => { result = value; });
  await act(async () => { await Promise.resolve(); });
  expect(api.current!.tasks.find((item) => item.id === "backup-cancel-me")!.cancellable).toBe(true);
  await act(async () => { api.current!.cancel("backup-cancel-me"); await pending; });
  expect(result).toBeUndefined();
  const task = api.current!.tasks.find((item) => item.id === "backup-cancel-me")!;
  expect(task.status).toBe("cancelled");
  expect(task.error).toBeUndefined();
});

it("کار غیرقابل‌لغو با cancel بسته نمی‌شود", async () => {
  const api = mountTasks();
  let finish!: (v: string) => void;
  const pending = api.current!.startTask({
    id: "backup-import-locked",
    title: "بازیابی بکاپ",
    run: () => new Promise<string>((resolve) => { finish = resolve; }),
  });
  await act(async () => { api.current!.cancel("backup-import-locked"); await Promise.resolve(); });
  expect(api.current!.tasks.find((item) => item.id === "backup-import-locked")!.status).toBe("running");
  await act(async () => { finish("ok"); await pending; });
  expect(api.current!.tasks.find((item) => item.id === "backup-import-locked")!.status).toBe("done");
});

it("کار می‌تواند در میانهٔ اجرا قابلیت لغو را خاموش کند (مرحلهٔ غیرقابل‌لغو)", async () => {
  const api = mountTasks();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let pending: Promise<any> | undefined;
  await act(async () => {
    pending = api.current!.startTask({
      id: "one-click-restore",
      title: "بازیابی بکاپ",
      cancellable: true,
      run: async (report) => {
        report({ percent: 10, message: "دانلود…", cancellable: true });
        report({ percent: 50, message: "ورود داده‌ها…", cancellable: false });
        await gate;
        return "ok";
      },
    });
  });
  const during = api.current!.tasks.find((item) => item.id === "one-click-restore")!;
  expect(during.status).toBe("running");
  expect(during.cancellable).toBe(false);
  await act(async () => { release(); });
  await act(async () => { await pending; });
  expect(api.current!.tasks.find((item) => item.id === "one-click-restore")!.status).toBe("done");
});
