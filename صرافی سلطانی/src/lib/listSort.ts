/** مرتب‌سازی امنِ لیست‌های صفحه‌بندی‌شده؛ فقط ستون‌های مجاز به SQL می‌رسند. */
export type ListSortDir = "asc" | "desc";

export function listOrderBy(
  key: string,
  dir: ListSortDir | undefined,
  columns: Record<string, string>,
  tieBreaker: string,
  fallback: string,
): string {
  const column = key ? columns[key] : "";
  if (!column) return fallback;
  const direction = dir === "desc" ? "DESC" : "ASC";
  return `ORDER BY ${column} ${direction}, ${tieBreaker} ${direction}`;
}
