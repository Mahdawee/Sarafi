import { getLetterhead } from "./letterhead";
import { todayDisplayTime } from "./jalali";

/**
 * چاپ تمیز: فقط جدول‌های همان صفحه (با فیلترهای فعال) در یک سند مستقل چاپ می‌شوند.
 * هدر/بنر برنامه، فیلترها و ستون‌های عملیات حذف می‌شوند و هر ۲۰ ردیف یک صفحه می‌شود.
 */
const ROOT_ID = "print-root";
const ROWS_PER_PAGE = 20;
let cleanupTimer: number | undefined;

export interface PrintOptions {
  title: string;
  subtitle?: string;
  /** عنصر صفحه یا جدول؛ خالی = کل صفحهٔ جاری */
  scope?: HTMLElement | null;
  /** برای تست/موارد خاص؛ پیش‌فرض ۲۰ ردیف */
  rowsPerPage?: number;
  meta?: string[];
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function text(value?: string | null): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function pageScope(scope?: HTMLElement | null): HTMLElement | null {
  if (scope && scope.isConnected) return scope;
  return document.querySelector<HTMLElement>(".page");
}

function tableIn(scope: HTMLElement): HTMLTableElement[] {
  const tables = scope.matches("table.tbl")
    ? [scope as HTMLTableElement]
    : [...scope.querySelectorAll<HTMLTableElement>("table.tbl")];
  return tables.filter((table) => {
    const rows = [...table.tBodies].flatMap((body) => [...body.rows]);
    return rows.some((row) => !row.classList.contains("row-hidden"));
  });
}

function tableHeading(table: HTMLTableElement): string {
  const card = table.closest(".card");
  return text(card?.querySelector(".card-head h3, .card-head h2")?.textContent);
}

function filterSummary(scope: HTMLElement): string {
  const card = scope.closest(".card");
  const candidates = [scope, card, document.querySelector<HTMLElement>(".page")].filter(Boolean) as HTMLElement[];
  const toolbar = candidates.map((node) => node.querySelector<HTMLElement>(".toolbar")).find(Boolean);
  if (!toolbar) return "";
  const values: string[] = [];
  toolbar.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
    if (input.type === "checkbox" || input.type === "radio" || input.type === "file" || input.type === "hidden") return;
    const value = text(input.value);
    if (!value || /^همه\b/.test(value)) return;
    const label = text(input.getAttribute("title") || input.getAttribute("aria-label") || input.getAttribute("placeholder"));
    values.push(label ? `${label}: ${value}` : value);
  });
  toolbar.querySelectorAll<HTMLSelectElement>("select").forEach((select) => {
    if (select.closest(".pagination")) return;
    const selected = select.selectedOptions[0]?.textContent;
    if (!selected || /^همه\b/.test(text(selected))) return;
    const label = text(select.getAttribute("aria-label") || select.getAttribute("title"));
    values.push(label ? `${label}: ${text(selected)}` : text(selected));
  });
  return [...new Set(values)].join(" · ");
}

function removeColumn(table: HTMLTableElement, index: number): void {
  if (index < 0) return;
  for (const row of [...table.querySelectorAll("tr")]) {
    let position = 0;
    for (const cell of [...row.cells]) {
      const span = Math.max(1, cell.colSpan || 1);
      if (index >= position && index < position + span) {
        if (span === 1) cell.remove();
        else cell.colSpan = span - 1;
        break;
      }
      position += span;
    }
  }
  table.querySelectorAll("colgroup").forEach((group) => {
    const column = [...group.children][index];
    if (column) column.remove();
  });
}

function prepareTable(source: HTMLTableElement): HTMLTableElement {
  const table = source.cloneNode(true) as HTMLTableElement;
  table.removeAttribute("style");
  table.querySelectorAll("colgroup").forEach((group) => group.remove());

  // شمارهٔ ردیف جای چک‌باکس انتخاب/ملاحظه شود؛ ستون عملیات در چاپ معنا ندارد.
  [...table.tBodies].forEach((body) => {
    [...body.rows].forEach((row, index) => {
      row.querySelectorAll<HTMLInputElement>("input[type=checkbox], input[type=radio]").forEach((input) => {
        const cell = input.closest("td");
        if (cell && !text(cell.textContent)) cell.textContent = String(index + 1);
        input.remove();
      });
    });
  });

  const header = table.tHead?.rows[0];
  const actionIndex = header
    ? [...header.cells].findIndex((cell) => /عملیات|عمليات/.test(text(cell.textContent)))
    : -1;
  removeColumn(table, actionIndex);

  table.querySelectorAll("button, input, select, textarea, .tbl-act, .roz-cash-actions, .col-menu-btn, .export-tools, .pagination")
    .forEach((node) => node.remove());

  // جدول‌های پهن روی کاغذ باید در عرض A4 فشرده شوند، نه اینکه از لبه بیرون بزنند.
  if ((table.tHead?.rows[0]?.cells.length || 0) > 8) table.classList.add("print-wide");

  // عرض‌های دستی برای چاپ کاغذی آزاد می‌شوند تا سند در A4 عمودی جا شود.
  table.querySelectorAll<HTMLElement>("th, td").forEach((cell) => {
    cell.style.removeProperty("width");
    cell.style.removeProperty("min-width");
    cell.style.removeProperty("max-width");
    cell.style.removeProperty("white-space");
  });
  return table;
}

function appendHeader(root: HTMLElement, options: PrintOptions): void {
  const lh = getLetterhead();
  const header = make("header", "print-sheet-head");
  const logo = make("img", "print-logo");
  logo.src = lh.logo || `${import.meta.env.BASE_URL}logo-mark.svg`;
  logo.alt = "";
  header.append(logo);

  const copy = make("div", "print-copy");
  const brand = make("b");
  brand.textContent = lh.name || "صرافی سلطانی";
  copy.append(brand);
  const sub = make("span");
  sub.textContent = options.subtitle || lh.subtitle || "خدمات صرافی، حواله و تبدیل اسعار";
  copy.append(sub);
  const contact = text([lh.address, lh.phone, lh.email].filter(Boolean).join(" · "));
  if (contact) {
    const small = make("small");
    small.textContent = contact;
    copy.append(small);
  }
  header.append(copy);

  const meta = make("div", "print-meta");
  const title = make("b");
  title.textContent = options.title;
  meta.append(title);
  const date = make("span");
  date.textContent = `تاریخ چاپ: ${todayDisplayTime()}`;
  meta.append(date);
  for (const line of options.meta || []) {
    if (!text(line)) continue;
    const span = make("span");
    span.textContent = line;
    meta.append(span);
  }
  header.append(meta);
  root.append(header);

  const filters = filterSummary(pageScope(options.scope) || document.body);
  if (filters) {
    const bar = make("div", "print-filters");
    const label = make("b");
    label.textContent = "فیلترها:";
    bar.append(label, document.createTextNode(` ${filters}`));
    root.append(bar);
  }
}

interface Group {
  table: HTMLTableElement;
  head: HTMLTableSectionElement | null;
  foot: HTMLTableSectionElement | null;
  rows: HTMLTableRowElement[];
  heading: string;
  firstOfTable: boolean;
  lastOfTable: boolean;
}

/**
 * سند چاپ را در body می‌سازد (بدون باز کردن پنجرهٔ چاپ) تا هم دکمه‌های چاپ
 * و هم Ctrl+P مرورگر از همان خروجی تمیز استفاده کنند.
 */
export function preparePrint(options: PrintOptions): void {
  cleanupPrint();
  const scope = pageScope(options.scope);
  if (!scope) return;
  const tables = tableIn(scope);
  if (!tables.length) return;

  const perPage = Math.max(1, options.rowsPerPage || ROWS_PER_PAGE);
  const groups: Group[] = [];
  for (const source of tables) {
    const table = prepareTable(source);
    const head = table.tHead ? table.tHead.cloneNode(true) as HTMLTableSectionElement : null;
    const foot = table.tFoot ? table.tFoot.cloneNode(true) as HTMLTableSectionElement : null;
    const rows = [...table.tBodies].flatMap((body) => [...body.rows])
      .filter((row) => !row.classList.contains("row-hidden"));
    const base = table.cloneNode(false) as HTMLTableElement;
    const heading = tableHeading(source);
    for (let start = 0; start < rows.length; start += perPage) {
      groups.push({
        table: base,
        head,
        foot,
        rows: rows.slice(start, start + perPage).map((row) => row.cloneNode(true) as HTMLTableRowElement),
        heading,
        firstOfTable: start === 0,
        lastOfTable: start + perPage >= rows.length,
      });
    }
  }
  if (!groups.length) return;

  const root = make("div", "print-sheet");
  root.id = ROOT_ID;
  root.dir = document.documentElement.dir || "rtl";
  appendHeader(root, options);

  const total = groups.length;
  groups.forEach((group, index) => {
    const page = make("section", "print-table-page");
    if (index > 0) {
      const run = make("div", "print-run-head");
      const runTitle = make("b");
      runTitle.textContent = options.title;
      const runSub = make("span");
      runSub.textContent = options.subtitle || "";
      run.append(runTitle, runSub);
      page.append(run);
    }
    if (group.firstOfTable && group.heading && group.heading !== options.title) {
      const sectionTitle = make("h2", "print-section-title");
      sectionTitle.textContent = group.heading;
      page.append(sectionTitle);
    }

    const table = group.table.cloneNode(false) as HTMLTableElement;
    if (group.head) table.append(group.head.cloneNode(true));
    const body = make("tbody");
    group.rows.forEach((row) => body.append(row));
    table.append(body);
    if (group.lastOfTable && group.foot) table.append(group.foot.cloneNode(true));
    page.append(table);

    const foot = make("div", "print-page-foot");
    const footTitle = make("span");
    footTitle.textContent = options.title;
    const pageNo = make("span");
    pageNo.textContent = `صفحه ${(index + 1).toLocaleString("fa-AF")} از ${total.toLocaleString("fa-AF")}`;
    foot.append(footTitle, pageNo);
    page.append(foot);
    root.append(page);
  });

  document.body.append(root);
  document.body.classList.add("has-print-root");
  window.addEventListener("afterprint", cleanupPrint, { once: true });
  cleanupTimer = window.setTimeout(cleanupPrint, 60000);
}

export function cleanupPrint(): void {
  if (cleanupTimer !== undefined) {
    window.clearTimeout(cleanupTimer);
    cleanupTimer = undefined;
  }
  document.getElementById(ROOT_ID)?.remove();
  document.body.classList.remove("has-print-root");
}

/** چاپ در اندروید از پل بومی استفاده می‌کند؛ در مرورگر پنجرهٔ چاپ معمول. */
function requestPrint(): void {
  const bridge = (window as unknown as { AndroidPrint?: { printPage?: () => void } }).AndroidPrint;
  if (bridge && typeof bridge.printPage === "function") {
    try { bridge.printPage(); return; } catch { /* fallback */ }
  }
  window.print();
}

/** چاپ فوری همان محدوده؛ برای دکمه‌هایی که scope دقیق دارند. */
export function printContent(options: PrintOptions): void {
  preparePrint(options);
  requestPrint();
}

/** دکمه‌های چاپ صفحات: عنوان و محدودهٔ صفحه را خودکار پیدا می‌کند. */
export function printPage(options: Partial<PrintOptions> = {}): void {
  const scope = pageScope(options.scope);
  if (!scope) {
    requestPrint();
    return;
  }
  const pageHead = document.querySelector<HTMLElement>(".page-head");
  const title = options.title
    || text(pageHead?.querySelector(".title")?.textContent)
    || "گزارش صرافی";
  const subtitle = options.subtitle
    || text(pageHead?.querySelector(".desc")?.textContent)
    || "";
  preparePrint({ ...options, title, subtitle, scope });
  requestPrint();
}
