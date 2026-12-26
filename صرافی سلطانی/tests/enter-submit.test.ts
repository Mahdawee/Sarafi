// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { findEnterAction } from "../src/components/Layout";

const enter = { key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false };

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

afterEach(() => { document.body.innerHTML = ""; });

describe("Enter در فرم‌های باز", () => {
  it("در فرم ژورنال، Enter روی فیلد «افزودن به لیست» را اجرا می‌کند", () => {
    const host = mount(`<div class="modal"><input type="text" id="a"/><button class="pill-add">افزودن به لیست</button><button class="entry-submit">ثبت</button></div>`);
    const btn = findEnterAction(host.querySelector("#a"), enter);
    expect(btn?.classList.contains("pill-add")).toBe(true);
  });

  it("اگر فقط دکمه ثبت اصلی باشد، Enter همان را اجرا می‌کند", () => {
    const host = mount(`<div class="modal"><input type="number" id="a"/><div class="modal-foot"><button class="btn btn-primary">ذخیره</button><button class="btn">انصراف</button></div></div>`);
    expect(findEnterAction(host.querySelector("#a"), enter)?.textContent).toBe("ذخیره");
  });

  it("وقتی چند اقدام اصلی هم‌ارز هست کاری نمی‌کند (مبهم)", () => {
    const host = mount(`<div class="modal"><input type="text" id="a"/><button class="btn btn-primary">ذخیره</button><button class="btn btn-primary">ذخیره و چاپ</button></div>`);
    expect(findEnterAction(host.querySelector("#a"), enter)).toBeNull();
  });

  it("دکمه خطرناک هرگز با Enter اجرا نمی‌شود", () => {
    const host = mount(`<div class="modal"><input type="text" id="a"/><button class="btn btn-danger">حذف</button></div>`);
    expect(findEnterAction(host.querySelector("#a"), enter)).toBeNull();
  });

  it("دراپ‌داون/کامبوباکس باز و جدول و فیلد چندخطی را دست نمی‌زند", () => {
    const host = mount(`<div class="modal">
      <input type="text" id="open" aria-expanded="true"/>
      <input type="text" id="cb" role="combobox"/>
      <table><tr><td><input type="text" id="cell"/></td></tr></table>
      <textarea id="ta"></textarea>
      <select id="sel"></select>
      <button class="pill-add">افزودن به لیست</button></div>`);
    for (const id of ["open", "cb", "cell", "ta", "sel"]) {
      expect(findEnterAction(host.querySelector(`#${id}`), enter)).toBeNull();
    }
  });

  it("خارج از مودال، فیلد جستجو و کلیدهای ترکیبی کاری نمی‌کنند", () => {
    const host = mount(`<div class="toolbar"><input type="search" id="s"/></div>
      <div class="modal"><input type="text" id="m"/><button class="pill-add">افزودن به لیست</button></div>`);
    expect(findEnterAction(host.querySelector("#s"), enter)).toBeNull();
    expect(findEnterAction(host.querySelector("#m"), { ...enter, shiftKey: true })).toBeNull();
    expect(findEnterAction(host.querySelector("#m"), { ...enter, key: "a" })).toBeNull();
  });

  it("دکمه غیرفعال انتخاب نمی‌شود", () => {
    const host = mount(`<div class="modal"><input type="text" id="a"/><button class="pill-add" disabled>افزودن</button></div>`);
    expect(findEnterAction(host.querySelector("#a"), enter)).toBeNull();
  });
});
