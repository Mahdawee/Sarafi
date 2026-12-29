import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Contrast, Moon, Palette, Sparkles, Sun } from "lucide-react";
import { THEME_META, type ThemeId } from "../lib/themes";
import { getPrefs, savePrefs, type Prefs, type Theme } from "../lib/prefs";
import { useI18n } from "../i18n/runtime";

const THEME_ICON: Record<ThemeId, typeof Sun> = {
  light: Sun,
  dark: Moon,
  contrast: Contrast,
  aurora: Sparkles,
};

/** انتخاب سریع طرح ظاهری از نوار بالای صفحه — در همهٔ صفحه‌ها در دسترس است. */
export function ThemeSwitch({ variant = "topbar" }: { variant?: "topbar" | "inline" } = {}) {
  const { t } = useI18n();
  const [theme, setTheme] = useState<Theme>(() => getPrefs().theme);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<Prefs>).detail;
      setTheme(detail?.theme || getPrefs().theme);
    };
    window.addEventListener("soltani:prefs", sync);
    return () => window.removeEventListener("soltani:prefs", sync);
  }, []);

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const current = THEME_META.find((item) => item.id === theme) || THEME_META[0];
  const CurrentIcon = THEME_ICON[current.id];

  function pick(id: ThemeId) {
    const next = savePrefs({ theme: id });
    setTheme(next.theme);
    setOpen(false);
  }

  if (variant === "inline") {
    return (
      <div className="theme-inline" role="radiogroup" aria-label={t("طرح ظاهری برنامه")}>
        {THEME_META.map((item) => {
          const Icon = THEME_ICON[item.id];
          const active = theme === item.id;
          return (
            <button key={item.id} type="button" role="radio" aria-checked={active}
              className={active ? "active" : ""} title={`${t(item.label)} — ${t(item.hint)}`}
              onClick={() => pick(item.id)}>
              <span className={`theme-swatch mini ${item.id}`}><i /><em /></span>
              <span>{t(item.label)}</span>
              {active && <Check size={12} />}
              {!active && <Icon size={12} className="theme-inline-icon" />}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="theme-switch" ref={box}>
      <button type="button" className="theme-switch-btn" onClick={() => setOpen((value) => !value)}
        title={`طرح ظاهری: ${t(current.label)}`} aria-haspopup="menu" aria-expanded={open}>
        <span className={`theme-dot ${theme}`} aria-hidden="true" />
        <CurrentIcon size={14} />
        <span className="theme-switch-label">{t(current.label)}</span>
        <ChevronDown size={11} className={open ? "open" : ""} />
      </button>
      {open && (
        <div className="theme-menu" role="menu" aria-label="طرح ظاهری برنامه">
          <div className="theme-menu-head">
            <Palette size={13} />
            <span>طرح ظاهری برنامه</span>
          </div>
          {THEME_META.map((item) => {
            const Icon = THEME_ICON[item.id];
            return (
              <button key={item.id} type="button" role="menuitemradio" aria-checked={theme === item.id}
                className={theme === item.id ? "active" : ""} onClick={() => pick(item.id)}>
                <span className={`theme-swatch mini ${item.id}`}><i /><em /></span>
                <span className="theme-menu-copy">
                  <b>{t(item.label)}</b>
                  <small>{t(item.hint)}</small>
                </span>
                {theme === item.id ? <Check size={14} /> : <Icon size={14} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
