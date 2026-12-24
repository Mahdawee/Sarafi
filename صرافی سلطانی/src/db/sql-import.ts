/**
 * وارد‌کنندهٔ بکاپ MySQL / Mastersoft (.sql)
 * ------------------------------------------------------------------
 * • CREATE TABLE را می‌خواند و جدول SQLite را با همان نام و همان ستون‌ها می‌سازد.
 * • INSERT های چندردیفی، رشته‌های escape شده، اعداد، NULL و داده‌های HEX را می‌فهمد.
 * • ستون‌های تازهٔ بکاپ به جدول موجود اضافه می‌شوند (بدون از دست رفتن داده).
 * • همهٔ ردیف‌ها با پارامتر امن و در تراکنش ذخیره می‌شوند.
 */
import {
  acquireTxLock,
  db,
  normalizeImportedDates,
  normalizeStatementVisibility,
  run,
  setRestoreMode,
  tableColumns,
  type SqlValue,
} from "./database";
import { TABLES } from "./schema.generated";
import { clearCompanyCache, clearCurrencyCache, clearCustomerNameCache, ensureOpeningBalanceStatements, ensureTradeStatements } from "./accounting";

export interface ImportProgress {
  phase: "parse" | "schema" | "data" | "finalize";
  percent: number;
  table?: string;
  rows: number;
  totalRows: number;
  message: string;
}

export interface ImportResult {
  tables: number;
  rows: number;
  skipped: number;
  errors: string[];
  unknownTables: string[];
  durationMs: number;
  /** برای بکاپ نسخهٔ قدیمی: تعداد ردیف/جدول خوانده‌شده از فایل */
  sourceRows?: number;
  sourceTables?: number;
}

export type ColumnDef = { name: string; aff: "TEXT" | "INTEGER" | "REAL" };

const knownTables = new Map(TABLES.map((t) => [t.name, t]));

/* ------------------------------------------------------------------ */
/* اسکنر دستورها                                                       */
/* ------------------------------------------------------------------ */

export function* statements(text: string): Generator<{ sql: string; start: number; end: number }> {
  let start = 0;
  let i = 0;
  const n = text.length;
  let quote: string | null = null;
  while (i < n) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote !== "`") { i += 2; continue; }
      if (c === quote) {
        if (text[i + 1] === quote) { i += 2; continue; }
        quote = null;
      }
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; i++; continue; }
    if (c === "-" && text[i + 1] === "-") {
      const j = text.indexOf("\n", i);
      const next = j < 0 ? n : j + 1;
      if (!text.slice(start, i).trim()) start = next;
      i = next; continue;
    }
    if (c === "#") {
      const j = text.indexOf("\n", i);
      const next = j < 0 ? n : j + 1;
      if (!text.slice(start, i).trim()) start = next;
      i = next; continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const j = text.indexOf("*/", i + 2);
      const next = j < 0 ? n : j + 2;
      if (!text.slice(start, i).trim()) start = next;
      i = next; continue;
    }
    if (c === ";") {
      const sql = text.slice(start, i).trim();
      if (sql) yield { sql, start, end: i };
      i++;
      start = i;
      continue;
    }
    i++;
  }
  const tail = text.slice(start).trim();
  if (tail) yield { sql: tail, start, end: n };
}

export function mysqlAffinity(type: string): "TEXT" | "INTEGER" | "REAL" {
  const base = (type.toLowerCase().match(/^[a-z]+/) || ["text"])[0];
  if (["int", "integer", "tinyint", "smallint", "mediumint", "bigint", "bit", "bool", "boolean"].includes(base)) return "INTEGER";
  if (["float", "double", "decimal", "numeric", "real", "money"].includes(base)) return "REAL";
  return "TEXT";
}

export function parseCreate(sql: string): { name: string; columns: ColumnDef[] } | null {
  const m = sql.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([A-Za-z0-9_$]+)[`"']?\s*\(([\s\S]*)\)\s*(?:ENGINE|WITHOUT\s+ROWID|STRICT\s*;?\s*$|;?\s*$)/i);
  if (!m) return null;
  const name = m[1];
  if (/^sqlite_/i.test(name)) return null;
  const cols: ColumnDef[] = [];
  for (const raw of splitTopLevel(m[2])) {
    const part = raw.trim().replace(/^[,(\s]+/, "");
    if (!part) continue;
    if (/^(PRIMARY|KEY|UNIQUE|INDEX|CONSTRAINT|FULLTEXT|FOREIGN|CHECK)\b/i.test(part)) continue;
    let cname = "";
    let rest = "";
    if (part.startsWith("`")) {
      const j = part.indexOf("`", 1);
      if (j < 0) continue;
      cname = part.slice(1, j); rest = part.slice(j + 1);
    } else if (part.startsWith('"') || part.startsWith("'")) {
      const q = part[0]; const j = part.indexOf(q, 1);
      if (j < 0) continue;
      cname = part.slice(1, j); rest = part.slice(j + 1);
    } else {
      const mm = part.match(/^([A-Za-z_][A-Za-z0-9_$]*)\s+([\s\S]*)$/);
      if (!mm) continue;
      cname = mm[1]; rest = mm[2];
    }
    if (!cname || /^(PRIMARY|KEY|UNIQUE|INDEX|CONSTRAINT|FULLTEXT|FOREIGN|CHECK)$/i.test(cname)) continue;
    if (cols.some((c) => c.name === cname)) continue;
    const type = (rest.trim().match(/^([A-Za-z]+(?:\s*\([^)]*\))?)/) || ["", "text"])[1];
    cols.push({ name: cname, aff: mysqlAffinity(type) });
  }
  return cols.length ? { name, columns: cols } : null;
}

/** تقسیم تعریف ستون‌ها با احترام به پرانتز و رشته‌ها */
function splitTopLevel(body: string): string[] {
  const out: string[] = [];
  let buf = "";
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      buf += c;
      if (c === "\\" ) { if (i + 1 < body.length) buf += body[++i]; continue; }
      if (c === quote) {
        if (body[i + 1] === quote) { buf += body[++i]; continue; }
        quote = null;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; buf += c; continue; }
    if (c === "(") { depth++; buf += c; continue; }
    if (c === ")") { depth--; buf += c; continue; }
    if (c === "," && depth === 0) { out.push(buf); buf = ""; continue; }
    buf += c;
  }
  if (buf.trim()) out.push(buf);
  return out;
}

/* ------------------------------------------------------------------ */
/* پارس VALUES                                                         */
/* ------------------------------------------------------------------ */

function unescapeMysql(s: string): string {
  return s.replace(/\\(.)/g, (_m, ch: string) => {
    switch (ch) {
      case "n": return "\n";
      case "r": return "\r";
      case "t": return "\t";
      case "0": return "\0";
      case "b": return "\b";
      case "Z": return "\x1a";
      case "\\": return "\\";
      case "'": return "'";
      case '"': return '"';
      default: return ch;
    }
  });
}

export function parseValues(text: string, pos: number): { rows: SqlValue[][]; end: number } {
  const rows: SqlValue[][] = [];
  const n = text.length;
  let i = pos;
  while (i < n) {
    while (i < n && /[\s,]/.test(text[i])) i++;
    if (i >= n || text[i] !== "(") break;
    i++;
    const row: SqlValue[] = [];
    while (i < n) {
      while (i < n && /\s/.test(text[i])) i++;
      const c = text[i];
      if (c === "'" || c === '"') {
        const q = c;
        i++;
        let s = "";
        while (i < n) {
          const ch = text[i];
          if (ch === "\\") {
            s += "\\" + (text[i + 1] ?? "");
            i += 2;
            continue;
          }
          if (ch === q) {
            if (text[i + 1] === q) { s += q; i += 2; continue; }
            i++;
            break;
          }
          s += ch;
          i++;
        }
        row.push(unescapeMysql(s));
      } else if ((text[i] === "X" || text[i] === "x") && text[i + 1] === "'") {
        const j = text.indexOf("'", i + 2);
        const endq = j < 0 ? n : j;
        const hex = text.slice(i + 2, endq);
        const arr = new Uint8Array(Math.floor(hex.length / 2));
        for (let k = 0; k < arr.length; k++) arr[k] = parseInt(hex.substr(k * 2, 2), 16) || 0;
        row.push(arr);
        i = j < 0 ? n : j + 1;
      } else if (text.startsWith("0x", i) || text.startsWith("0X", i)) {
        let j = i + 2;
        while (j < n && /[0-9a-fA-F]/.test(text[j])) j++;
        const hex = text.slice(i + 2, j);
        try {
          const arr = new Uint8Array(hex.length / 2);
          for (let k = 0; k < arr.length; k++) arr[k] = parseInt(hex.substr(k * 2, 2), 16);
          row.push(arr);
        } catch { row.push(null); }
        i = j;
      } else {
        let j = i;
        let inner = 0;
        while (j < n) {
          const ch = text[j];
          if (ch === "(") inner++;
          else if (ch === ")") {
            if (inner === 0) break;
            inner--;
          } else if (ch === "," && inner === 0) break;
          j++;
        }
        let tok = text.slice(i, j).trim();
        if (/^_binary\b/i.test(tok)) {
          // پیشوند _binary را رد کن تا مقدار بعدی (رشته یا 0x…) درست خوانده شود
          i += "_binary".length;
          while (i < n && /\s/.test(text[i])) i++;
          continue;
        }
        if (tok === "" || /^NULL$/i.test(tok)) row.push(null);
        else if (/^TRUE$/i.test(tok)) row.push(1);
        else if (/^FALSE$/i.test(tok)) row.push(0);
        else if (/^[-+]?\d+$/.test(tok)) row.push(Number(tok));
        else if (/^[-+]?(\d+\.\d*|\.\d+|\d+)(e[-+]?\d+)?$/i.test(tok)) row.push(Number(tok));
        else row.push(tok);
        i = j;
      }
      while (i < n && /\s/.test(text[i])) i++;
      if (i < n && text[i] === ",") { i++; continue; }
      if (i < n && text[i] === ")") { i++; break; }
      // داده‌ای نامعتبر — از این ردیف عبور کن
      while (i < n && text[i] !== ")" && text[i] !== ")") i++;
      if (i < n) i++;
      break;
    }
    rows.push(row);
  }
  return { rows, end: i };
}

/** شمارش تعداد ردیف‌های VALUES (پرانتزهای سطح بالا) برای اطمینان از خوانده‌شدن همه */
function countValueTuples(text: string, pos: number): number {
  let depth = 0, count = 0, quote: string | null = null, esc = false;
  for (let i = pos; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === quote) {
        if (text[i + 1] === quote) { i++; continue; }
        quote = null;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; continue; }
    if (c === "(") { if (depth === 0) count++; depth++; }
    else if (c === ")" && depth > 0) depth--;
  }
  return count;
}

/* ------------------------------------------------------------------ */
/* اجرای وارد‌سازی                                                     */
/* ------------------------------------------------------------------ */

async function ensureImportedTable(name: string, columns: ColumnDef[]) {
  const exists = await db().all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [name]
  );
  if (!exists.length) {
    const defs = columns.map((c) =>
      c.name === "id" ? `"id" INTEGER PRIMARY KEY AUTOINCREMENT` : `"${c.name}" ${c.aff}`
    );
    await db().exec(`CREATE TABLE IF NOT EXISTS "${name}" (\n  ${defs.join(",\n  ")}\n)`);
  } else {
    const have = new Set(await tableColumns(name));
    for (const c of columns) {
      if (!have.has(c.name)) {
        await db().exec(`ALTER TABLE "${name}" ADD COLUMN "${c.name}" ${c.aff}`);
      }
    }
  }
}

async function insertBatch(table: string, columns: string[], rows: SqlValue[][], replace: boolean) {
  if (!rows.length) return;
  const idIdx = columns.findIndex((c) => c.toLowerCase() === "id");
  const uidIdx = columns.findIndex((c) => c.toLowerCase() === "uid");
  const cols = columns.slice();
  const noIdCols = idIdx >= 0 ? cols.filter((_, i) => i !== idIdx) : cols;
  const maxParams = 900;
  const per = Math.max(1, Math.floor(maxParams / Math.max(1, cols.length)));
  const insert = (colNames: string[], data: SqlValue[][]) => {
    const tuples: string[] = [];
    const params: SqlValue[] = [];
    for (const r of data) {
      tuples.push(`(${colNames.map(() => "?").join(",")})`);
      for (let k = 0; k < colNames.length; k++) params.push(r[k] ?? null);
    }
    return run(`INSERT INTO "${table}" (${colNames.map((c) => `"${c}"`).join(",")}) VALUES ${tuples.join(",")}`, params);
  };
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    if (!replace && uidIdx >= 0) {
      // ادغام بر اساس uid: ردیف قبلی همان رکورد جایگزین می‌شود، بقیه دست‌نخورده می‌مانند.
      const uids = chunk.map((r) => r[uidIdx]).filter((v) => v != null && String(v) !== "");
      if (uids.length) {
        await run(`DELETE FROM "${table}" WHERE "uid" IN (${uids.map(() => "?").join(",")})`, uids as SqlValue[]);
      }
    }
    try {
      // شناسه‌های اصلی حفظ می‌شوند؛ ارجاع‌هایی مثل customer_id / user_id / branch_id
      // به همین شناسه‌ها اشاره می‌کنند و نباید جابه‌جا شوند.
      await insert(cols, chunk);
    } catch (batchErr) {
      if (idIdx < 0) throw batchErr;
      // اگر دستور گروهی به‌خاطر تکرار شناسه رد شد، ردیف‌به‌ردیف وارد می‌کنیم؛
      // فقط همان ردیف تکراری شناسهٔ جدید می‌گیرد و هیچ ردیفی حذف نمی‌شود.
      for (const row of chunk) {
        try {
          await insert(cols, [row]);
        } catch {
          try {
            const noId = row.filter((_, k) => k !== idIdx);
            await insert(noIdCols, [noId]);
          } catch (e: any) {
            throw new Error(`ردیف ${i + 1} در ${table} وارد نشد: ${String(e?.message || e).slice(0, 200)}`);
          }
        }
      }
    }
  }
}

async function importSqlDumpInner(
  rawText: string,
  options: { replace?: boolean; onProgress?: (p: ImportProgress) => void } = {}
): Promise<ImportResult> {
  // BOM فایل‌های UTF-8/UTF-16 نباید اولین CREATE/INSERT را از کار بیندازد
  const text = rawText.replace(/^\uFEFF/, "");
  if (!text || text.length < 10) throw new Error("فایل بکاپ خالی یا ناخوانا است");
  if (!/CREATE\s+TABLE|INSERT\s+INTO/i.test(text.slice(0, 5000)) && !/INSERT\s+INTO/i.test(text.slice(0, 500000))) {
    throw new Error("این فایل یک دامپ SQL معتبر به نظر نمی‌رسد");
  }
  // بکاپ نسخهٔ PHP قدیمی ساختار دیگری دارد (journal_entries / rec_hawala / opening_balances)
  if (/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?(?:journal_entries|opening_balances|rec_hawala|currencies)[`"']?\s*\(/i.test(text)
      && /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?(?:journal_entries|opening_balances|rec_hawala)[`"']?\s*\(/i.test(text)) {
    const { importLegacySqliteDump } = await import("./legacy");
    return importLegacySqliteDump(text, { onProgress: options.onProgress });
  }
  const started = Date.now();
  const onProgress = options.onProgress;
  const errors: string[] = [];
  const addError = (msg: string) => { if (errors.length < 40) errors.push(msg); };
  const unknownTables = new Set<string>();
  let importedRows = 0;
  let sourceRows = 0;
  let skipped = 0;
  let tableCount = 0;
  const rowsByTable = new Map<string, number>();

  // تخمین تعداد ردیف برای نمایش درصد
  const totalRows = (text.match(/\),\(/g)?.length ?? 0) + (text.match(/\bVALUES\b/gi)?.length ?? 0);

  // نقشهٔ ستون‌ها از CREATE TABLE های خود دامپ (ترتیب صحیح حتی در نسخه‌های قدیمی)
  const dumpColumns = new Map<string, string[]>();
  const dumpDefs = new Map<string, ColumnDef[]>();
  for (const st of statements(text)) {
    if (/^\s*CREATE\s+TABLE/i.test(st.sql)) {
      const parsed = parseCreate(st.sql);
      if (parsed) {
        dumpColumns.set(parsed.name, parsed.columns.map((c) => c.name));
        dumpDefs.set(parsed.name, parsed.columns);
        if (!knownTables.has(parsed.name)) unknownTables.add(parsed.name);
      }
    }
  }

  // کل بازیابی اتمیک است: اگر وسط کار خطای غیرمنتظره رخ دهد،
  // داده‌های قبلی دست‌نخورده می‌مانند و «نیمه‌وارد‌شده» نمی‌شوند.
  const releaseTx = await acquireTxLock();
  await db().begin();
  if (options.replace) {
    // پاک‌سازی کامل همهٔ جدول‌های سیستمی تا داده‌های نمونه با بکاپ قاطی نشوند
    for (const t of TABLES) {
      try { await run(`DELETE FROM "${t.name}"`); }
      catch (e: any) { addError(`پاک‌سازی ${t.name}: ${String(e?.message || e).slice(0, 120)}`); }
    }
    try { await run(`DELETE FROM sqlite_sequence`); } catch { /* optional */ }
  }

  onProgress?.({ phase: "schema", percent: 3, rows: 0, totalRows, message: "ساخت ساختار جدول‌ها…" });
  for (const [name, defs] of dumpDefs) {
    await ensureImportedTable(name, defs);
    tableCount++;
  }

  let currentTable = "";
  let pendingTable = "";
  let pendingCols: string[] = [];
  let pendingRows: SqlValue[][] = [];
  let pendingBytes = 0;
  let schemaTimer = 0;

  const flush = async () => {
    if (!pendingTable || !pendingRows.length) return;
    try {
      await insertBatch(pendingTable, pendingCols, pendingRows, !!options.replace);
      importedRows += pendingRows.length;
      rowsByTable.set(pendingTable, (rowsByTable.get(pendingTable) || 0) + pendingRows.length);
    } catch (e: any) {
      throw new Error(`${pendingTable}: ${String(e?.message || e).slice(0, 300)}`);
    }
    pendingRows = [];
    pendingBytes = 0;
  };

  try {
  for (const st of statements(text)) {
    const sql = st.sql;
    const head = sql.slice(0, 80).toUpperCase();
    if (head.startsWith("INSERT") || head.startsWith("REPLACE")) {
      const m = sql.match(/^(?:INSERT|REPLACE)(?:\s+(?:OR\s+\w+))?(?:\s+IGNORE)?\s+INTO\s+(?:`([^`]+)`|"([^"]+)"|'([^']+)'|([A-Za-z0-9_$.]+))\s*(?:\(([^)]*)\))?\s*VALUES\s*/i);
      if (!m) {
        // هر دستور INSERT ناشناخته یک ریکارد بالقوه است؛ به‌جای نادیده گرفتن،
        // وارد‌سازی را متوقف می‌کنیم تا هیچ ردیفی بی‌صدا از دست نرود.
        throw new Error(`این خط از بکاپ خوانده نشد و برای جلوگیری از کم‌شدن ریکاردها وارد‌سازی متوقف شد: ${sql.replace(/\s+/g, " ").slice(0, 100)}`);
      }
      const table = m[1] || m[2] || m[3] || m[4] || "";
      if (/^sqlite_/i.test(table)) { skipped++; continue; }
      currentTable = table;
      let cols: string[];
      if (m[5]) cols = m[5].split(",").map((c) => c.trim().replace(/[`"]/g, ""));
      else cols = dumpColumns.get(table) ?? (await tableColumns(table));
      if (!cols.length) { throw new Error(`${table}: ستون‌های INSERT مشخص نیست`); }
      const vpos = (m.index ?? 0) + m[0].length;
      const parsed = parseValues(sql, vpos);
      if (!parsed.rows.length) { throw new Error(`${table}: مقدارهای INSERT خوانده نشد`); }
      const defs = dumpDefs.get(table);
      if (defs) await ensureImportedTable(table, defs);

      const expectedTuples = countValueTuples(sql, vpos);
      if (parsed.rows.length !== expectedTuples) {
        throw new Error(`${table}: ${expectedTuples.toLocaleString("fa-AF")} ردیف در دستور بود اما ${parsed.rows.length.toLocaleString("fa-AF")} ردیف خوانده شد`);
      }
      const badRow = parsed.rows.findIndex((r) => r.length !== cols.length);
      if (badRow >= 0) {
        throw new Error(`${table}: ردیف ${badRow + 1} ناقص خوانده شد (${parsed.rows[badRow].length}/${cols.length} ستون)`);
      }
      const normalized = parsed.rows;
      sourceRows += normalized.length;

      if (pendingTable && pendingTable !== table) await flush();
      pendingTable = table;
      pendingCols = cols;
      pendingRows.push(...normalized);
      pendingBytes += normalized.reduce((n: number, r) => n + r.reduce((m: number, v) => m + (v == null ? 0 : String(v).length), 0), 0);

      if (pendingRows.length >= 300 || pendingBytes >= 8 * 1024 * 1024) {
        await flush();
        onProgress?.({
          phase: "data",
          percent: Math.min(95, 5 + (totalRows ? (importedRows / totalRows) * 90 : 40)),
          table: currentTable,
          rows: importedRows,
          totalRows,
          message: `وارد کردن ${table} — ${importedRows.toLocaleString("fa-AF")} ردیف`,
        });
      }
      if (Date.now() - schemaTimer > 120) {
        schemaTimer = Date.now();
        onProgress?.({
          phase: "data",
          percent: Math.min(95, 5 + (totalRows ? (importedRows / totalRows) * 90 : 40)),
          table: currentTable,
          rows: importedRows,
          totalRows,
          message: `خواندن ${table}…`,
        });
      }
    } else if (/^CREATE\s+TABLE/i.test(sql)) {
      const parsed = parseCreate(sql);
      if (parsed) await ensureImportedTable(parsed.name, parsed.columns);
    } else if (/^(DROP|SET|LOCK|UNLOCK|ALTER|START|COMMIT|BEGIN|USE|CREATE\s+(DATABASE|INDEX)|DELIMITER)/i.test(sql)) {
      // مدیریت خودمان انجام می‌شود
      continue;
    } else if (/^\s*$/.test(sql)) {
      continue;
    }
  }
  await flush();

  // راستی‌آزمایی داخل همان تراکنش: تعداد واقعی هر جدول نباید از تعداد
  // ردیف‌های خوانده‌شده کمتر باشد. اگر کمتر بود، کل بازیابی برمی‌گردد.
  if (options.replace) {
    for (const [name, expected] of rowsByTable) {
      try {
        const row = await db().all<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`);
        const actual = Number(row[0]?.n ?? 0);
        if (actual < expected) {
          addError(`${name}: فقط ${actual.toLocaleString("fa-AF")} از ${expected.toLocaleString("fa-AF")} ردیف ذخیره شد`);
        }
      } catch (e: any) {
        addError(`${name}: راستی‌آزمایی ناموفق — ${String(e?.message || e).slice(0, 120)}`);
      }
    }
  }
  if (errors.length) {
    throw new Error(`بازیابی ناقص بود و هیچ تغییری ذخیره نشد: ${errors[0]}`);
  }
  await db().commit();
  releaseTx();
  // بکاپ Mastersoft قیدهای مشتری/افتتاحیه را با hide=yes می‌آورد؛ بعد از
  // بازیابی، همین قیدها باید در استیتمنت مشتری دیده شوند.
  await normalizeStatementVisibility();
  await normalizeImportedDates();
  // کش‌های حساب شرکت/ارز مربوط به پایگاه‌دادهٔ قبلی‌اند؛ پیش از بازسازی قیدها
  // پاک می‌شوند تا قیدهای تازه به حساب/ارز درست بکاپ واردشده وصل شوند.
  clearCompanyCache();
  clearCurrencyCache();
  clearCustomerNameCache();
  // مانده‌های افتتاحیه‌ای که در بکاپ جدول دارند ولی قید استیتمنت نداشتند.
  try { await ensureOpeningBalanceStatements(true); } catch (e) { console.warn("opening balance repair", e); }
  try { await ensureTradeStatements(true); } catch (e) { console.warn("trade statements repair", e); }
  } catch (e) {
    try { await db().rollback(); } catch { /* noop */ }
    try { await db().persist(); } catch { /* noop */ }
    releaseTx();
    throw e;
  }

  onProgress?.({ phase: "finalize", percent: 96, rows: importedRows, totalRows, message: "نهایی‌سازی و بازسازی ایندکس‌ها…" });
  try {
    await run("PRAGMA optimize");
  } catch { /* optional */ }
  await db().persist();
  onProgress?.({ phase: "finalize", percent: 100, rows: importedRows, totalRows, message: "وارد‌سازی کامل شد" });

  return {
    tables: tableCount,
    rows: importedRows,
    skipped,
    errors: errors.slice(0, 40),
    unknownTables: [...unknownTables],
    durationMs: Date.now() - started,
    sourceRows,
  };
}

/** خواندن فایل به‌صورت متن با تشخیص UTF-8/UTF-16 */
export async function readSqlFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 4));
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf).replace(/^\uFEFF/, "");
  if (head[0] === 0xfe && head[1] === 0xff) {
    const swapped = new Uint8Array(buf);
    for (let i = 0; i + 1 < swapped.length; i += 2) { const t = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = t; }
    return new TextDecoder("utf-16le").decode(swapped).replace(/^\uFEFF/, "");
  }
  return new TextDecoder("utf-8").decode(buf).replace(/^\uFEFF/, "");
}

/* ------------------------------------------------------------------ */
/* وارد‌سازی جریانی برای فایل‌های چند گیگابایتی                        */
/* ------------------------------------------------------------------ */

/**
 * تقسیم‌کنندهٔ SQL به‌صورت تکه‌تکه. برخلاف `statements(text)` کل فایل را
 * در حافظه نگه نمی‌دارد؛ هر دستور به‌محض کامل شدن تحویل داده می‌شود.
 */
class SqlStatementSplitter {
  private buf = "";
  private quote: string | null = null;
  private escape = false;
  private lineComment = false;
  private blockComment = false;
  private started = false;

  push(chunk: string): string[] {
    const out: string[] = [];
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      const n = chunk[i + 1];

      if (this.lineComment) {
        if (c === "\n") { this.lineComment = false; this.buf += "\n"; }
        continue;
      }
      if (this.blockComment) {
        if (c === "*" && n === "/") { i++; this.blockComment = false; this.buf += " "; }
        continue;
      }
      if (this.quote) {
        this.buf += c;
        if (this.escape) { this.escape = false; continue; }
        if (c === "\\" && this.quote !== "`") { this.escape = true; continue; }
        if (c === this.quote) {
          if (n === this.quote) { this.buf += n; i++; continue; }
          this.quote = null;
        }
        continue;
      }
      if (c === "-" && n === "-") { i++; this.lineComment = true; continue; }
      if (c === "#") { this.lineComment = true; continue; }
      if (c === "/" && n === "*") { i++; this.blockComment = true; continue; }
      if (c === "'" || c === '"' || c === "`") { this.buf += c; this.quote = c; this.started = true; continue; }
      if (c === ";") {
        const sql = this.buf.trim();
        if (sql) out.push(sql);
        this.buf = "";
        this.started = false;
        continue;
      }
      if (!this.started && /\s/.test(c)) { continue; }
      if (c === "\uFEFF" && !this.started) continue;
      this.started = true;
      this.buf += c;
    }
    // جلوگیری از رشد بی‌نهایت حافظه برای فایل‌های بدون semicolon
    if (this.buf.length > 256 * 1024 * 1024) {
      throw new Error("یک دستور SQL بیش از ۲۵۶ مگابایت است و قابل پردازش نیست");
    }
    return out;
  }

  tail(): string {
    const sql = this.buf.trim();
    this.buf = "";
    return sql;
  }
}

/** تبدیل استریم بایت به استریم متن با تشخیص UTF-8/UTF-16 */
async function* decodeChunks(
  stream: ReadableStream<Uint8Array>,
  encoding: string
): AsyncGenerator<string> {
  const decoder = new TextDecoder(encoding);
  const reader = stream.getReader();
  let first = true;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      let text = decoder.decode(value, { stream: true });
      if (first) { text = text.replace(/^\uFEFF/, ""); first = false; }
      if (text) yield text;
    }
    const rest = decoder.decode();
    if (rest) yield rest;
  } finally {
    try { reader.releaseLock(); } catch { /* noop */ }
  }
}

export interface StreamImportOptions {
  replace?: boolean;
  onProgress?: (p: ImportProgress) => void;
  totalBytes?: number;
  encoding?: string;
}

/**
 * وارد‌سازی دامپ SQL بدون خواندن کل فایل در حافظه.
 * برای فایل‌های ده‌ها گیگابایتی روی نسخهٔ دسکتاپ (SQLite) استفاده می‌شود.
 */
async function importSqlStreamInner(
  stream: ReadableStream<Uint8Array>,
  options: StreamImportOptions = {}
): Promise<ImportResult> {
  const started = Date.now();
  const onProgress = options.onProgress;
  const errors: string[] = [];
  const addError = (msg: string) => { if (errors.length < 40) errors.push(msg); };
  const unknownTables = new Set<string>();
  let importedRows = 0;
  let sourceRows = 0;
  let skipped = 0;
  let tableCount = 0;
  let bytesRead = 0;
  const totalBytes = options.totalBytes || 0;
  const rowsByTable = new Map<string, number>();
  const dumpColumns = new Map<string, string[]>();
  const dumpDefs = new Map<string, ColumnDef[]>();

  const releaseTx = await acquireTxLock();
  await db().begin();
  if (options.replace) {
    for (const t of TABLES) {
      try { await run(`DELETE FROM "${t.name}"`); }
      catch (e: any) { addError(`پاک‌سازی ${t.name}: ${String(e?.message || e).slice(0, 120)}`); }
    }
    try { await run(`DELETE FROM sqlite_sequence`); } catch { /* optional */ }
  }

  let pendingTable = "";
  let pendingCols: string[] = [];
  let pendingRows: SqlValue[][] = [];
  let pendingBytes = 0;
  let currentTable = "";
  let lastProgress = 0;

  const flush = async () => {
    if (!pendingTable || !pendingRows.length) return;
    try {
      await insertBatch(pendingTable, pendingCols, pendingRows, !!options.replace);
      importedRows += pendingRows.length;
      rowsByTable.set(pendingTable, (rowsByTable.get(pendingTable) || 0) + pendingRows.length);
    } catch (e: any) {
      throw new Error(`${pendingTable}: ${String(e?.message || e).slice(0, 300)}`);
    }
    pendingRows = [];
    pendingBytes = 0;
  };

  const process = async (sql: string) => {
    const head = sql.slice(0, 80).toUpperCase();
    if (head.startsWith("INSERT") || head.startsWith("REPLACE")) {
      const m = sql.match(/^(?:INSERT|REPLACE)(?:\s+(?:OR\s+\w+))?(?:\s+IGNORE)?\s+INTO\s+(?:`([^`]+)`|"([^"]+)"|'([^']+)'|([A-Za-z0-9_$.]+))\s*(?:\(([^)]*)\))?\s*VALUES\s*/i);
      if (!m) {
        throw new Error(`این خط از بکاپ خوانده نشد و برای جلوگیری از کم‌شدن ریکاردها وارد‌سازی متوقف شد: ${sql.replace(/\s+/g, " ").slice(0, 100)}`);
      }
      const table = m[1] || m[2] || m[3] || m[4] || "";
      if (/^sqlite_/i.test(table)) { skipped++; return; }
      currentTable = table;
      let cols: string[];
      if (m[5]) cols = m[5].split(",").map((c) => c.trim().replace(/[`"]/g, ""));
      else cols = dumpColumns.get(table) ?? (await tableColumns(table));
      if (!cols.length) { throw new Error(`${table}: ستون‌های INSERT مشخص نیست`); }
      const vpos = (m.index ?? 0) + m[0].length;
      const parsed = parseValues(sql, vpos);
      if (!parsed.rows.length) { throw new Error(`${table}: مقدارهای INSERT خوانده نشد`); }
      const expectedTuples = countValueTuples(sql, vpos);
      if (parsed.rows.length !== expectedTuples) {
        throw new Error(`${table}: ${expectedTuples.toLocaleString("fa-AF")} ردیف در دستور بود اما ${parsed.rows.length.toLocaleString("fa-AF")} ردیف خوانده شد`);
      }
      const badRow = parsed.rows.findIndex((r) => r.length !== cols.length);
      if (badRow >= 0) {
        throw new Error(`${table}: ردیف ${badRow + 1} ناقص خوانده شد (${parsed.rows[badRow].length}/${cols.length} ستون)`);
      }
      const defs = dumpDefs.get(table);
      if (defs) await ensureImportedTable(table, defs);
      const normalized = parsed.rows;
      sourceRows += normalized.length;
      if (pendingTable && pendingTable !== table) await flush();
      pendingTable = table;
      pendingCols = cols;
      pendingRows.push(...normalized);
      pendingBytes += normalized.reduce((n: number, r) => n + r.reduce((m: number, v) => m + (v == null ? 0 : String(v).length), 0), 0);
      if (pendingRows.length >= 300 || pendingBytes >= 8 * 1024 * 1024) await flush();
    } else if (/^CREATE\s+TABLE/i.test(sql)) {
      const parsed = parseCreate(sql);
      if (parsed) {
        dumpColumns.set(parsed.name, parsed.columns.map((c) => c.name));
        dumpDefs.set(parsed.name, parsed.columns);
        if (!knownTables.has(parsed.name)) unknownTables.add(parsed.name);
        await ensureImportedTable(parsed.name, parsed.columns);
        tableCount++;
      }
    }
  };

  try {
    const splitter = new SqlStatementSplitter();
    const encoding = options.encoding || "utf-8";
    for await (const text of decodeChunks(stream, encoding)) {
      bytesRead += text.length;
      for (const sql of splitter.push(text)) {
        await process(sql);
        const now = Date.now();
        if (now - lastProgress > 150) {
          lastProgress = now;
          const pct = totalBytes ? Math.min(95, 3 + (bytesRead / totalBytes) * 90) : Math.min(95, 3 + importedRows / 100000);
          onProgress?.({
            phase: "data", percent: Math.round(pct), table: currentTable,
            rows: importedRows, totalRows: 0,
            message: `وارد کردن ${currentTable || "داده‌ها"} — ${importedRows.toLocaleString("fa-AF")} ردیف`,
          });
        }
      }
    }
    const tail = splitter.tail();
    if (tail) await process(tail);
    await flush();

    if (options.replace) {
      for (const [name, expected] of rowsByTable) {
        try {
          const row = await db().all<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`);
          const actual = Number(row[0]?.n ?? 0);
          if (actual < expected) addError(`${name}: فقط ${actual.toLocaleString("fa-AF")} از ${expected.toLocaleString("fa-AF")} ردیف ذخیره شد`);
        } catch (e: any) {
          addError(`${name}: راستی‌آزمایی ناموفق — ${String(e?.message || e).slice(0, 120)}`);
        }
      }
    }
    if (errors.length) throw new Error(`بازیابی ناقص بود و هیچ تغییری ذخیره نشد: ${errors[0]}`);
    await db().commit();
    releaseTx();
    await normalizeStatementVisibility();
    await normalizeImportedDates();
    clearCompanyCache();
    clearCurrencyCache();
    clearCustomerNameCache();
    try { await ensureOpeningBalanceStatements(true); } catch (e) { console.warn("opening balance repair", e); }
    try { await ensureTradeStatements(true); } catch (e) { console.warn("trade statements repair", e); }
  } catch (e) {
    try { await db().rollback(); } catch { /* noop */ }
    try { await db().persist(); } catch { /* noop */ }
    releaseTx();
    throw e;
  }

  onProgress?.({ phase: "finalize", percent: 96, rows: importedRows, totalRows: 0, message: "نهایی‌سازی و بازسازی ایندکس‌ها…" });
  try { await run("PRAGMA optimize"); } catch { /* optional */ }
  await db().persist();
  onProgress?.({ phase: "finalize", percent: 100, rows: importedRows, totalRows: 0, message: "وارد‌سازی کامل شد" });

  return {
    tables: tableCount, rows: importedRows, skipped, errors: errors.slice(0, 40),
    unknownTables: [...unknownTables], durationMs: Date.now() - started,
    sourceRows,
  };
}

/**
 * خواندن و وارد کردن یک فایل SQL از روی دیسک؛ برای فایل بزرگ هیچ‌گاه
 * کل فایل را در یک رشته یا یک ArrayBuffer بار نمی‌کند.
 */
async function importSqlFileInner(file: File, options: StreamImportOptions = {}): Promise<ImportResult> {
  const probeBuf = await file.slice(0, Math.min(file.size, 1024 * 1024)).arrayBuffer();
  const head = new Uint8Array(probeBuf.slice(0, 4));
  const encoding = head[0] === 0xff && head[1] === 0xfe ? "utf-16le"
    : head[0] === 0xfe && head[1] === 0xff ? "utf-16be" : "utf-8";
  const probe = new TextDecoder(encoding).decode(probeBuf).replace(/^\uFEFF/, "");
  if (!probe.trim()) throw new Error("فایل بکاپ خالی یا ناخوانا است");
  if (!/CREATE\s+TABLE|INSERT\s+INTO/i.test(probe)) {
    throw new Error("این فایل یک دامپ SQL معتبر به نظر نمی‌رسد");
  }
  // دامپ قدیمی PHP برای تبدیل ساختار باید یک‌جا خوانده شود؛ این مسیر فقط
  // برای فایل‌های معقول است تا بکاپ‌های چند گیگابایتی هرگز در حافظه decode نشوند.
  if (file.size <= 128 * 1024 * 1024 &&
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?(?:journal_entries|opening_balances|rec_hawala)[`"']?\s*\(/i.test(probe)) {
    const { importLegacySqliteDump } = await import("./legacy");
    return importLegacySqliteDump(await readSqlFile(file), { onProgress: options.onProgress });
  }
  const stream = typeof file.stream === "function"
    ? file.stream() as ReadableStream<Uint8Array>
    : fileSliceStream(file);
  return importSqlStream(stream, { ...options, totalBytes: file.size, encoding });
}

/** استریم بایتی جایگزین برای موتورهایی که File.stream ندارند */
function fileSliceStream(file: File, chunkSize = 4 * 1024 * 1024): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (offset >= file.size) { controller.close(); return; }
      const end = Math.min(file.size, offset + chunkSize);
      try {
        const buf = await file.slice(offset, end).arrayBuffer();
        offset = end;
        controller.enqueue(new Uint8Array(buf));
      } catch (e) { controller.error(e); }
    },
  });
}

/* ------------------------------------------------------------------ */
/* پرچم بازیابی بکاپ — گیت سقف در لایهٔ Rust این مسیرها را رد می‌کند     */
/* ------------------------------------------------------------------ */

export async function importSqlDump(
  rawText: string,
  options: { replace?: boolean; onProgress?: (p: ImportProgress) => void } = {}
): Promise<ImportResult> {
  setRestoreMode(true);
  try {
    return await importSqlDumpInner(rawText, options);
  } finally {
    setRestoreMode(false);
  }
}

export async function importSqlStream(
  stream: ReadableStream<Uint8Array>,
  options: StreamImportOptions = {}
): Promise<ImportResult> {
  setRestoreMode(true);
  try {
    return await importSqlStreamInner(stream, options);
  } finally {
    setRestoreMode(false);
  }
}

export async function importSqlFile(file: File, options: StreamImportOptions = {}): Promise<ImportResult> {
  setRestoreMode(true);
  try {
    return await importSqlFileInner(file, options);
  } finally {
    setRestoreMode(false);
  }
}
