import { useEffect, useMemo, useState } from "react";
import {
  ShieldCheck, KeyRound, Database, CheckCircle2, Cloud, FolderOpen, RefreshCw,
  AlertTriangle, Loader2, Eye, EyeOff, Merge, Replace, LogIn,
} from "lucide-react";
import { BACKUP_MIN_PASSPHRASE } from "../lib/backupCrypto";
import { listDriveBackups, ensureBackupFolder, isDriveConnected, type DriveBackupFile } from "../lib/driveSync";
import { getFullBackupConfig } from "../lib/fullBackup";
import {
  runOneClickRestore, validateRestoreRequest, RESTORE_CONFIRM_WORD,
  type RestoreMode, type RestoreOutcome, type RestoreProgress, type RestoreRequest, type RestoreSource,
} from "../lib/oneClickRestore";
import { clearSession } from "../state/session";
import { useBackgroundTasks } from "../state/tasks";
import { t } from "../i18n/runtime";
import { isTauri } from "../db/database";

const STAGES = [
  { n: 1, label: "بررسی رمز و فایل", icon: KeyRound },
  { n: 2, label: "بکاپ امنیتی", icon: ShieldCheck },
  { n: 3, label: "وارد کردن داده‌ها", icon: Database },
  { n: 4, label: "پایان", icon: CheckCircle2 },
] as const;

const TABLE_LABELS: Record<string, string> = {
  customers: "مشتری‌ها",
  currencies: "ارزها",
  journal: "دفتر روزنامچه",
  statement: "صورت‌حساب",
  transactions: "تراکنش‌ها",
  sent_hawala: "حواله‌های ارسالی",
  recieved_hawala: "حواله‌های دریافتی",
  exchange: "تبدیل ارز",
  cheques: "چک‌ها",
  expenses: "هزینه‌ها",
};

function fmtBytes(n: number): string {
  if (!n) return "—";
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * بازیابی یک‌کلیکی: از Drive یا فایل محلی، با بکاپ امنیتی خودکار و تأیید صریح برای جایگزینی.
 */
export function OneClickRestore() {
  const [source, setSource] = useState<"drive" | "local">("drive");
  const [driveOn, setDriveOn] = useState(false);
  const [driveFiles, setDriveFiles] = useState<DriveBackupFile[] | null>(null);
  const [loadingDrive, setLoadingDrive] = useState(false);
  const [selectedDrive, setSelectedDrive] = useState<DriveBackupFile | null>(null);
  const [localPath, setLocalPath] = useState("");
  const [pass, setPass] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [mode, setMode] = useState<RestoreMode>("merge");
  const [confirmText, setConfirmText] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<RestoreProgress | null>(null);
  const { startTask } = useBackgroundTasks();
  const [outcome, setOutcome] = useState<RestoreOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const folder = getFullBackupConfig().folder;

  useEffect(() => {
    let alive = true;
    void isDriveConnected().then((c) => { if (alive) setDriveOn(c); });
    return () => { alive = false; };
  }, []);

  const currentSource: RestoreSource | null = useMemo(() => {
    if (source === "drive") return selectedDrive ? { kind: "drive", fileId: selectedDrive.id, name: selectedDrive.name } : null;
    return localPath ? { kind: "local", path: localPath, label: localPath } : null;
  }, [source, selectedDrive, localPath]);

  const request: RestoreRequest | null = currentSource
    ? { source: currentSource, passphrase: pass, mode, confirmText }
    : null;
  const problem = request ? validateRestoreRequest(request, folder) : "منبع بکاپ را انتخاب کنید.";
  const canStart = !running && !problem;

  async function loadDrive() {
    setLoadingDrive(true); setError(null);
    try {
      const id = await ensureBackupFolder();
      setDriveFiles(await listDriveBackups(id));
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setLoadingDrive(false);
    }
  }

  async function pickLocal() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const f = await open({ multiple: false, filters: [{ name: "بکاپ رمزشده", extensions: ["sbk"] }] });
    if (typeof f === "string") setLocalPath(f);
  }

  async function start() {
    if (!request || problem) return;
    setRunning(true); setError(null); setOutcome(null);
    setProgress({ step: 1, message: "شروع…", percent: 1 });
    try {
      // اجرا در پس‌زمینه؛ تا قبل از ورود داده‌ها قابل لغو است (در runOneClickRestore توضیح داده شده).
      const res = await startTask({
        id: "one-click-restore",
        title: t("بازیابی بکاپ"),
        cancellable: true,
        run: async (report, signal) => {
          try {
            return await runOneClickRestore(
              request,
              (p) => {
                setProgress(p);
                report({ percent: p.percent, message: p.message, cancellable: p.step < 3 });
              },
              signal,
            );
          } catch (e: any) {
            if (e?.name !== "AbortError") setError(e?.message ?? String(e));
            throw e;
          }
        },
      });
      if (res) {
        setOutcome(res);
        setProgress({ step: 4, message: "بازیابی تمام شد", percent: 100 });
        setPass("");
        setConfirmText("");
      } else {
        setProgress(null);
      }
    } finally {
      setRunning(false);
    }
  }

  function finishAndReload() {
    clearSession();
    location.reload();
  }

  if (!isTauri()) return null;

  const activeStage = progress?.step ?? (outcome ? 4 : 0);

  return (
    <section className="card" style={{ marginTop: 12, overflow: "hidden" }}>
      <header
        style={{
          padding: "18px 20px",
          background: "linear-gradient(135deg, var(--accent-soft), var(--violet-soft))",
          borderBottom: "1px solid var(--line)",
          display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap",
        }}
      >
        <span style={{ display: "grid", placeItems: "center", width: 44, height: 44, borderRadius: 14, background: "var(--card)", boxShadow: "var(--shadow)" }}>
          <ShieldCheck size={22} color="var(--accent-strong, var(--accent))" />
        </span>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h3 style={{ margin: 0 }}>بازیابی یک‌کلیکی</h3>
          <div className="sub">از Google Drive یا فایل محلی. قبل از هر بازیابی، بکاپ امنیتی از داده‌های فعلی گرفته می‌شود.</div>
        </div>
      </header>

      <div className="card-body" style={{ display: "grid", gap: 16 }}>
        {/* مراحل */}
        <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
          {STAGES.map((s) => {
            const done = activeStage > s.n || (outcome !== null && s.n === 4);
            const current = activeStage === s.n && !outcome;
            const Icon = s.icon;
            return (
              <li
                key={s.n}
                aria-current={current ? "step" : undefined}
                style={{
                  display: "flex", alignItems: "center", gap: 10, padding: "10px 12px",
                  borderRadius: 12, border: "1px solid var(--line)",
                  background: current ? "var(--accent-soft)" : done ? "var(--green-soft)" : "var(--paper-2)",
                  opacity: done || current ? 1 : 0.7,
                }}
              >
                <span style={{ display: "grid", placeItems: "center", width: 30, height: 30, borderRadius: 999, background: done ? "var(--green)" : current ? "var(--accent)" : "var(--card)", color: done || current ? "#fff" : "var(--muted)" }}>
                  {current ? <Loader2 className="spin" size={16} /> : done ? <CheckCircle2 size={16} /> : <Icon size={16} />}
                </span>
                <span style={{ fontSize: 13, fontWeight: current ? 700 : 500 }}>{s.label}</span>
              </li>
            );
          })}
        </ol>

        {/* در حال اجرا */}
        {running && progress && (
          <div style={{ display: "grid", gap: 8 }} aria-live="polite">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span>{progress.message}</span>
              <span className="muted-note">{progress.percent}%</span>
            </div>
            <div style={{ height: 10, borderRadius: 999, background: "var(--paper-2)", overflow: "hidden", border: "1px solid var(--line)" }}>
              <div style={{ width: `${progress.percent}%`, height: "100%", background: "linear-gradient(90deg, var(--accent), var(--violet))", transition: "width .3s ease" }} />
            </div>
            <div className="muted-note">لطفاً برنامه را نبندید. اگر خطایی رخ دهد، داده‌های فعلی دست‌نخورده می‌مانند.</div>
          </div>
        )}

        {/* نتیجه */}
        {outcome && (
          <div className="card" style={{ padding: 16, borderColor: "var(--green)", background: "var(--green-soft)", display: "grid", gap: 12 }}>
            <div className="row" style={{ gap: 10, alignItems: "center" }}>
              <CheckCircle2 size={24} color="var(--green)" />
              <strong style={{ fontSize: 16 }}>بازیابی انجام شد</strong>
            </div>
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
              <div className="card" style={{ padding: 10 }}>
                <div className="muted-note">ردیف‌های واردشده</div>
                <strong>{outcome.rows.toLocaleString("fa-IR")}</strong>
              </div>
              {Object.entries(outcome.counts).filter(([, n]) => n > 0).map(([t, n]) => (
                <div key={t} className="card" style={{ padding: 10 }}>
                  <div className="muted-note">{TABLE_LABELS[t] ?? t}</div>
                  <strong>{n.toLocaleString("fa-IR")}</strong>
                </div>
              ))}
            </div>
            <div className="muted-note">بکاپ امنیتی داده‌های قبلی: <span dir="ltr">{outcome.safetyPath}</span></div>
            {outcome.errors.length > 0 && (
              <div className="notice warn" style={{ display: "block" }}>
                <strong>هشدارها:</strong>
                <ul style={{ margin: "6px 0 0", paddingInlineStart: 18 }}>
                  {outcome.errors.slice(0, 8).map((e, i) => <li key={i}>{e}</li>)}
                </ul>
              </div>
            )}
            <div>
              <button className="btn btn-primary" onClick={finishAndReload}>
                <LogIn size={16} /> ورود دوباره به برنامه
              </button>
            </div>
          </div>
        )}

        {/* فرم */}
        {!running && !outcome && (
          <>
            <div style={{ display: "grid", gap: 8 }}>
              <strong>۱) منبع بکاپ</strong>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button className={source === "drive" ? "btn btn-primary" : "btn"} onClick={() => setSource("drive")} aria-pressed={source === "drive"}>
                  <Cloud size={16} /> Google Drive
                </button>
                <button className={source === "local" ? "btn btn-primary" : "btn"} onClick={() => setSource("local")} aria-pressed={source === "local"}>
                  <FolderOpen size={16} /> فایل محلی
                </button>
              </div>

              {source === "drive" && (
                <div style={{ display: "grid", gap: 8 }}>
                  {!driveOn && (
                    <div className="notice warn" style={{ display: "block" }}>
                      Google Drive هنوز وصل نشده است. ابتدا از کارت Google Drive بالای همین بخش وصل شوید.
                    </div>
                  )}
                  <div className="row"><button className="btn" disabled={loadingDrive || !driveOn} onClick={loadDrive}>
                    {loadingDrive ? <Loader2 className="spin" size={16} /> : <RefreshCw size={16} />} بارگذاری فهرست بکاپ‌ها
                  </button></div>
                  {driveFiles && driveFiles.length === 0 && <div className="muted-note">هنوز بکاپی در Drive نیست.</div>}
                  {driveFiles?.map((f) => {
                    const selected = selectedDrive?.id === f.id;
                    return (
                      <button
                        key={f.id}
                        onClick={() => setSelectedDrive(f)}
                        aria-pressed={selected}
                        className="card"
                        style={{
                          textAlign: "start", padding: 12, cursor: "pointer",
                          borderColor: selected ? "var(--accent)" : "var(--line)",
                          boxShadow: selected ? "0 0 0 3px var(--accent-soft)" : "none",
                          display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center",
                        }}
                      >
                        <span style={{ display: "grid", gap: 2 }}>
                          <strong dir="ltr" style={{ fontSize: 13 }}>{f.name}</strong>
                          <span className="muted-note">{fmtDate(f.createdTime)} · {fmtBytes(f.size)}</span>
                        </span>
                        {selected && <CheckCircle2 size={18} color="var(--accent)" />}
                      </button>
                    );
                  })}
                </div>
              )}

              {source === "local" && (
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <button className="btn" onClick={pickLocal}><FolderOpen size={16} /> انتخاب فایل .sbk</button>
                  {localPath && <span className="muted-note" dir="ltr">{localPath}</span>}
                </div>
              )}
            </div>

            <div style={{ display: "grid", gap: 8 }}>
              <strong>۲) رمز همین بکاپ</strong>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <input
                  type={showPass ? "text" : "password"}
                  autoComplete="off"
                  dir="ltr"
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                  placeholder={`حداقل ${BACKUP_MIN_PASSPHRASE} نویسه`}
                  style={{ flex: 1, minWidth: 220 }}
                />
                <button className="btn" type="button" onClick={() => setShowPass((v) => !v)} aria-label={showPass ? "پنهان کردن رمز" : "نمایش رمز"}>
                  {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <div className="muted-note">رمز ذخیره نمی‌شود. اگر رمز را گم کرده‌اید، این بکاپ قابل بازیابی نیست.</div>
            </div>

            <div style={{ display: "grid", gap: 8 }}>
              <strong>۳) نوع بازیابی</strong>
              <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
                <button
                  className="card"
                  onClick={() => setMode("merge")}
                  aria-pressed={mode === "merge"}
                  style={{ textAlign: "start", padding: 14, cursor: "pointer", borderColor: mode === "merge" ? "var(--green)" : "var(--line)", boxShadow: mode === "merge" ? "0 0 0 3px var(--green-soft)" : "none" }}
                >
                  <span className="row" style={{ gap: 8, alignItems: "center" }}><Merge size={18} color="var(--green)" /> <strong>ادغام (پیشنهادی)</strong></span>
                  <div className="muted-note" style={{ marginTop: 6 }}>ردیف‌های بکاپ به داده‌های فعلی اضافه یا به‌روزرسانی می‌شوند. چیزی پاک نمی‌شود.</div>
                </button>
                <button
                  className="card"
                  onClick={() => setMode("replace")}
                  aria-pressed={mode === "replace"}
                  style={{ textAlign: "start", padding: 14, cursor: "pointer", borderColor: mode === "replace" ? "var(--red)" : "var(--line)", boxShadow: mode === "replace" ? "0 0 0 3px var(--red-soft)" : "none" }}
                >
                  <span className="row" style={{ gap: 8, alignItems: "center" }}><Replace size={18} color="var(--red)" /> <strong>جایگزینی کامل</strong></span>
                  <div className="muted-note" style={{ marginTop: 6 }}>همهٔ داده‌های فعلی پاک می‌شوند و فقط محتوای بکاپ می‌ماند. بکاپ امنیتی قبل از آن گرفته می‌شود.</div>
                </button>
              </div>

              {mode === "replace" && (
                <div className="notice error" style={{ display: "grid", gap: 8 }}>
                  <span className="row" style={{ gap: 6, alignItems: "center" }}><AlertTriangle size={16} /> این عمل داده‌های فعلی را جایگزین می‌کند.</span>
                  <label>
                    برای تأیید، کلمهٔ «{RESTORE_CONFIRM_WORD}» را تایپ کنید
                    <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" />
                  </label>
                </div>
              )}
            </div>

            <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <button className="btn btn-primary" disabled={!canStart} onClick={start}>
                <ShieldCheck size={16} /> شروع بازیابی امن
              </button>
              {problem && <span className="muted-note">{problem}</span>}
            </div>
          </>
        )}

        {error && <p className="error-note" style={{ margin: 0 }}>{error}</p>}
      </div>
    </section>
  );
}
