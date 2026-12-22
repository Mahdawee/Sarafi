// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupPrint, preparePrint } from "../src/lib/print";

function buildPage(): HTMLElement {
  const page = document.createElement("div");
  page.className = "page";
  page.innerHTML = `
    <div class="card">
      <div class="card-head"><h3>لیست آزمایشی</h3></div>
      <div class="toolbar"><input placeholder="جستجو" value="حواله ۱۲" /></div>
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr><th>#</th><th>تاریخ</th><th>تفصیل</th><th>عملیات</th></tr></thead>
          <tbody>
            ${Array.from({ length: 45 }, (_, i) => `
              <tr>
                <td>${i + 1}</td>
                <td>1405/09/${String((i % 28) + 1).padStart(2, "0")}</td>
                <td>ردیف آزمایشی ${i + 1}</td>
                <td><button class="act">حذف</button></td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
    </div>`;
  document.body.append(page);
  return page;
}

describe("چاپ تمیز", () => {
  beforeEach(() => {
    document.body.className = "";
    document.body.innerHTML = "";
  });
  afterEach(() => cleanupPrint());

  it("فقط جدول را با هدر، فیلترها و صفحات ۲۰ ردیفی می‌سازد", () => {
    const scope = buildPage();
    preparePrint({ title: "گزارش آزمایشی", subtitle: "چاپ تست", scope, rowsPerPage: 20 });

    const root = document.getElementById("print-root");
    expect(root).toBeTruthy();
    expect(document.body.classList.contains("has-print-root")).toBe(true);
    expect(root!.querySelector(".print-sheet-head")?.textContent).toContain("گزارش آزمایشی");
    expect(root!.textContent).toContain("حواله ۱۲");
    expect(root!.textContent).toContain("لیست آزمایشی");
    expect(root!.querySelectorAll(".print-table-page")).toHaveLength(3);
    expect(root!.querySelectorAll("tbody tr")).toHaveLength(45);
    expect(root!.textContent).not.toContain("عملیات");
    expect(root!.querySelector("tbody tr")?.querySelectorAll("td")).toHaveLength(3);
    expect(root!.textContent).toContain("صفحه ۱ از ۳");
    expect(root!.textContent).toContain("صفحه ۳ از ۳");
  });

  it("بعد از چاپ، ریشهٔ چاپ و کلاس بدن پاک می‌شود", () => {
    const scope = buildPage();
    preparePrint({ title: "پاک‌سازی", scope });
    cleanupPrint();
    expect(document.getElementById("print-root")).toBeNull();
    expect(document.body.classList.contains("has-print-root")).toBe(false);
  });
});
