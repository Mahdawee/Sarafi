import { useLetterhead } from "../lib/letterhead";
import { t } from "../i18n/runtime";
import { todayDisplayTime } from "../lib/jalali";

export function LetterheadBlock({ title, subtitle, className = "" }: { title?: string; subtitle?: string; className?: string }) {
  const lh = useLetterhead();
  return (
    <div className={`letterhead ${className}`}>
      {lh.logo ? <img src={lh.logo} alt="" /> : <img src={`${import.meta.env.BASE_URL}logo-mark.svg`} alt="" />}
      <div className="letterhead-copy">
        <b>{lh.name || t("صرافی سلطانی")}</b>
        <span>{subtitle || lh.subtitle}</span>
        {(lh.address || lh.phone || lh.email) && (
          <small>{[lh.address, lh.phone, lh.email].filter(Boolean).join(" · ")}</small>
        )}
      </div>
      <div className="letterhead-meta">
        <b>{title || t("سند حساب")}</b>
        <span>{todayDisplayTime()}</span>
      </div>
    </div>
  );
}

export function LetterheadFooter() {
  const lh = useLetterhead();
  return lh.footer ? <div className="letterhead-footer">{lh.footer}</div> : null;
}
