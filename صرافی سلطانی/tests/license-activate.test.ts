import { describe, expect, it } from "vitest";
import { activateLicenseText } from "../src/license/activate";

// ورودی‌های نامعتبر هرگز نباید لایسنس را فعال کنند؛ این مسیر هم در تنظیمات و هم در راه‌اندازی اول استفاده می‌شود.
describe("فعال‌سازی لایسنس از متن ورودی", () => {
  it("متن خالی فعال نمی‌شود", async () => {
    const res = await activateLicenseText("   ");
    expect(res.ok).toBe(false);
  });

  it("متن دلخواه و جعلی فعال نمی‌شود", async () => {
    const res = await activateLicenseText("v1.not-a-real-license.signature");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.length).toBeGreaterThan(0);
  });
});
