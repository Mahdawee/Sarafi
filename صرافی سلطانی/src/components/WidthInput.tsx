import { useEffect, useState } from "react";

/** کمینهٔ عرض ستون؛ عمداً کوچک است تا جدول‌های پرستون به‌راحتی جمع شوند. */
export const MIN_COL_WIDTH = 16;
export const MAX_COL_WIDTH = 1200;

/**
 * ورودی عرض ستون. عدد فقط وقتی پذیرفته می‌شود که کامل و در بازهٔ مجاز باشد؛
 * مقدار ناقص هنگام تایپ دست‌نخورده می‌ماند تا کاربر بتواند عدد را کامل کند.
 */
export function WidthInput({ value, onCommit }: { value?: number; onCommit: (width: number) => void }) {
  const [draft, setDraft] = useState(value ? String(value) : "");

  useEffect(() => { setDraft(value ? String(value) : ""); }, [value]);

  const commit = () => {
    if (draft.trim() === "") { onCommit(0); return; }
    const n = Number(draft);
    if (Number.isFinite(n) && n >= MIN_COL_WIDTH && n <= MAX_COL_WIDTH) onCommit(Math.round(n));
    else setDraft(value ? String(value) : "");
  };

  return (
    <input
      type="number" min={MIN_COL_WIDTH} max={MAX_COL_WIDTH} placeholder="خودکار" value={draft}
      onChange={(e) => {
        const v = e.target.value;
        setDraft(v);
        const n = Number(v);
        if (v === "") onCommit(0);
        else if (Number.isFinite(n) && n >= MIN_COL_WIDTH && n <= MAX_COL_WIDTH) onCommit(Math.round(n));
      }}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { commit(); (e.target as HTMLInputElement).blur(); } }}
    />
  );
}
