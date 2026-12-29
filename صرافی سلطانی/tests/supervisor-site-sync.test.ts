import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MIN_PASSPHRASE_LENGTH } from "../src/lib/supervisor";

// حداقل طول رمز در سه جا باید یکی باشد: برنامه، صفحهٔ ورود سایت ناظران و ابزار نمونه.
// اگر یکی تغییر کند و بقیه نه، ناظر با رمزی که برنامه ساخته قفل می‌شود.
describe("هم‌ترازی حداقل طول رمز ناظر با سایت", () => {
  it("minlength صفحهٔ ورود سایت با برنامه یکی است", () => {
    const html = readFileSync(resolve(__dirname, "../../supervisor-site/index.html"), "utf8");
    const m = html.match(/id="pass"[^>]*minlength="(\d+)"/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(MIN_PASSPHRASE_LENGTH);
  });

  it("ابزار نمونهٔ سایت همان حداقل را اعمال می‌کند", () => {
    const tool = readFileSync(resolve(__dirname, "../../supervisor-site/tools/make-sample.mjs"), "utf8");
    expect(tool).toContain(`passphrase.length < ${MIN_PASSPHRASE_LENGTH}`);
  });
});
