import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CashCards, CashTable } from "../src/pages/Roznamcha";
import { todaySql } from "../src/db/util";

const row = (uid: string, ccy: string, amount: number): any => ({
  key: uid, date: "2026-07-20", time: "2026-07-20 10:00:00", module: "ژورنال", kind: "journal",
  uid, description: `قید ${uid}`, ccy, inAmount: amount, outAmount: 0, user: "کاربر", raw: null,
});

describe("جدول آمد/رفت روزنامچه", () => {
  it("برای هر ارز فعال یک ستون جدا دارد و مبلغ هر ردیف فقط زیر ارز خودش است", () => {
    const html = renderToStaticMarkup(
      <CashTable kind="in" rows={[row("r1", "USD", 100), row("r2", "AFN", 6500)]}
        currencyCols={[{ uid: "USD", name: "دالر", symbol: "$" }, { uid: "AFN", name: "افغانی", symbol: "؋" }]}
        activeCcy="all" onLedger={() => {}} resetKey="all" pageSize={20} onPageSize={() => {}}
        onEdit={() => {}} onDelete={() => {}} />
    );
    expect(html).toContain("<small>دالر</small>");
    expect(html).toContain("<small>افغانی</small>");
    expect(html).not.toContain("<th>ارز</th>");
    expect(html).not.toContain("<th>مبلغ</th>");
    expect((html.match(/class="ltr money roz-cash-amt"/g) || []).length).toBe(6);
    expect((html.match(/>100</g) || []).length).toBeGreaterThan(0);
    expect((html.match(/>6,500</g) || []).length).toBeGreaterThan(0);
    expect(html).not.toContain(">توسط<");
    expect((html.match(/class="roz-cash-op"/g) || []).length).toBe(4);
  });

  it("کارت موجودی، موجودی تا دیروز، آمد/رفت امروز و موجودی تا امروز را نشان می‌دهد", () => {
    const html = renderToStaticMarkup(
      <CashCards
        cards={[{ uid: "USD", name: "دالر", symbol: "$", stockOpen: 400, stockClose: 500, in: 100, out: 20, prev: 10 }]}
        scope="day" date={todaySql()} />
    );
    expect(html).toContain("موجودی تا دیروز");
    expect(html).toContain("آمد امروز");
    expect(html).toContain("رفت امروز");
    expect(html).toContain("موجودی تا امروز");
    expect(html).toContain("کیش دیروز");
    expect(html).toContain("خالص این بازه");
    expect(html).toContain(">400<");
    expect(html).toContain(">500 <small");
    expect(html).not.toContain("مجموع آمد");
    expect(html).not.toContain("تفاوت");
  });

  it("آخرین عدد موجودی روزنامه به عدد صحیح گرد می‌شود", () => {
    const html = renderToStaticMarkup(
      <CashCards cards={[{ uid: "USD", name: "دالر", symbol: "$", stockClose: 15.6, in: 100, out: 20 }]} />
    );
    expect(html).toContain(">16 <small");
    expect(html).not.toContain("15.6");
  });


  it("وقتی فیلتر هیچ ردیفی ندارد، پیام مناسب فیلتر را نشان می‌دهد", () => {
    const html = renderToStaticMarkup(
      <CashTable kind="in" rows={[]} currencyCols={[{ uid: "USD", name: "دالر", symbol: "$" }]}
        activeCcy="all" onLedger={() => {}} resetKey="q" pageSize={20} onPageSize={() => {}}
        onEdit={() => {}} onDelete={() => {}} filtered />
    );
    expect(html).toContain("برای این فیلتر قیدی پیدا نشد");
  });

  it("ردیف کمیشن چسبیده به حواله حتی با صفحه‌بندی یک‌ردیفی جدا نمی‌شود", () => {
    const parent = row("p", "USD", 500);
    const child = { ...row("c", "AFN", 2), attached: true, parentKey: "p" };
    const html = renderToStaticMarkup(
      <CashTable kind="in" rows={[parent, child]}
        currencyCols={[{ uid: "USD", name: "دالر", symbol: "$" }, { uid: "AFN", name: "افغانی", symbol: "؋" }]}
        activeCcy="all" onLedger={() => {}} resetKey="all" pageSize={1} onPageSize={() => {}}
        onEdit={() => {}} onDelete={() => {}} />
    );
    expect(html).toContain("roz-cash-parent");
    expect(html).toContain("roz-cash-child");
    expect((html.match(/>500</g) || []).length).toBeGreaterThan(0);
    expect((html.match(/>2</g) || []).length).toBeGreaterThan(0);
  });
});
