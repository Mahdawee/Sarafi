import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";
import { t, useI18n } from "../i18n/runtime";

/** cancellable اختیاری است: کارهایی که وسط راه وارد مرحلهٔ غیرقابل‌لغو می‌شوند، آن را false می‌کنند. */
export type TaskProgress = { percent: number; message: string; cancellable?: boolean };
export type TaskStatus = "running" | "done" | "error" | "cancelled";

export interface BackgroundTask<T = any> {
  id: string;
  title: string;
  status: TaskStatus;
  progress: TaskProgress;
  result?: T;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  /** اگر true باشد، کاربر می‌تواند کار را در حال اجرا لغو کند. */
  cancellable?: boolean;
}

type ReportProgress = (progress: TaskProgress) => void;
export type StartTaskOptions<T> = {
  id: string;
  title: string;
  /** کارهایی که نوشتن نیمه‌کاره خطرناک است (مثل وارد کردن بکاپ) لغو نمی‌شوند. */
  cancellable?: boolean;
  run: (report: ReportProgress, signal: AbortSignal) => Promise<T>;
};

type TasksContextValue = {
  tasks: BackgroundTask[];
  startTask: <T>(options: StartTaskOptions<T>) => Promise<T | undefined>;
  dismiss: (id: string) => void;
  clearFinished: () => void;
  cancel: (id: string) => void;
};

const TasksContext = createContext<TasksContextValue | null>(null);

/**
 * کارهای طولانی (بازیابی/خروجی بکاپ و هر عملیات سنگین دیگر) اینجا زندگی
 * می‌کنند، نه داخل صفحه. صفحه می‌تواند unmount شود ولی Promise و پیشرفت
 * کار در ریشهٔ برنامه باقی می‌ماند و در نوار پایین دیده می‌شود.
 */
export function BackgroundTasksProvider({ children }: { children: ReactNode }) {
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  const running = useRef(new Map<string, Promise<any>>());
  const controllers = useRef(new Map<string, AbortController>());

  const patch = useCallback((id: string, next: Partial<BackgroundTask>) => {
    setTasks((prev) => prev.map((task) => (task.id === id ? { ...task, ...next } : task)));
  }, []);

  const dismiss = useCallback((id: string) => {
    setTasks((prev) => prev.filter((task) => task.id !== id));
  }, []);

  const clearFinished = useCallback(() => {
    setTasks((prev) => prev.filter((task) => task.status === "running"));
  }, []);

  const cancel = useCallback((id: string) => {
    controllers.current.get(id)?.abort();
  }, []);

  const startTask = useCallback(<T,>(options: StartTaskOptions<T>): Promise<T | undefined> => {
    const existing = running.current.get(options.id);
    if (existing) return existing as Promise<T | undefined>;

    const controller = new AbortController();
    controllers.current.set(options.id, controller);
    const promise = (async (): Promise<T | undefined> => {
      setTasks((prev) => [
        ...prev.filter((task) => task.id !== options.id),
        {
          id: options.id, title: options.title, status: "running", cancellable: !!options.cancellable,
          progress: { percent: 0, message: t("در حال شروع…") }, startedAt: Date.now(),
        },
      ]);
      try {
        const result = await options.run(
          (progress) => patch(options.id, {
            progress,
            ...(progress.cancellable === undefined ? {} : { cancellable: progress.cancellable }),
          }),
          controller.signal,
        );
        patch(options.id, {
          status: "done", result, finishedAt: Date.now(),
          progress: { percent: 100, message: t("تکمیل شد") },
        });
        return result;
      } catch (error: any) {
        if (controller.signal.aborted || error?.name === "AbortError") {
          // لغو کاربر: فایل ناقص توسط خود کار پاک/دور ریخته می‌شود؛ خطا نیست.
          patch(options.id, { status: "cancelled", finishedAt: Date.now(), progress: { percent: 0, message: t("لغو شد") } });
          return undefined;
        }
        patch(options.id, {
          status: "error", error: String(error?.message || error), finishedAt: Date.now(),
        });
        return undefined;
      } finally {
        running.current.delete(options.id);
        controllers.current.delete(options.id);
      }
    })();

    running.current.set(options.id, promise);
    return promise;
  }, [patch]);

  const value = useMemo(() => ({ tasks, startTask, dismiss, clearFinished, cancel }), [tasks, startTask, dismiss, clearFinished, cancel]);

  return (
    <TasksContext.Provider value={value}>
      {children}
      <TaskDock />
    </TasksContext.Provider>
  );
}

export function useBackgroundTasks(): TasksContextValue {
  const ctx = useContext(TasksContext);
  if (!ctx) throw new Error("useBackgroundTasks must be used inside BackgroundTasksProvider");
  return ctx;
}

function TaskDock() {
  const { tasks, dismiss, clearFinished, cancel } = useContext(TasksContext)!;
  // برای ترجمهٔ فوری برچسب‌ها هنگام تغییر زبان، به زبان جاری مشترک می‌شویم.
  const { lang } = useI18n();
  if (!tasks.length) return null;
  const runningCount = tasks.filter((task) => task.status === "running").length;

  return (
    <div className="task-dock" role="status" aria-live="polite" data-lang={lang}>
      <div className="task-dock-head">
        <span>{runningCount ? `${runningCount} ${t("کار در پس‌زمینه")}` : t("کارهای پس‌زمینه")}</span>
        {tasks.some((task) => task.status !== "running") && (
          <button type="button" onClick={clearFinished} title={t("پاک کردن تمام‌شده‌ها")}>×</button>
        )}
      </div>
      {tasks.map((task) => (
        <div key={task.id} className={`task-card ${task.status}`}>
          <div className="task-card-icon">
            {task.status === "running" ? <Loader2 className="spin" size={16} />
              : task.status === "done" ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          </div>
          <div className="task-card-main">
            <div className="task-card-title">
              <b>{task.title}</b>
              <span>{task.status === "running" ? t("در حال اجرا") : task.status === "done" ? t("تکمیل شد") : task.status === "cancelled" ? t("لغو شد") : t("خطا")}</span>
            </div>
            <div className="task-card-msg">
              {task.status === "error" ? task.error : task.progress.message}
            </div>
            {task.status === "running" && (
              <div className="task-progress"><i style={{ width: `${Math.max(2, Math.min(100, task.progress.percent))}%` }} /></div>
            )}
          </div>
          {task.status === "running" && task.cancellable && (
            <button type="button" className="task-cancel" onClick={() => cancel(task.id)}>{t("لغو")}</button>
          )}
          {task.status !== "running" && (
            <button type="button" className="task-close" onClick={() => dismiss(task.id)} title={t("بستن")}>
              <X size={13} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
