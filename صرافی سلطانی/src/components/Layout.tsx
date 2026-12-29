import { useEffect, useMemo, useRef, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeftRight, BadgeDollarSign, BarChart3, BookOpen,
  ChevronDown, CreditCard, FileSpreadsheet, LayoutDashboard, LogOut, Menu,
  ReceiptText, Search, Settings, UserCog, Users, Wallet, X,
  CircleDollarSign, ArrowDownUp, Clock3, Plus, Minus, ExternalLink, Eye, Sparkles,
} from "lucide-react";
import { useApp, loadCustomersForPicker } from "../state/app";
import { logout } from "../db/auth";
import { isDatabaseReadOnly } from "../db/database";
import { balancesByCurrency, type CurrencyBalance } from "../db/queries";
import { CustomerPicker, Logo, Modal, useToast } from "./ui";
import { LanguageSwitch } from "./LanguageSwitch";
import { ThemeSwitch } from "./ThemeSwitch";
import { fmt, initials } from "../lib/format";
import { todayDisplayTime } from "../lib/jalali";
import { currentZoom, setZoom } from "../lib/prefs";
import { LetterheadBlock } from "./Letterhead";
import { useI18n } from "../i18n/runtime";
import { AutoColumns } from "./AutoColumns";
import { RouteMemory } from "./RouteMemory";
import { cleanupPrint, preparePrint } from "../lib/print";
import { QUICK_ACTIONS, QuickActionModal, type QuickKind } from "./QuickAction";
import { HistoryControls } from "./HistoryControls";
import { openSectionInNewTab } from "../lib/newTab";
import { isUnlimited } from "../license/quota";

function navItems(): any[] {
  return [
    { to: "/", label: "داشبورد", icon: LayoutDashboard, end: true },
    { to: "/roznamcha", label: "روزنامچه", icon: BookOpen },
    { to: "/journal", label: "جمع/بنام", icon: ReceiptText },
    {
      key: "hawala",
      label: "مدیریت حواله",
      icon: ArrowLeftRight,
      items: [
        { to: "/sent", label: "حواله های ارسالی", icon: ArrowLeftRight },
        { to: "/received", label: "حواله های دریافتی", icon: BadgeDollarSign },
      ],
    },
    { to: "/exchange", label: "تبادله اسعار", icon: ArrowDownUp },
    { to: "/customers", label: "مشتریان", icon: Users },
    { to: "/cheques", label: "چک‌ها", icon: CreditCard },
    { to: "/transactions", label: "انتقالات", icon: ArrowLeftRight },
    { to: "/expenses", label: "مصارف", icon: Wallet },
    {
      key: "reports",
      label: "گزارشات",
      icon: FileSpreadsheet,
      items: [
        { to: "/reports", label: "ترازنامه و گزارش‌ها", icon: BarChart3 },
        { to: "/activity", label: "گزارش فعالیت‌ها", icon: Clock3 },
      ],
    },
    { to: "/currencies", label: "اسعار و نرخ‌ها", icon: CircleDollarSign },
    { to: "/users", label: "کاربران سیستم", icon: UserCog, admin: true },
    { to: "/settings", label: "تنظیمات", icon: Settings },
  ];
}

function ZoomControl() {
  const [z, setZ] = useState(currentZoom());
  useEffect(() => {
    const fn = (e: Event) => setZ(Number((e as CustomEvent).detail) || currentZoom());
    window.addEventListener("soltani:zoom", fn);
    return () => window.removeEventListener("soltani:zoom", fn);
  }, []);
  return (
    <div className="zoom-ctrl" title="بزرگ‌نمایی برنامه — Ctrl + چرخ ماوس">
      <button type="button" onClick={() => setZoom(z - 10)} aria-label="کوچک‌تر"><Minus size={13} /></button>
      <button type="button" className="zoom-val" onClick={() => setZoom(100)} title="بازگشت به ۱۰۰٪">{z}٪</button>
      <button type="button" onClick={() => setZoom(z + 10)} aria-label="بزرگ‌تر"><Plus size={13} /></button>
    </div>
  );
}

function titles(): Record<string, { title: string; crumb: string }> {
  return {
  "/": { title: "داشبورد", crumb: "نمای کلی صرافی" },
  "/roznamcha": { title: "روزنامچه", crumb: "دفتر روزانه معاملات" },
  "/journal": { title: "جمع / بنام", crumb: "ژورنال روزنامچه" },
  "/sent": { title: "حوالهٔ ارسالی", crumb: "حواله‌های صادره" },
  "/received": { title: "حوالهٔ دریافتی", crumb: "حواله‌های وارده" },
  "/exchange": { title: "تبادله", crumb: "خرید و فروش اسعار" },
  "/transactions": { title: "انتقالات", crumb: "انتقال بین حساب‌ها" },
  "/customers": { title: "مشتریان", crumb: "حساب‌ها و استیتمنت" },
  "/cheques": { title: "چک‌ها", crumb: "چک‌های دریافتنی و پرداختنی" },
  "/expenses": { title: "مصارف", crumb: "هزینه‌های صرافی" },
  "/accounts": { title: "سرمایه و دارایی", crumb: "سرمایه، بدهی، دارایی و مالیه" },
  "/reports": { title: "ترازنامه و سود و زیان", crumb: "گزارش‌های مالی" },
  "/activity": { title: "فعالیت‌ها", crumb: "گزارش عملیات کاربران" },
  "/currencies": { title: "اسعار و نرخ‌ها", crumb: "مدیریت ارزها" },
  "/settings": { title: "تنظیمات", crumb: "تنظیمات برنامه" },
  };
}

/**
 * Enter در فیلدهای یک فرمِ باز (مودال)، اقدام اصلی همان فرم را اجرا می‌کند:
 * اول «افزودن به لیست»، در غیر این صورت «ثبت/ذخیره».
 * فقط وقتی اقدام یکتا و فعال باشد؛ دراپ‌داون‌ها، جستجو، جدول‌ها، فیلد چندخطی
 * و دکمه‌های خطرناک هرگز با Enter اجرا نمی‌شوند.
 */
const ENTER_ACTIONS = [".pill-add", ".btn-primary", ".entry-submit"];
const ENTER_INPUT_TYPES = ["text", "number", "date", "search", "tel", "email", ""];
export function findEnterAction(target: EventTarget | null, e: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "isComposing">): HTMLButtonElement | null {
  if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return null;
  if (!(target instanceof HTMLInputElement)) return null;
  if (!ENTER_INPUT_TYPES.includes(target.type) || target.disabled || target.readOnly) return null;
  if (target.getAttribute("aria-expanded") === "true") return null;
  if (target.closest("table, .toolbar, .search-field, [role=combobox], [role=listbox], [data-no-enter]")) return null;
  const modal = target.closest(".modal");
  if (!modal) return null;
  if (document.querySelector(".date-panel")) return null;
  for (const sel of ENTER_ACTIONS) {
    const btns = Array.from(modal.querySelectorAll<HTMLButtonElement>(sel))
      .filter((b) => !b.disabled && !b.classList.contains("btn-danger") && !b.closest("table"));
    if (btns.length === 1) return btns[0];
    if (btns.length > 1) return null; // مبهم: کاری نکن
  }
  return null;
}

function useEnterSubmitsForm() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const btn = findEnterAction(e.target, e);
      if (btn) { e.preventDefault(); btn.click(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function Layout({ children }: { children: React.ReactNode }) {
  useEnterSubmitsForm();
  const { lang, t } = useI18n();
  const NAV = useMemo(navItems, [lang]);
  const TITLES = useMemo(titles, [lang]);
  const { user, branchName, setUser, revision } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [balanceFor, setBalanceFor] = useState<any | null>(null);
  const [balanceRows, setBalanceRows] = useState<CurrencyBalance[] | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickForm, setQuickForm] = useState<QuickKind | null>(null);
  const [quickPos, setQuickPos] = useState<{ top: number; left: number } | null>(null);
  const quickBtnRef = useRef<HTMLButtonElement>(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  // null = هنوز بررسی نشده؛ false = نسخهٔ آزمایشی (بدون لایسنس)؛ true = نسخهٔ کامل
  const [licensed, setLicensed] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    isUnlimited()
      .then((value) => { if (alive) setLicensed(value); })
      .catch(() => { if (alive) setLicensed(false); });
    return () => { alive = false; };
  }, [location.pathname, revision]);
  const [userMenuPos, setUserMenuPos] = useState<{ top: number; left: number } | null>(null);
  const userBtnRef = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem("soltani.nav.collapsed.v2");
      if (raw) {
        // نسخه‌های قبلی کلید گروه را با متن دری ذخیره می‌کردند؛ به شناسهٔ ثابت تبدیل می‌شود.
        const legacy: Record<string, string> = {
          "روزنامچه": "roznamcha", "مدیریت حواله": "hawala", "مدیریت مشتریان": "customers",
          "تشکیلات اداری": "office", "تراز نامه": "balance", "گزارشات": "reports",
          "مصارف": "expenses", "تنظیمات سیستم": "system",
        };
        const parsed = JSON.parse(raw);
        const migrated: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(parsed || {})) migrated[legacy[k] || k] = !!v;
        return migrated;
      }
    } catch { /* ignore */ }
    return { hawala: true };
  });
  const toggleGroup = (label: string) => setCollapsed((c) => {
    const next = { ...c, [label]: !c[label] };
    try { localStorage.setItem("soltani.nav.collapsed.v2", JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  });

  useEffect(() => { setOpen(false); setQuickOpen(false); setUserMenuOpen(false); }, [location.pathname]);
  const openTab = async (to: string, label: string) => {
    const result = await openSectionInNewTab(to, label);
    if (result === "opened") {
      toast.push(t("بخش در تب جدید باز شد. برای دیدن تغییرات، تب دیگر را تازه‌سازی کنید."), "info");
    } else if (result === "unsupported") {
      toast.push(t("در این نسخه باز کردن تب جدید پشتیبانی نمی‌شود"), "error");
    } else {
      toast.push(t("مرورگر اجازهٔ باز کردن تب جدید را نداد"), "error");
    }
  };
  const currentRoute = `${location.pathname}${location.search}`;


  useEffect(() => {
    const group = NAV.find((g) => g.items?.some((it: any) => String(it.to).split("?")[0] === location.pathname));
    const key = group?.key || group?.to || group?.label;
    if (group && key && collapsed[key]) {
      setCollapsed((c) => ({ ...c, [key]: false }));
    }
  }, [location.pathname]);
  const readOnly = isDatabaseReadOnly();

  useEffect(() => {
    let alive = true;
    loadCustomersForPicker()
      .then((rows) => { if (alive) setCustomers(rows); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [revision]);

  const openBalance = async (uid: string, c?: any) => {
    if (!uid) return;
    const customer = c || customers.find((x) => x.uid === uid);
    if (!customer) return;
    setBalanceFor(customer);
    setBalanceRows(null);
    setBalanceLoading(true);
    try {
      const rows = await balancesByCurrency({ customer: uid });
      setBalanceRows(rows);
    } catch {
      setBalanceRows([]);
    } finally {
      setBalanceLoading(false);
    }
  };

  const toggleQuick = () => {
    const r = quickBtnRef.current?.getBoundingClientRect();
    if (r) {
      const width = 232;
      const rtl = getComputedStyle(document.documentElement).direction === "rtl";
      const left = rtl ? r.left : r.right - width;
      setQuickPos({ top: r.bottom + 8, left: Math.max(8, Math.min(left, window.innerWidth - width - 8)) });
    }
    setUserMenuOpen(false);
    setQuickOpen((v) => !v);
  };

  // منوی کاربر بالای آواتار در نوار بالا؛ دکمه به‌جای ناوبری مستقیم، منو را باز می‌کند.
  const toggleUserMenu = () => {
    const r = userBtnRef.current?.getBoundingClientRect();
    if (r) {
      const width = 232;
      const rtl = getComputedStyle(document.documentElement).direction === "rtl";
      const left = rtl ? r.left : r.right - width;
      setUserMenuPos({ top: r.bottom + 8, left: Math.max(8, Math.min(left, window.innerWidth - width - 8)) });
    }
    setQuickOpen(false);
    setUserMenuOpen((v) => !v);
  };

  const info = useMemo(() => {
    if (location.pathname.startsWith("/customers/")) return { title: "پروفایل مشتری", crumb: "استیتمنت و گردش حساب" };
    return TITLES[location.pathname] || { title: "صرافی سلطانی", crumb: "" };
  }, [location.pathname]);

  const printTitle = location.pathname.startsWith("/customers/") ? "استیتمنت حساب" : info.title;

  // همهٔ دکمه‌های چاپ (و Ctrl+P) پیش از باز شدن پنجرهٔ چاپ، سند تمیز جدول را می‌سازند.
  // استیتمنت مشتری طرح چاپ اختصاصی خودش را دارد و دست‌نخورده می‌ماند.
  useEffect(() => {
    const before = () => {
      if (location.pathname.startsWith("/customers/")) return;
      if (document.getElementById("print-root")) return;
      const page = document.querySelector<HTMLElement>(".page");
      if (!page) return;
      const pageTitle = page.querySelector<HTMLElement>(".page-head .title")?.textContent?.trim() || printTitle;
      const pageDesc = page.querySelector<HTMLElement>(".page-head .desc")?.textContent?.trim() || info.crumb;
      preparePrint({ title: pageTitle, subtitle: pageDesc, scope: page });
    };
    const after = () => cleanupPrint();
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
      cleanupPrint();
    };
  }, [location.pathname, info.crumb, printTitle]);

  const balanceTotal = -(balanceRows || []).reduce((s, r) => s + r.usd, 0);
  const money2 = (n: number) => `${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${n < 0 ? "-" : ""}`;

  return (
    <div className="app">
      <aside className={`sidebar ${open ? "open" : ""}`}>
        <div className="sidebar-head">
          <img src={`${import.meta.env.BASE_URL}logo-mark.svg`} alt="صرافی سلطانی" className="logo-img" />
          <div className="brand-copy">
            <b>صرافی سلطانی</b>
            <span>سیستم مدیریت صرافی</span>
          </div>
          <button className="icon-btn sidebar-close" onClick={() => setOpen(false)} aria-label="بستن منو"><X size={16} /></button>
        </div>
        <nav className="sidebar-nav">
          {NAV.map((entry) => {
            if (entry.admin && user?.role !== "admin") return null;
            if (!entry.items) {
              return (
                <div className="nav-row" key={entry.to}>
                  <NavLink to={entry.to} end={entry.end}
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey) {
                        e.preventDefault();
                        setOpen(false);
                        void openTab(entry.to, t(entry.label));
                      }
                    }}
                    className={({ isActive }) => `nav-item nav-top ${isActive ? "active" : ""}`}>
                    <entry.icon />
                    {t(entry.label)}
                  </NavLink>
                  <button type="button" className="nav-tab-btn"
                    title={`${t("باز کردن در تب جدید")} — ${t(entry.label)}`}
                    aria-label={`${t("باز کردن در تب جدید")} — ${t(entry.label)}`}
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(false); void openTab(entry.to, t(entry.label)); }}>
                    <ExternalLink size={12} />
                  </button>
                </div>
              );
            }
            const items = entry.items.filter((i: any) => !i.admin || user?.role === "admin");
            const score = (to: string) => {
              const [path, qs] = String(to).split("?");
              if (location.pathname !== path) return -1;
              if (!qs) return 1;
              const cur = new URLSearchParams(location.search);
              const entries = [...new URLSearchParams(qs).entries()];
              if (!entries.every(([k, v]) => cur.get(k) === v)) return -1;
              return 1 + entries.length;
            };
            let activeTo = "";
            let best = -1;
            for (const it of items) {
              const sc = score(it.to);
              if (sc > best) { best = sc; activeTo = it.to; }
            }
            const groupActive = best > 0;
            const groupKey = entry.key || entry.to || entry.label;
            const isClosed = !!collapsed[groupKey];
            return (
              <div className="nav-group" key={groupKey}>
                <button type="button" className={`nav-group-head ${isClosed ? "closed" : ""} ${groupActive ? "group-active" : ""}`}
                  onClick={() => toggleGroup(groupKey)} aria-expanded={!isClosed}>
                  <span>{t(entry.label)}</span>
                  <ChevronDown className="chev" />
                </button>
                {!isClosed && (
                  <div className="nav-group-items">
                    {items.map((item: any, idx: number) => (
                      <div className="nav-row" key={item.to + idx}>
                        <NavLink to={item.to}
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey) {
                              e.preventDefault();
                              setOpen(false);
                              void openTab(item.to, t(item.label));
                              return;
                            }
                            setOpen(false);
                          }}
                          className={`nav-item ${item.to === activeTo ? "active" : ""}`}>
                          {t(item.label)}
                        </NavLink>
                        <button type="button" className="nav-tab-btn"
                          title={`${t("باز کردن در تب جدید")} — ${t(item.label)}`}
                          aria-label={`${t("باز کردن در تب جدید")} — ${t(item.label)}`}
                          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(false); void openTab(item.to, t(item.label)); }}>
                          <ExternalLink size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="avatar">{initials(user?.name || "م")}</span>
            <div style={{ minWidth: 0 }}>
              <b>{user?.name || "کاربر"}</b>
              <span>{user?.role === "viewer" ? "ناظر" : "مدیر"}</span>
            </div>
            <button className="icon-btn" style={{ width: 30, height: 30, marginRight: "auto", background: "transparent", borderColor: "var(--line)", color: "var(--muted-2)" }}
              title="خروج" onClick={() => { logout(); setUser(null); }}>
              <LogOut size={14} />
            </button>
          </div>
        </div>
      </aside>
      {open && <div className="mobile-scrim" onClick={() => setOpen(false)} />}

      <div className="main">
      <header className="topbar">
        <button className="icon-btn hamburger" onClick={() => setOpen(true)} aria-label="منو"><Menu /></button>
        <HistoryControls />
        <div className="topbar-title">
          <h2>{info.title}</h2>
          <div className="crumb">{info.crumb} · {todayDisplayTime()}</div>
        </div>
        <div className="topbar-search" title="جستجوی مشتری — انتخاب مشتری بیلانس او را باز می‌کند">
          <Search className="topbar-search-icon" />
          <CustomerPicker
            customers={customers}
            value=""
            allowEmpty={false}
            placeholder="جستجوی مشتری…"
            onChange={(uid, c) => { if (uid) openBalance(uid, c); }}
          />
        </div>
        <div className="topbar-spacer" />
        <div className="tb-tools" role="toolbar">
          <ZoomControl />
          <button type="button" className="topbar-newtab"
            title={`${t("باز کردن در تب جدید")} — ${info.title}`}
            aria-label={`${t("باز کردن در تب جدید")} — ${info.title}`}
            onClick={() => void openTab(currentRoute, info.title)}>
            <ExternalLink />
          </button>
        </div>
        <button ref={quickBtnRef} className="icon-btn topbar-add" title="ثبت سریع" aria-label="ثبت سریع" onClick={toggleQuick}><Plus /></button>
        <button ref={userBtnRef} className="topbar-user" title="حساب کاربری"
          aria-haspopup="menu" aria-expanded={userMenuOpen} onClick={toggleUserMenu}>
          <span className="avatar">{initials(user?.name || "م")}</span>
          <span className="topbar-user-meta">
            <b>{user?.name || "کاربر"}</b>
            <span>{user?.role === "viewer" ? "ناظر" : "مدیر"}{licensed === false && <em className="trial-pill">{t("نسخهٔ آزمایشی")}</em>}</span>
          </span>
          <ChevronDown size={13} style={{ opacity: .55, marginInlineStart: 2, transform: userMenuOpen ? "rotate(180deg)" : undefined, transition: "transform .15s" }} />
        </button>
      </header>
      {readOnly && (
        <div className="readonly-note" role="status">
          <Eye size={15} />
          <span>{t("این تب فقط برای نمایش است؛ برای ویرایش، تغییرات را در تب اصلی انجام دهید.")}</span>
        </div>
      )}
      {quickOpen && <div className="quick-scrim" onClick={() => setQuickOpen(false)} />}
      {quickOpen && (
        <div className="quick-menu" role="menu" style={quickPos || undefined}>
          <span className="quick-menu-title">ثبت معاملات</span>
          {QUICK_ACTIONS.map((q, i) => (
            <button key={q.kind} className={`quick-menu-item qmi-${i}`} role="menuitem"
              onClick={() => { setQuickOpen(false); setQuickForm(q.kind); }}><Plus size={15} />{t(q.label)}</button>
          ))}
        </div>
      )}
      {userMenuOpen && <div className="quick-scrim" onClick={() => setUserMenuOpen(false)} />}
      {userMenuOpen && (
        <div className="user-menu" role="menu" style={userMenuPos || undefined}>
          <div className="user-menu-head">
            <span className="avatar">{initials(user?.name || "م")}</span>
            <div className="user-menu-id">
              <b>{user?.name || "کاربر"}</b>
              <span dir="ltr">@{user?.username || "—"}</span>
            </div>
            <span className="chip violet">{user?.role === "viewer" ? "ناظر" : "مدیر"}</span>
          </div>
          <button className="user-menu-item" role="menuitem"
            onClick={() => { setUserMenuOpen(false); navigate("/settings"); }}>
            <Settings size={15} /> {t("تنظیات")}
          </button>
          <div className="user-menu-sep" />
          <div className="user-menu-group">
            <span className="user-menu-caption">{t("مظهر و زبان")}</span>
            <ThemeSwitch variant="inline" />
            <LanguageSwitch variant="inline" />
          </div>
          {licensed === false && (
            <>
              <div className="user-menu-sep" />
              <button className="user-menu-item" role="menuitem"
                onClick={() => { setUserMenuOpen(false); navigate("/settings?tab=system"); }}>
                <Sparkles size={15} /> {t("فعال‌سازی یا خرید نسخهٔ کامل")}
              </button>
            </>
          )}
          <div className="user-menu-sep" />
          <button className="user-menu-item danger" role="menuitem"
            onClick={() => { setUserMenuOpen(false); logout(); setUser(null); }}>
            <LogOut size={15} /> {t("خروج از حساب")}
          </button>
        </div>
      )}
        <main className={`page page-${location.pathname.split("/")[1] || "dashboard"}`}>
          <div className="print-head">
            <LetterheadBlock title={printTitle} subtitle={info.crumb} />
          </div>
          {children}
          <RouteMemory />
          <AutoColumns />
        </main>
      </div>

      <Modal
        open={!!balanceFor}
        onClose={() => setBalanceFor(null)}
        title="بیلانس حساب انتخاب شده"
        sub={balanceFor ? `${balanceFor.account ?? "—"} (${balanceFor.name_full || "بدون نام"})` : undefined}
        size="lg"
        variant="balance"
        footer={
          <div className="bal-modal-foot">
            <button className="btn btn-sm" onClick={() => setBalanceFor(null)}>بستن</button>
            <button className="btn btn-sm btn-primary" onClick={() => setBalanceFor(null)}>تأیید</button>
          </div>
        }
      >
        <div className="bal-popup">
          {balanceLoading ? (
            <div className="bal-popup-loading">در حال محاسبهٔ بیلانس…</div>
          ) : (
            <table className="tbl bal-popup-tbl">
              <thead><tr><th>کرنسی</th><th>بیلانس</th><th>نرخ</th><th>تبادله بیلانس</th></tr></thead>
              <tbody>
                {(balanceRows || []).map((r, i) => (
                  <tr key={r.uid} className="bal-popup-row" title={`استیتمنت ${r.name}`}
                    onClick={() => { setBalanceFor(null); navigate(`/customers/${balanceFor.uid}?currency=${encodeURIComponent(r.uid)}`); }}>
                    <td><span className={`ccy-chip ccy-${i % 6}`}>{r.name}</span></td>
                    <td className={`ltr bal-num ${-r.net < 0 ? "neg" : -r.net === 0 ? "zero" : "pos"}`}>{money2(-r.net)}</td>
                    <td className="ltr bal-rate">{Number(r.rate || 0).toFixed(2)}</td>
                    <td className={`ltr bal-num ${-r.usd < 0 ? "neg" : -r.usd === 0 ? "zero" : "pos"}`}>{money2(-r.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="bal-popup-sum">
            <span>کل موجودی دالر</span>
            <b className={balanceTotal < 0 ? "neg" : "pos"}>{money2(balanceTotal)}</b>
          </div>
          <div className="bal-popup-hint">برای دیدن استیتمنت هر ارز، روی همان ردیف کلیک کنید.</div>
        </div>
      </Modal>
      <QuickActionModal kind={quickForm} onClose={() => setQuickForm(null)} />
      <nav className="bottom-nav">
        <NavLink to="/" end><LayoutDashboard /><span>داشبورد</span></NavLink>
        <NavLink to="/journal"><ReceiptText /><span>ژورنال</span></NavLink>
        <NavLink to="/customers"><Users /><span>مشتریان</span></NavLink>
        <NavLink to="/reports"><BarChart3 /><span>گزارش</span></NavLink>
        <NavLink to="/settings"><Settings /><span>تنظیمات</span></NavLink>
      </nav>
    </div>
  );
}
