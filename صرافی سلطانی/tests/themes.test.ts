// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { THEME_IDS, THEME_META } from "../src/lib/themes";
import { getPrefs, savePrefs } from "../src/lib/prefs";

describe("طرح‌های ظاهری", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-skin");
  });

  it("هر شناسه یک متن راهنما دارد و شناسه‌ها یکتا هستند", () => {
    expect(new Set(THEME_IDS).size).toBe(THEME_IDS.length);
    expect(THEME_META.map((theme) => theme.id).sort()).toEqual([...THEME_IDS].sort());
    expect(THEME_META.find((theme) => theme.id === "aurora")?.label).toContain("شفق");
  });

  it("طرح شفق روی پایهٔ تیره ذخیره و اعمال می‌شود و با روشن شدن skin برداشته می‌شود", () => {
    const saved = savePrefs({ theme: "aurora" });
    expect(saved.theme).toBe("aurora");
    expect(getPrefs().theme).toBe("aurora");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.skin).toBe("aurora");

    savePrefs({ theme: "light" });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.skin).toBeUndefined();
  });

  it("شناسهٔ نامعتبر به طرح روشن برمی‌گردد", () => {
    localStorage.setItem("soltani.prefs.v1", JSON.stringify({ theme: "unknown" }));
    expect(getPrefs().theme).toBe("light");
  });
});
