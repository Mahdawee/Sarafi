/**
 * نوعیت‌های حساب مشتری.
 *
 * در Mastersoft نوعیت نمایندگی حواله‌جات با مقدار `branch` ذخیره می‌شود.
 * نسخه‌های قدیمی‌تر همین برنامه `rep` را به کار می‌بردند؛ آن را فقط برای
 * نمایش/ویرایش داده‌های موجود نگه می‌داریم و مقدار ذخیره‌شده را خودبه‌خود
 * تغییر نمی‌دهیم تا دادهٔ قدیمی دست‌نخورده بماند.
 */
export interface CustomerTypeOption {
  value: string;
  label: string;
}

const TYPE_LABELS: Record<string, string> = {
  customer: "مشتری",
  general: "مشتری عادی",
  sarafy: "صرافی",
  bank: "بانک",
  branch: "نمایندگی حواله‌جات",
  rep: "نمایندگی حواله‌جات",
  employee: "کارمند",
  expense: "حساب مصرف",
  hakiki: "مشتری حقیقی",
  hokmy: "مشتری حکمی",
};

const BASE_OPTIONS: CustomerTypeOption[] = [
  { value: "customer", label: TYPE_LABELS.customer },
  { value: "general", label: TYPE_LABELS.general },
  { value: "sarafy", label: TYPE_LABELS.sarafy },
  { value: "bank", label: TYPE_LABELS.bank },
  // این همان «نوعیت نمایندگی حواله‌جات» است؛ برچسب «شعبه» گمراه‌کننده بود.
  { value: "branch", label: TYPE_LABELS.branch },
  { value: "hakiki", label: TYPE_LABELS.hakiki },
  { value: "hokmy", label: TYPE_LABELS.hokmy },
];

export function isRepCustomerType(value?: string | null): boolean {
  const key = String(value ?? "").trim().toLowerCase();
  return key === "branch" || key === "rep";
}

export function customerTypeLabel(value?: string | null): string {
  const key = String(value ?? "").trim();
  return TYPE_LABELS[key] || (key || TYPE_LABELS.customer);
}

/**
 * گزینه‌های انتخاب نوعیت برای ویرایش. اگر حسابِ در حال ویرایش نوعیت دیگری
 * داشته باشد (مثلاً `rep` قدیمی یا `hakiki`)، همان گزینه هم اضافه می‌شود تا
 * مقدار فعلی در فرم پاک/عوض نشود.
 */
export function customerTypeOptions(current?: string | null): CustomerTypeOption[] {
  const options = [...BASE_OPTIONS];
  const key = String(current ?? "").trim();
  if (key && !options.some((o) => o.value === key)) {
    options.push({ value: key, label: customerTypeLabel(key) });
  }
  return options;
}
