/**
 * خروجی بیلانس برای سایت ناظران (فقط خواندنی، رمزنگاری‌شده).
 *
 * - فقط خواندن: هیچ دستور نوشتنی روی پایگاه‌داده اجرا نمی‌شود.
 * - فقط فیلدهای لازم: نام، شماره حساب، پرچم متفرقه، ارز و مبلغ. تلفن، تذکره، رمز کاربری،
 *   شرح تراکنش و هر فیلد دیگر هرگز در خروجی نیست.
 * - همهٔ مشتریان در خروجی‌اند، از جمله مشتریان متفرقه (temporary).
 *   فقط حساب‌های سیستمی (built_in = yes) و حساب خود شرکت حذف می‌شوند، چون مشتری نیستند.
 * - مانده‌ها دقیقاً با فرمول برنامه محاسبه می‌شوند: بدهکار − بستانکار، به تفکیک ارز.
 *   ارزها هرگز با هم جمع نمی‌شوند.
 * - قالب و پارامترها با سایت supervisor-site یکسان است:
 *   sarafi-supervisor-v1، PBKDF2-SHA256 با ۲۰۰ هزار تکرار، AES-GCM ۲۵۶ بیتی.
 */
import { all } from "../db/database";
import { getCompany } from "../db/accounting";
import { toNum } from "../db/util";

export const SUPERVISOR_FORMAT = "sarafi-supervisor-v1";
export const SUPERVISOR_ITERATIONS = 200_000;
export const MIN_PASSPHRASE_LENGTH = 5;

export interface SupervisorCurrency {
  code: string;
  name: string;
  symbol: string;
}

export interface SupervisorCustomer {
  account: string;
  name: string;
  /** مشتری متفرقه (موقت) است */
  temporary: boolean;
  /** مثبت = بنام (مشتری بدهکار)، منفی = جمع (مشتری طلبکار) */
  balances: Array<{ code: string; amount: number }>;
}

export interface SupervisorSnapshot {
  generated_at: string;
  currencies: SupervisorCurrency[];
  customers: SupervisorCustomer[];
}

export interface SupervisorDocument {
  format: typeof SUPERVISOR_FORMAT;
  updated_at: string;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; iv: string };
  data: string;
}

const EPS = 0.005;

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** تهیهٔ تصویر بیلانس از پایگاه‌داده (فقط خواندن). */
export async function buildSupervisorSnapshot(now: Date = new Date()): Promise<SupervisorSnapshot> {
  const company = await getCompany();

  const cur = await all<any>(`SELECT uid, name, symbol FROM currencies ORDER BY id`);
  const currencies: SupervisorCurrency[] = cur.map((c) => ({
    code: String(c.uid),
    name: String(c.name ?? ""),
    symbol: String(c.symbol ?? ""),
  }));

  const customers = await all<any>(
    `SELECT uid, account, firstname, lastname, business_name, COALESCE(is_temporary,'no') AS is_temporary
       FROM customers
      WHERE COALESCE(built_in,'no')<>'yes'
        AND uid<>?
      ORDER BY account, id`,
    [company.uid]
  );

  const sums = await all<any>(
    `SELECT s.customer AS cust, s.currency AS cur,
            SUM(CAST(s.debit AS REAL)) AS d, SUM(CAST(s.credit AS REAL)) AS c
       FROM statement s
       JOIN customers k ON k.uid = s.customer
      WHERE s.customer<>?
        AND COALESCE(k.built_in,'no')<>'yes'
      GROUP BY s.customer, s.currency`,
    [company.uid]
  );
  const byCust = new Map<string, Map<string, number>>();
  for (const r of sums) {
    const net = toNum(r.d) - toNum(r.c);
    let m = byCust.get(String(r.cust));
    if (!m) byCust.set(String(r.cust), (m = new Map()));
    m.set(String(r.cur), (m.get(String(r.cur)) ?? 0) + net);
  }

  const out: SupervisorCustomer[] = customers.map((c) => {
    const name = `${c.firstname ?? ""} ${c.lastname ?? ""}`.replace(/\s+/g, " ").trim()
      || String(c.business_name ?? "").trim()
      || "—";
    const m = byCust.get(String(c.uid)) ?? new Map<string, number>();
    const balances: Array<{ code: string; amount: number }> = [];
    for (const [code, net] of m) {
      if (Math.abs(net) < EPS) continue;
      balances.push({ code, amount: round2(net) });
    }
    return {
      account: String(c.account ?? c.uid),
      name,
      temporary: String(c.is_temporary) === "yes",
      balances,
    };
  });

  return {
    generated_at: now.toISOString(),
    currencies,
    customers: out,
  };
}

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
};

/** رمزنگاری تصویر بیلانس با رمز ناظر. خروجی همان قالبی است که سایت می‌خواند. */
export async function encryptSnapshot(snapshot: SupervisorSnapshot, passphrase: string, now: Date = new Date()): Promise<SupervisorDocument> {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`رمز ناظر باید حداقل ${MIN_PASSPHRASE_LENGTH} نویسه باشد.`);
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("رمزنگاری در این محیط در دسترس نیست.");

  const enc = new TextEncoder();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const baseKey = await subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const key = await subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: SUPERVISOR_ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );
  const ct = await subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(snapshot)));
  return {
    format: SUPERVISOR_FORMAT,
    updated_at: now.toISOString(),
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: SUPERVISOR_ITERATIONS, salt: b64(salt) },
    cipher: { name: "AES-GCM", iv: b64(iv) },
    data: b64(ct),
  };
}

/** دو فایلی که سایت استفاده می‌کند: نسخهٔ اسکریپتی (برای file://) و JSON. */
export function renderSiteFiles(doc: SupervisorDocument): { js: string; json: string } {
  const json = JSON.stringify(doc, null, 2) + "\n";
  const js = "window.SARAFI_DATA = " + JSON.stringify(doc) + ";\n";
  return { js, json };
}
