// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => (cmd === "drive_token_load" ? "refresh-token-test" : undefined),
}));

import { uploadResumable } from "../src/lib/driveSync";

describe("resumable upload honours 308 Range (Google may keep part of a chunk)", () => {
  const data = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  let calls: Array<{ url: string; method: string; range: string | null; body: Uint8Array | null }>;
  let script: Array<() => Response>;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    calls = [];
    script = [];
    globalThis.fetch = (async (input: any, init: any = {}) => {
      const url = String(input);
      const headers = init.headers ?? {};
      const range = (headers["Content-Range"] ?? null) as string | null;
      const body = init.body ? new Uint8Array(init.body as Uint8Array) : null;
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }), { status: 200 });
      }
      calls.push({ url, method: init.method ?? "GET", range, body });
      const next = script.shift();
      if (!next) throw new Error("unexpected request " + url);
      return next();
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("re-sends only the bytes Google did not confirm and finishes with the file id", async () => {
    // init (Location) + ۳ تکه با تکهٔ اول فقط دو بایت تأیید شده
    script = [
      () => new Response("", { status: 200, headers: { Location: "https://upload.example/session" } }),
      () => new Response("", { status: 308, headers: { Range: "bytes=0-1" } }),
      () => new Response("", { status: 308, headers: { Range: "bytes=0-3" } }),
      () => new Response("", { status: 308, headers: { Range: "bytes=0-7" } }),
      () => new Response(JSON.stringify({ id: "file-123" }), { status: 200 }),
    ];
    const id = await uploadResumable({
      name: "t.sbk",
      size: data.length,
      folderId: "folder",
      chunkBytes: 4,
      readRange: async (start, length) => data.slice(start, start + length),
    });
    expect(id).toBe("file-123");
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.range)).toEqual([
      "bytes 0-3/10",
      "bytes 2-3/10",
      "bytes 4-7/10",
      "bytes 8-9/10",
    ]);
    // بایت‌های دوباره‌فرستاده‌شده باید دقیقاً همان بایت‌های تأییدنشده باشند
    expect(Array.from(puts[1].body!)).toEqual([2, 3]);
    expect(Array.from(puts[2].body!)).toEqual([4, 5, 6, 7]);
    expect(Array.from(puts[3].body!)).toEqual([8, 9]);
  });

  it("fails clearly when Google keeps making no progress", async () => {
    const noProgress = () => new Response("", { status: 308 });
    script = [
      () => new Response("", { status: 200, headers: { Location: "https://upload.example/session" } }),
      noProgress, noProgress, noProgress, noProgress,
    ];
    await expect(
      uploadResumable({
        name: "t.sbk",
        size: data.length,
        folderId: "folder",
        chunkBytes: 4,
        readRange: async (start, length) => data.slice(start, start + length),
      })
    ).rejects.toThrow(/تأیید نکرد/);
  }, 20000);
});
