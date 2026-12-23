// @vitest-environment jsdom
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { licenseParts, verifyLicense, verifyLicenseWithKey } from "../src/license/license";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");

function b64url(b: Buffer) { return b.toString("base64url"); }
function tokenFor(payload: Record<string, any>) {
  const body = Buffer.from(JSON.stringify(payload));
  const sig = sign("sha256", body, { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `v1.${b64url(body)}.${b64url(sig)}`;
}
const base = {
  v: 1, product: "sarafi-soltani", id: "LIC-TEST", licensee: "Test User",
  issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: null,
  edition: "pro", features: ["app"],
};

describe("لایسنس امضاشده ECDSA", () => {
  it("لایسنس معتبر را می‌پذیرد", async () => {
    const token = tokenFor(base);
    const res = await verifyLicenseWithKey(token, undefined, spki);
    expect(res.ok).toBe(true);
    expect(res.payload?.licensee).toBe("Test User");
  });

  it("لایسنس قفل‌شده به دستگاه را فقط با همان کد می‌پذیرد", async () => {
    const token = tokenFor({ ...base, machine: "ABCDE-FGHIJ-KLMNO-PQRST" });
    const good = await verifyLicenseWithKey(token, "ABCDE-FGHIJ-KLMNO-PQRST", spki);
    expect(good.ok).toBe(true);
    const bad = await verifyLicenseWithKey(token, "ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ", spki);
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("دستگاه");
  });

  it("لایسنس منقضی و امضای دست‌کاری‌شده را رد می‌کند", async () => {
    const expired = await verifyLicenseWithKey(tokenFor({ ...base, expiresAt: "2020-01-01T00:00:00.000Z" }), undefined, spki);
    expect(expired.ok).toBe(false);
    expect(expired.error).toContain("پایان");
    const good = tokenFor(base);
    const parts = licenseParts(good);
    expect(parts.signature.length).toBeGreaterThan(10);
    const tampered = good.slice(0, -2) + (good.endsWith("AA") ? "BB" : "AA");
    const res = await verifyLicenseWithKey(tampered, undefined, spki);
    expect(res.ok).toBe(false);
  });

  it("توکن ساختگی با کلید عمومی برنامه پذیرفته نمی‌شود", async () => {
    const fake = tokenFor(base);
    const res = await verifyLicense(fake);
    expect(res.ok).toBe(false);
  });
});
