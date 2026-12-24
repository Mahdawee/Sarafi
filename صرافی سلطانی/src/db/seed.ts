import { all, first, getMeta, run, scalar, transaction } from "./database";
import { hashPassword } from "./auth";
import { insertRow, nowSql, todaySql, uid, toNum } from "./util";
import { addDays } from "../lib/jalali";
import {
  createCheque, createExchange, createExpense, createJournal, createReceivedHawala,
  createSentHawala, createTransactions, getCompany, setOpeningBalance, clearCompanyCache,
  clearCurrencyCache, createReceivedHawala as recHawala,
} from "./accounting";

let seeded = false;

/**
 * کاربران ازپیش‌ساخته — روی هر پایگاه‌داده‌ای (تازه، وارداتی، قدیمی) باید
 * موجود باشند تا نام‌های کاربری و رمزهای اعلام‌شده همیشه کار کنند؛
 * اگر نام کاربری از بکاپِ وارداتی از قبل وجود داشته باشد دست نمی‌خوریم.
 * کلید بازیابی (فراموشی رمز) هم برای هر سه حساب تعریف و هش می‌شود.
 */
export const SEED_USERS = [
  { username: "admin", password: "admin123", name: "مدیر سیستم", role: "admin", recovery: "SRF-7K3M-9Q2Z-XW51" },
  { username: "manager", password: "manager123", name: "مدیر شعبه", role: "manager", recovery: "SRF-4B8N-2XK7-RT36" },
  { username: "viewer", password: "viewer123", name: "بیننده", role: "viewer", recovery: "SRF-9C5P-1ZJD-MH84" },
] as const;

async function ensureSeedUsers(): Promise<void> {
  const now = nowSql();
  for (const u of SEED_USERS) {
    const row = await first<any>(`SELECT * FROM users WHERE LOWER(username)=LOWER(?) LIMIT 1`, [u.username]);
    if (!row) {
      await insertRow("users", {
        uid: uid("USR"), name: u.name, username: u.username,
        password: hashPassword(u.password), recovery_hash: hashPassword(u.recovery),
        status: "active", role: u.role, list_type: "white_list",
        is_customer: "no", is_channel: "no", channel_account: "no",
        language: "fa", created_at: now, import_query: "no",
      });
    } else if (!row.recovery_hash) {
      try {
        await run(`UPDATE users SET recovery_hash=? WHERE id=?`, [hashPassword(u.recovery), row.id]);
      } catch { /* ستون در بکاپ قدیمی نیست؛ در بوت بعدی پس از تطبیق اسکیما دوباره */ }
    }
  }
}

export async function ensureSeed(): Promise<void> {
  if (seeded) return;
  // فقط وجود یک مشتری کافی است؛ COUNT(*) روی پایگاه‌دادهٔ بزرگ در هر راه‌اندازی گران است.
  const anyCustomer = await first<{ x: number }>(`SELECT 1 AS x FROM customers LIMIT 1`);
  if (!anyCustomer) {
    // blank_start یعنی کاربر «شروع از صفر» را زده است؛ فقط حساب‌های سیستمی ساخته می‌شوند
    const blank = (await getMeta("blank_start")) === "1";
    await seedBase();
    if (!blank) await seedDemo();
  }
  await ensureSeedUsers();
  // پایان seed — گیت لایسنس/سقف در لایهٔ Rust فقط پس از این علامت فعال می‌شود.
  await run(`INSERT INTO _soltani_meta(k,v) VALUES('seed_done','1') ON CONFLICT(k) DO UPDATE SET v='1'`);
  seeded = true;
}

/** فقط برای آزمون/بازنشانی در همان نشست */
export function resetSeedCache(): void {
  seeded = false;
}

function mulberry32(a: number) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CURRENCIES = [
  { code: "USD", uid: "CRCUSD000000000001", name: "دالر", symbol: "$", high: "yes", afg: "no", rate: 1, db: 1, bs: 1 },
  { code: "AFN", uid: "CRCUSD000000000002", name: "افغانی", symbol: "؋", high: "no", afg: "yes", rate: 72.5, db: 1, bs: 86 },
  { code: "PKR", uid: "CRCUSD000000000003", name: "کلدار", symbol: "₨", high: "no", afg: "no", rate: 277.9, db: 1, bs: 315 },
  { code: "EUR", uid: "CRCUSD000000000004", name: "یورو", symbol: "€", high: "yes", afg: "no", rate: 1.07, db: 1, bs: 1 },
  { code: "AED", uid: "CRCUSD000000000005", name: "درهم", symbol: "د.إ", high: "no", afg: "no", rate: 3.67, db: 1, bs: 1 },
  { code: "TOMAN", uid: "CRCUSD000000000006", name: "تومان", symbol: "تومان", high: "no", afg: "no", rate: 62500, db: 1, bs: 1 },
  { code: "SAR", uid: "CRCUSD000000000007", name: "ریال سعودی", symbol: "﷼", high: "no", afg: "no", rate: 3.75, db: 1, bs: 1 },
  { code: "GBP", uid: "CRCUSD000000000008", name: "پوند", symbol: "£", high: "yes", afg: "no", rate: 0.79, db: 1, bs: 1 },
];

export const CUR = Object.fromEntries(CURRENCIES.map((c) => [c.code, c.uid]));

async function seedBase() {
  const branchUid = uid("BCH");
  const companyUid = uid("CUS");
  const safeUid = uid("CUS");
  const expenseUid = uid("CUS");
  const diffUid = uid("CUS");
  const now = nowSql();
  const adminPw = hashPassword("admin123");
  const managerPw = hashPassword("manager123");
  const viewerPw = hashPassword("viewer123");

  await transaction(async () => {
    // ارزها
    const ccount = Number((await scalar<number>(`SELECT COUNT(*) FROM currencies`)) ?? 0);
    if (ccount === 0) {
      for (const [i, c] of CURRENCIES.entries()) {
        await insertRow("currencies", {
          id: i + 1,
          uid: c.uid,
          name: c.name,
          symbol: c.name,
          built_in: "yes",
          is_hide: "no",
          is_high: c.high,
          is_afghani: c.afg,
          usd_rate: String(c.rate),
          db_rate: String(c.db),
          balancesheet_rate: String(c.bs),
          micro_accounts_rate: String(c.rate),
          micro_accounts_formula: c.high === "yes" ? "multiply" : "divide",
          micro_cash_formula: c.high === "yes" ? "multiply" : "divide",
          micro_cash_rate: String(c.rate),
          balancesheet_formula: c.high === "yes" ? "multiply" : "divide",
          ist_rate: String(c.rate),
          ist_formula: c.high === "yes" ? "multiply" : "divide",
          max_limit: 0,
          created_at: now,
          import_query: "no",
        });
      }
    }

    // شعبه
    await insertRow("branches", {
      uid: branchUid,
      name: "صرافی سلطانی — شعبهٔ مرکزی",
      company_account: companyUid,
      safe_equalance: safeUid,
      address: "کابل، سرای شهزاده، منزل دوم",
      phone_1: "0700000000",
      phone_2: "0780000000",
      central: "yes",
      created_at: now,
      import_query: "no",
    });

    // حساب‌های سیستمی
    await insertRow("customers", {
      uid: companyUid, branch_id: branchUid, firstname: "حساب", lastname: "شرکت",
      account: 1, type: "general", type_h_k: "h", is_customer: "yes",
      built_in: "yes", is_safe_equalance: "no", status: "active",
      address: "کابل", created_at: now, import_query: "no",
    });
    await insertRow("customers", {
      uid: safeUid, branch_id: branchUid, firstname: "Branch Safe", lastname: "Equalance",
      account: 2, type: "general", type_h_k: "h", is_customer: "yes",
      built_in: "yes", is_safe_equalance: "yes", status: "active",
      created_at: now, import_query: "no",
    });
    await insertRow("customers", {
      uid: expenseUid, branch_id: branchUid, firstname: "مصارف", lastname: "عمومی",
      account: 3, type: "expense", is_customer: "yes", built_in: "yes",
      is_safe_equalance: "no", status: "active", created_at: now, import_query: "no",
    });
    await insertRow("customers", {
      uid: diffUid, branch_id: branchUid, firstname: "تفاوت حساب‌ها", lastname: "سیستم",
      account: 4, type: "general", is_customer: "yes", built_in: "yes",
      is_safe_equalance: "no", status: "active", created_at: now, import_query: "no",
    });
    await insertRow("expense_account", { account: expenseUid, branch_id: branchUid, uid: uid("EXPACC"), import_query: "no" });
    await insertRow("general_settings", { uid: branchUid, branch_id: branchUid, records_switch_roznamcha: "all", created_at: now, import_query: "no" });

    // کاربران
    const users = [
      { name: "مدیر سیستم", username: "admin", pw: adminPw, role: "admin" },
      { name: "مدیر شعبه", username: "manager", pw: managerPw, role: "manager" },
      { name: "بیننده", username: "viewer", pw: viewerPw, role: "viewer" },
    ];
    for (const u of users) {
      await insertRow("users", {
        uid: uid("USR"), name: u.name, username: u.username, password: u.pw,
        branch_id: branchUid, status: "active", role: u.role, list_type: "white_list",
        is_customer: "no", is_channel: "no", channel_account: "no",
        language: "fa", created_at: now, import_query: "no",
      });
    }

    // شاخه‌های پیش‌فرض
    for (const name of ["کرایه", "معاشات", "برق و آب", "پذیرایی", "متفرقه"]) {
      await insertRow("expense_categories", { uid: uid("EXPCAT"), name, created_at: now, import_query: "no" });
    }
    for (const name of ["سرمایه اولیه", "سرمایه شرکا", "افزایش سرمایه"]) {
      await insertRow("capital_categories", { uid: uid("CAPCAT"), name, created_at: now, import_query: "no" });
    }
    for (const name of ["قرض بانکی", "قرض تجارتی", "سایر بدهی‌ها"]) {
      await insertRow("liabilities_categories", { uid: uid("LIBCAT"), name, system_defined: "no", created_at: now, import_query: "no" });
    }
    for (const name of ["مالیه معاملات", "مالیه عواید", "مالیه ثابت"]) {
      await insertRow("taxes_categories", { uid: uid("TAXCAT"), name, created_at: now, import_query: "no" });
    }
    await insertRow("calendar_type", { name: "شمسی", uid: uid("CAL"), created_at: now, import_query: "no" });
    await insertRow("theme_direction", { name: "rtl", import_query: "no" });
    await insertRow("theme_settings", { name: "dark", status: "no" });
    await insertRow("font_styling", { uid: uid("FNT"), name: "Vazirmatn", status: "yes", created_at: now, import_query: "no" });
  });
  clearCompanyCache();
  clearCurrencyCache();
}

interface DemoCustomer {
  first: string; last: string; type: string; hk: "h" | "k"; phone?: string; addr?: string;
  comm?: boolean; temp?: boolean;
}

const DEMO_CUSTOMERS: DemoCustomer[] = [
  { first: "احمد شاه", last: "ولید", type: "general", hk: "h", phone: "0700111222", addr: "کابل، کارته سه" },
  { first: "حاجی نعیم", last: "گردیز", type: "sarafi", hk: "h", phone: "0700333444", addr: "پکتیا، گردیز" },
  { first: "شرکت الفتح", last: "تجارتی", type: "general", hk: "k", phone: "0200200300", addr: "کابل، شهرنو" },
  { first: "بانک عزیزی", last: "کابل", type: "bank", hk: "k", phone: "0200909090", addr: "کابل، مرکز" },
  { first: "صرافی هرات", last: "بادمرغان", type: "sarafi", hk: "k", phone: "0790998877", addr: "هرات" },
  { first: "نمایندگی", last: "هرات", type: "rep", hk: "h", phone: "0790887766", addr: "هرات، بازار" },
  { first: "نمایندگی", last: "پکتیا", type: "rep", hk: "h", phone: "0770445566", addr: "پکتیا، گردیز" },
  { first: "عبدالرحمن", last: "حیدری", type: "general", hk: "h", phone: "0788112233", addr: "پروان، چاریکار" },
  { first: "مهتاب", last: "شاه", type: "general", hk: "h", phone: "0777665544", addr: "کابل، خیرخانه" },
  { first: "طلا محمد", last: "خوست", type: "sarafi", hk: "h", phone: "0766332211", addr: "خوست، مرکز" },
  { first: "حکمت", last: "صمد", type: "general", hk: "h", phone: "0700998877", addr: "کابل، ده‌بوری" },
  { first: "محمد گل", last: "خوست", type: "general", hk: "h", phone: "0744556677", addr: "خوست" },
  { first: "کمال", last: "حسن", type: "general", hk: "h", phone: "0788776655", addr: "کابل" },
  { first: "اختر محمد", last: "ننگرهار", type: "general", hk: "h", phone: "0700223344", addr: "ننگرهار، جلال‌آباد" },
  { first: "ملا بشیر", last: "کندز", type: "general", hk: "h", phone: "0788990011", addr: "کندز" },
  { first: "شركت نور", last: "لوژستیک", type: "general", hk: "k", phone: "0200300400", addr: "کابل، سرای شهزاده" },
  { first: "کارمند", last: "فروشگاه", type: "employee", hk: "h", phone: "0700778899", addr: "کابل", comm: true },
  { first: "مشتری", last: "موقت", type: "general", hk: "h", phone: "0700001122", addr: "کابل", temp: true },
];

async function seedDemo() {
  const demoFlag = await first<{ n: number }>(`SELECT COUNT(*) AS n FROM customers`);
  if (Number(demoFlag?.n ?? 0) > 4) return;
  const branch = String((await first<any>(`SELECT uid FROM branches ORDER BY id LIMIT 1`))?.uid ?? "");
  const company = await getCompany();
  const now = nowSql();
  const rnd = mulberry32(20260328);
  const pick = <T>(arr: T[]): T => arr[Math.floor(rnd() * arr.length)];
  const between = (a: number, b: number) => Math.round(a + rnd() * (b - a));
  const custUids: { uid: string; name: string; type: string }[] = [];
  const today = new Date();

  for (const [i, c] of DEMO_CUSTOMERS.entries()) {
    const cu = uid("CUS");
    const name = `${c.first} ${c.last}`.trim();
    await insertRow("customers", {
      uid: cu,
      branch_id: branch,
      firstname: c.first,
      lastname: c.last,
      phone: c.phone || null,
      address: c.addr || null,
      account: i + 10,
      type: c.type,
      type_h_k: c.hk,
      is_customer: "yes",
      is_commission: c.comm ? "yes" : "no",
      is_temporary: c.temp ? "yes" : "no",
      built_in: "no",
      is_safe_equalance: "no",
      status: "active",
      created_at: now,
      user_name: "مدیر سیستم",
      import_query: "no",
    });
    custUids.push({ uid: cu, name, type: c.type });
  }

  // مانده‌های افتتاحیه برای چند حساب
  const ob = [
    [0, CUR.USD, 0, 1200], [0, CUR.AFN, 24000, 0],
    [1, CUR.USD, 0, 18000], [1, CUR.PKR, 0, 150000],
    [2, CUR.USD, 3500, 0], [3, CUR.USD, 0, 9500],
    [5, CUR.USD, 0, 4200], [6, CUR.AFN, 30000, 0],
  ] as const;
  for (const [idx, cur, d, c] of ob) {
    await setOpeningBalance(custUids[idx].uid, cur, d, c);
  }

  // ژورنال — ۴۲ سند در ۷۵ روز گذشته
  const descriptions = [
    "رسیدگی نقدی — فروش دالر", "بردگی — خرید کلدار", "رسیدگی از مشتری", "بردگی به مشتری",
    "تسویه حساب هفته", "رسیدگی حوالهٔ داخلی", "خرید و فروش اسعار", "پرداخت قرض",
  ];
  const journals: any[] = [];
  for (let i = 0; i < 42; i++) {
    const cu = pick(custUids);
    const curCode = pick(["USD", "AFN", "PKR", "USD", "AFN"]);
    const cur = CUR[curCode as keyof typeof CUR];
    const amount = curCode === "USD" ? between(60, 4500) : curCode === "AFN" ? between(5000, 250000) : between(10000, 600000);
    const credit = rnd() > 0.45;
    journals.push({
      date: addDays(todaySql(today), -between(0, 75)),
      transType: credit ? "credit" : "debit",
      account: cu.uid,
      currency: cur,
      amount,
      description: `${descriptions[i % descriptions.length]} — ${cu.name}`,
      mashkok: i % 17 === 0,
      comm: i % 11 === 0,
    });
  }
  await createJournal(journals);

  // حواله‌های ارسالی
  const reps = custUids.filter((c) => c.type === "rep");
  for (let i = 0; i < 6; i++) {
    const curCode = i % 2 ? "AFN" : "USD";
    const cur = CUR[curCode as keyof typeof CUR];
    const amt = curCode === "USD" ? between(500, 4000) : between(20000, 180000);
    await createSentHawala([{
      date: addDays(todaySql(today), -between(1, 45)),
      hawalaType: "sent_hawala_cash",
      hawalaNum: String(1000 + i),
      sender: pick(["احمد شاه ولید", "شرکت الفتح", "حاجی نعیم", "کمال حسن"]),
      receiver: pick(["عبدالرحمن حیدری", "مهتاب شاه", "طلا محمد", "محمد گل"]),
      sendCurrency: cur, sendAmount: amt, recCurrency: cur, recAmount: amt,
      rate: 1, province: pick(["هرات", "پکتیا", "کابل", "خوست"]),
      creditCommissionCurrency: cur,
      creditCommission: curCode === "USD" ? between(5, 35) : between(200, 1200),
      description: "حوالهٔ ارسالی از صندوق",
    }]);
  }
  for (let i = 0; i < 4; i++) {
    const cu = pick(custUids.filter((c) => c.type !== "rep"));
    await createSentHawala([{
      date: addDays(todaySql(today), -between(2, 50)),
      hawalaType: "sent_hawala_account",
      fromAccount: cu.uid,
      toAccount: pick(reps).uid,
      hawalaNum: String(2000 + i),
      sender: cu.name,
      receiver: "گیرندهٔ حواله",
      sendCurrency: CUR.USD, sendAmount: between(100, 1500),
      recCurrency: CUR.USD, recAmount: between(100, 1500), rate: 1,
      province: "کابل", description: "حواله از حساب مشتری",
    }]);
  }

  // حواله‌های دریافتی
  for (let i = 0; i < 6; i++) {
    const rep = pick(reps);
    const curCode = i % 2 ? "AFN" : "USD";
    const cur = CUR[curCode as keyof typeof CUR];
    const amt = curCode === "USD" ? between(300, 3000) : between(20000, 160000);
    await createReceivedHawala([{
      date: addDays(todaySql(today), -between(0, 30)),
      recHawalaType: "rec_hawala_with_account",
      fromAccount: rep.uid,
      toAccount: i % 3 === 0 ? company.uid : pick(custUids.filter((c) => c.type !== "rep")).uid,
      hawalaNum: String(500 + i),
      sender: pick(["خیال", "ویس احمدزی", "نصرالله", "شاه ولی"]),
      receiver: pick(["حسین علی", "عبدالله", "زلمی", "نجیب‌الله"]),
      sendCurrency: cur, sendAmount: amt,
      recCurrency: cur, recAmount: amt,
      rate: 1,
      commissionCurrency: cur,
      commission: curCode === "USD" ? between(3, 20) : between(100, 800),
      status: i < 3 ? "passed" : "pending",
      province: pick(["پکتیا", "هرات", "کابل", "خوست"]),
      description: "حوالهٔ دریافتی از نمایندگی",
    }]);
  }

  // تبادله
  for (let i = 0; i < 5; i++) {
    const usd = between(100, 2500);
    const rate = 72.5 + (rnd() - 0.5) * 0.6;
    await createExchange([{
      date: addDays(todaySql(today), -between(0, 40)),
      exchangeType: i < 3 ? "cash_exchange" : "account_exchange",
      purchaseCurrency: CUR.USD,
      saleCurrency: CUR.AFN,
      purchaseAmount: usd,
      saleAmount: Math.round(usd * rate),
      rate,
      purchaseAccount: i < 3 ? company.uid : pick(custUids).uid,
      saleAccount: i < 3 ? company.uid : pick(custUids).uid,
      description: i < 3 ? "تبادلهٔ نقدی دالر به افغانی" : "تبادله از حساب مشتری",
      salePurchase: i < 3 ? "purchase" : "purchase",
    }]);
  }

  // انتقالات
  for (let i = 0; i < 5; i++) {
    const a = pick(custUids);
    let b = pick(custUids);
    while (b.uid === a.uid) b = pick(custUids);
    const curCode = i % 2 ? "AFN" : "USD";
    await createTransactions([{
      date: addDays(todaySql(today), -between(0, 25)),
      currency: CUR[curCode as keyof typeof CUR],
      amount: curCode === "USD" ? between(50, 900) : between(5000, 50000),
      fromAccount: a.uid, toAccount: b.uid,
      fromCommission: curCode === "USD" ? between(1, 8) : between(50, 300),
      toCommission: curCode === "USD" ? between(1, 8) : between(50, 300),
      description: "انتقال بین حساب‌ها",
      status: i < 2 ? "pending" : "approved",
    }]);
  }

  // چک‌ها
  for (let i = 0; i < 3; i++) {
    await createCheque({
      date: addDays(todaySql(today), between(0, 20)),
      num: `CH-${1200 + i}`,
      account: pick(custUids).uid,
      currency: CUR.USD,
      amount: between(200, 3500),
      description: "چک تضمینی",
      status: "pending",
    });
  }

  // مصارف
  const cats = ["کرایه", "معاشات", "برق و آب", "پذیرایی", "متفرقه"];
  for (let i = 0; i < 5; i++) {
    await createExpense({
      date: addDays(todaySql(today), -between(0, 30)),
      category: cats[i],
      currency: i % 2 ? CUR.AFN : CUR.USD,
      amount: i % 2 ? between(2000, 20000) : between(20, 300),
      description: `${cats[i]} ماه جاری`,
      recipient: pick(["مالک سرای", "کارمندان", "برشنا شرکت", "مهمانان"]),
    });
  }

  // سرمایه / بدهی / دارایی / مالیه
  await insertRow("capital", {
    uid: uid("CAP"), branch_id: branch, event_date: addDays(todaySql(today), -60),
    category: "سرمایه اولیه", category_name: "سرمایه اولیه", currency: CUR.USD,
    currency_name: "دالر", currency_symbol: "$", amount: 250000,
    details: "سرمایهٔ اولیهٔ صرافی", user_name: "مدیر سیستم", created_at: now, import_query: "no",
  });
  await insertRow("capital", {
    uid: uid("CAP"), branch_id: branch, event_date: addDays(todaySql(today), -15),
    category: "افزایش سرمایه", category_name: "افزایش سرمایه", currency: CUR.USD,
    currency_name: "دالر", currency_symbol: "$", amount: 50000,
    details: "افزایش سرمایه توسط شرکا", user_name: "مدیر سیستم", created_at: now, import_query: "no",
  });
  await insertRow("liabilities", {
    uid: uid("LIB"), branch_id: branch, event_date: addDays(todaySql(today), -40),
    category: "قرض بانکی", category_name: "قرض بانکی", currency: CUR.USD,
    currency_name: "دالر", currency_symbol: "$", amount: 80000,
    details: "قرض از بانک عزیزی", user_name: "مدیر سیستم", created_at: now, import_query: "no",
  });
  await insertRow("assets", {
    uid: uid("AST"), branch_id: branch, event_date: addDays(todaySql(today), -90),
    name: "منزل صرافی", type: "ثابت", category: "ملک", currency: CUR.USD,
    currency_name: "دالر", currency_symbol: "$", rate: 65000, kahish_rate: 2,
    details: "ملک دفتر مرکزی", user_name: "مدیر سیستم", created_at: now, import_query: "no",
  });
  await insertRow("assets", {
    uid: uid("AST"), branch_id: branch, event_date: addDays(todaySql(today), -30),
    name: "موتر انتقال پول", type: "ثابت", category: "وسایط", currency: CUR.USD,
    currency_name: "دالر", currency_symbol: "$", rate: 18000, kahish_rate: 5,
    details: "موتر تویوتا", user_name: "مدیر سیستم", created_at: now, import_query: "no",
  });
  await insertRow("taxes", {
    uid: uid("TAX"), branch_id: branch, event_date: addDays(todaySql(today), -10),
    category: "مالیه معاملات", category_name: "مالیه معاملات", currency: CUR.AFN,
    currency_name: "افغانی", currency_symbol: "؋", amount: 12000,
    details: "مالیهٔ سه ماه", user_name: "مدیر سیستم", created_at: now, import_query: "no",
  });
  await insertRow("employees", {
    uid: uid("EMP"), branch_id: branch, name: "وحیدالله", last_name: "سلطانی",
    mobile: "0700000000", nic: "1401-0000-0000", position: "مدیر عامل",
    currency: CUR.AFN, salary: 45000, created_at: now, import_query: "no",
  });
  await insertRow("share_holders", {
    uid: uid("SHR"), branch_id: branch, name: "وحیدالله", last_name: "سلطانی",
    mobile: "0700000000", percentage: "60", created_at: now, import_query: "no",
  });
  await insertRow("partners", { uid: uid("PRT"), branch_id: branch, name: "شریک تجارتی", created_at: now, import_query: "no" });

  const snap: Record<string, number[]> = {};
  for (const t of ["customers", "journal", "sent_hawala", "recieved_hawala", "transactions", "cheques"]) {
    const rows = await all<{ id: number }>(`SELECT id FROM "${t}"`);
    snap[t] = rows.map((r) => Number(r.id));
  }
  await run(`INSERT INTO _soltani_meta(k,v) VALUES('demo_rows',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, [JSON.stringify(snap)]);

  await run(`INSERT INTO _soltani_meta(k,v) VALUES('demo_seeded','1') ON CONFLICT(k) DO UPDATE SET v='1'`);
  await run(`INSERT INTO _soltani_meta(k,v) VALUES('company_uid',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, [company.uid]);
}
