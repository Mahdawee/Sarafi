/**
 * تولید بکاپ سازگار با MySQL/Mastersoft و فایل‌های جانبی
 */
import { db, all, scalar, isTauri } from "./database";
import { TABLES } from "./schema.generated";
import { nowSql } from "./util";

function esc(v: any): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (v instanceof Uint8Array) {
    let hex = "";
    for (const b of v) hex += b.toString(16).padStart(2, "0");
    return `0x${hex}`;
  }
  const s = String(v)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\0/g, "\\0")
    .replace(/\x1a/g, "\\Z");
  return `'${s}'`;
}

export interface BackupProgress {
  phase: "tables" | "writing" | "finalize" | "done";
  percent: number;
  table?: string;
  bytes: number;
  message: string;
}

const SQL_CHUNK = 1_200_000;

/**
 * دامپ SQL را به‌صورت تکه‌تکه تولید می‌کند. هیچ‌گاه کل فایل در حافظه ساخته
 * نمی‌شود؛ برای بکاپ‌های چندگیگابایتی هم حافظه ثابت می‌ماند.
 */
export async function* sqlDumpChunks(
  onProgress?: (done: number, total: number, table: string) => void
): AsyncGenerator<string> {
  yield `-- صرافی سلطانی — بکاپ کامل دیتابیس\n-- تاریخ: ${nowSql()}\n-- سازگار با ساختار Mastersoft / MySQL\n\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\n\n`;
  let done = 0;
  for (const t of TABLES) {
    const total = Number(await scalar<number>(`SELECT COUNT(*) FROM "${t.name}"`) ?? 0);
    yield `\n-- ----------------------------\n-- Table \`${t.name}\` (${total} rows)\n-- ----------------------------\n`;
    const info = await all<{ name: string }>(`PRAGMA table_info("${t.name}")`);
    const cols = info.map((c) => c.name);
    const schemaCols = new Set(t.columns.map((c) => c.name));
    const extras = cols.filter((c) => !schemaCols.has(c));
    let ddl = t.mysql;
    if (extras.length) {
      ddl = ddl.replace(/\)\s*ENGINE=/, `${extras.map((c) => `,\n  \`${c}\` TEXT`).join("")}\n) ENGINE=`);
    }
    yield `DROP TABLE IF EXISTS \`${t.name}\`;\n${ddl}\n\n`;
    if (!total) { onProgress?.(++done, TABLES.length, t.name); continue; }

    const quoted = cols.map((c) => `\`${c}\``).join(", ");
    const insertHead = `INSERT INTO \`${t.name}\` (${quoted}) VALUES\n`;
    let buf = insertHead;
    let first = true;
    let lastRowid = 0;
    while (true) {
      const rows = await all<any>(
        `SELECT rowid AS _rid, * FROM "${t.name}" WHERE rowid > ? ORDER BY rowid LIMIT ?`,
        [lastRowid, 500]
      );
      if (!rows.length) break;
      lastRowid = Number(rows[rows.length - 1]._rid);
      for (const r of rows) {
        const tuple = `(${cols.map((c) => esc(r[c])).join(",")})`;
        const piece = `${first ? "" : ",\n"}${tuple}`;
        if (!first && buf.length + piece.length > SQL_CHUNK) {
          yield `${buf};\n`;
          buf = insertHead;
          first = true;
        }
        buf += `${first ? "" : ",\n"}${tuple}`;
        first = false;
      }
    }
    if (!first) yield `${buf};\n`;
    onProgress?.(++done, TABLES.length, t.name);
  }
  yield `\nSET FOREIGN_KEY_CHECKS=1;\n-- پایان بکاپ\n`;
}

/** برای آزمون/خروجی کوچک؛ در رابط کاربری از exportSqlBackup استفاده می‌شود. */
export async function buildSqlDump(onProgress?: (done: number, total: number, table: string) => void): Promise<Blob> {
  const parts: BlobPart[] = [];
  for await (const chunk of sqlDumpChunks(onProgress)) parts.push(chunk);
  return new Blob(parts, { type: "application/sql;charset=utf-8" });
}

/** JSON تکه‌تکه؛ برای بکاپ‌های بزرگ هم حافظه را پر نمی‌کند. */
export async function* jsonDumpChunks(
  onProgress?: (done: number, total: number, table: string) => void
): AsyncGenerator<string> {
  yield `{"app":"sarafi-soltani","version":1,"exported_at":${JSON.stringify(nowSql())},"tables":{`;
  let done = 0;
  for (let ti = 0; ti < TABLES.length; ti++) {
    const t = TABLES[ti];
    if (ti) yield ",";
    yield `${JSON.stringify(t.name)}:[`;
    let first = true;
    let lastRowid = 0;
    let buf = "";
    while (true) {
      const rows = await all<any>(
        `SELECT rowid AS _rid, * FROM "${t.name}" WHERE rowid > ? ORDER BY rowid LIMIT ?`,
        [lastRowid, 1000]
      );
      if (!rows.length) break;
      lastRowid = Number(rows[rows.length - 1]._rid);
      for (const row of rows) {
        const { _rid, ...data } = row;
        void _rid;
        const piece = `${first ? "" : ","}${JSON.stringify(data)}`;
        if (buf.length + piece.length > SQL_CHUNK) { yield buf; buf = ""; }
        buf += piece;
        first = false;
      }
    }
    if (buf) yield buf;
    yield "]";
    onProgress?.(++done, TABLES.length, t.name);
  }
  yield `}}`;
}

export async function buildJsonDump(onProgress?: (done: number, total: number, table: string) => void): Promise<Blob> {
  const parts: BlobPart[] = [];
  for await (const chunk of jsonDumpChunks(onProgress)) parts.push(chunk);
  return new Blob(parts, { type: "application/json" });
}

type PickerWindow = Window & {
  showSaveFilePicker?: (opts: any) => Promise<{ name: string; createWritable: () => Promise<{ write: (s: string) => Promise<void>; close: () => Promise<void> }> }>;
};

async function writeChunks(
  chunks: AsyncGenerator<string>,
  filename: string,
  kind: "sql" | "json",
  onProgress?: (p: BackupProgress) => void,
  signal?: AbortSignal
): Promise<string | null> {
  let chars = 0;
  const tick = (phase: BackupProgress["phase"], message: string, percent: number) => {
    onProgress?.({ phase, percent, bytes: chars, message });
  };

  if (isTauri()) {
    const [{ save }, { invoke }] = await Promise.all([
      import("@tauri-apps/plugin-dialog"),
      import("@tauri-apps/api/core"),
    ]);
    const path = await save({
      defaultPath: filename,
      filters: [{ name: kind === "sql" ? "SQL Backup" : "JSON Backup", extensions: [kind] }],
    });
    if (!path) return null;
    const id = await invoke<string>("backup_begin", { path });
    try {
      for await (const chunk of chunks) {
        signal?.throwIfAborted();
        await invoke("backup_chunk", { id, text: chunk });
        chars += chunk.length;
        if (chars % 1_048_576 < chunk.length) tick("writing", `نوشتن بکاپ… ${(chars / 1_048_576).toFixed(1)} میلیون حرف`, 96);
      }
      await invoke("backup_finish", { id });
      tick("done", `بکاپ کامل ذخیره شد — ${(chars / 1_048_576).toFixed(1)} میلیون حرف`, 100);
      return path;
    } catch (e) {
      try { await invoke("backup_abort", { id }); } catch { /* noop */ }
      throw e;
    }
  }

  const picker = (window as PickerWindow).showSaveFilePicker;
  if (picker) {
    let handle: any;
    try {
      handle = await picker({
        suggestedName: filename,
        types: [{ description: kind === "sql" ? "SQL Backup" : "JSON Backup", accept: { [kind === "sql" ? "application/sql" : "application/json"]: [`.${kind}`] } }],
      });
    } catch (e: any) {
      if (e?.name === "AbortError") return null;
      throw e;
    }
    const writable = await handle.createWritable();
    try {
      for await (const chunk of chunks) {
        signal?.throwIfAborted();
        await writable.write(chunk);
        chars += chunk.length;
        if (chars % 1_048_576 < chunk.length) tick("writing", `نوشتن بکاپ… ${(chars / 1_048_576).toFixed(1)} میلیون حرف`, 96);
      }
      await writable.close();
      tick("done", `بکاپ کامل ذخیره شد — ${(chars / 1_048_576).toFixed(1)} میلیون حرف`, 100);
      return handle.name;
    } catch (e) {
      // لغو یا خطا: نوشته‌های ناقص نباید به‌عنوان فایل بکاپ ذخیره شوند.
      try { await writable.abort(); } catch { /* noop */ }
      throw e;
    }
  }

  // مرورگرهای بدون File System Access: فقط بکاپ کوچک را در حافظه می‌سازیم
  const parts: BlobPart[] = [];
  for await (const chunk of chunks) {
    signal?.throwIfAborted();
    chars += chunk.length;
    if (chars > 80 * 1024 * 1024) {
      throw new Error("این مرورگر ذخیرهٔ مستقیم فایل بزرگ را پشتیبانی نمی‌کند. برای بکاپ‌های بزرگ از نسخهٔ ویندوز یا Chrome/Edge استفاده کنید.");
    }
    parts.push(chunk);
  }
  const blob = new Blob(parts, { type: kind === "sql" ? "application/sql;charset=utf-8" : "application/json" });
  return saveBlob(blob, filename);
}

export async function exportSqlBackup(filename: string, onProgress?: (p: BackupProgress) => void, signal?: AbortSignal): Promise<string | null> {
  const chunks = sqlDumpChunks((done, total, table) => {
    onProgress?.({
      phase: "tables", percent: 96,
      table, bytes: 0, message: `پردازش ${table}…`,
    });
  });
  return writeChunks(chunks, filename, "sql", onProgress, signal);
}

export async function exportJsonBackup(filename: string, onProgress?: (p: BackupProgress) => void, signal?: AbortSignal): Promise<string | null> {
  const chunks = jsonDumpChunks((done, total, table) => {
    onProgress?.({
      phase: "tables", percent: 96,
      table, bytes: 0, message: `پردازش ${table}…`,
    });
  });
  return writeChunks(chunks, filename, "json", onProgress, signal);
}

export async function saveBlob(blob: Blob, filename: string): Promise<string | null> {
  if (isTauri()) {
    const [{ save }, { writeFile }] = await Promise.all([
      import("@tauri-apps/plugin-dialog"),
      import("@tauri-apps/plugin-fs"),
    ]);
    const path = await save({ defaultPath: filename });
    if (!path) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (path.includes("://")) {
      // در اندروید دیالوگ ذخیره یک content:// URI می‌دهد که باید با دستور
      // بومی و از طریق FileDescriptor نوشته شود.
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("save_file_bytes", { path, bytes: Array.from(bytes) });
    } else {
      await writeFile(path, bytes);
    }
    return path;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  return filename;
}

export async function downloadDatabaseFile(): Promise<Uint8Array | null> {
  return db().fileBytes();
}

export async function databaseStats() {
  const counts: { table: string; rows: number }[] = [];
  for (const t of TABLES) {
    try {
      const n = Number(await scalar<number>(`SELECT COUNT(*) FROM "${t.name}"`) ?? 0);
      if (n > 0) counts.push({ table: t.name, rows: n });
    } catch { /* ignore */ }
  }
  counts.sort((a, b) => b.rows - a.rows);
  return counts;
}
