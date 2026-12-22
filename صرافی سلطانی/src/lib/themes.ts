/** شناسه‌ها و متن‌های طرح‌های ظاهری برنامه — یک منبع مشترک برای تنظیمات و منوی بالای صفحه */
export const THEME_IDS = ["light", "dark", "contrast", "aurora"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  hint: string;
}

export const THEME_META: readonly ThemeMeta[] = [
  { id: "light", label: "روشن", hint: "روزانه و روشن" },
  { id: "dark", label: "تاریک", hint: "ملایم و چشم‌نواز" },
  { id: "contrast", label: "پرکنتراست", hint: "پررنگ و شفاف زیر آفتاب" },
  { id: "aurora", label: "شفق نیمه‌شب", hint: "لوکس، آرام و متفاوت" },
];
