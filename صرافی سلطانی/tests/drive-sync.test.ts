import { describe, it, expect } from "vitest";
import { makeCodeVerifier, codeChallengeOf, buildAuthUrl, planChunks, contentRange, UPLOAD_CHUNK_BYTES, DRIVE_SCOPE, DRIVE_REDIRECT_URI } from "../src/lib/driveSync";

describe("PKCE", () => {
  it("matches the RFC 7636 example vector", async () => {
    const challenge = await codeChallengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("creates url-safe verifiers of 43 characters", () => {
    const v = makeCodeVerifier();
    expect(v).toHaveLength(43);
    expect(/^[A-Za-z0-9_-]+$/.test(v)).toBe(true);
    expect(makeCodeVerifier()).not.toBe(v);
  });

  it("builds an auth url with drive.file scope, S256 and no secret", () => {
    const url = buildAuthUrl({ clientId: "cid.apps.googleusercontent.com", challenge: "abc", state: "st8" });
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe(DRIVE_SCOPE);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe(DRIVE_REDIRECT_URI);
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(url).not.toMatch(/client_secret/);
  });
});

describe("resumable upload planning", () => {
  it("uses 256 KiB multiples as Google requires", () => {
    expect(UPLOAD_CHUNK_BYTES % (256 * 1024)).toBe(0);
  });

  it("covers the whole file exactly once with inclusive ranges", () => {
    const size = 150 * 1024 * 1024 + 7;
    const ranges = planChunks(size);
    expect(ranges).toHaveLength(3);
    expect(ranges[0].start).toBe(0);
    expect(ranges[ranges.length - 1].end).toBe(size - 1);
    for (let i = 1; i < ranges.length; i++) expect(ranges[i].start).toBe(ranges[i - 1].end + 1);
    const covered = ranges.reduce((a, r) => a + (r.end - r.start + 1), 0);
    expect(covered).toBe(size);
  });

  it("formats Content-Range correctly and handles empty files", () => {
    expect(contentRange(0, 99, 1000)).toBe("bytes 0-99/1000");
    expect(planChunks(0)).toEqual([]);
  });
});
