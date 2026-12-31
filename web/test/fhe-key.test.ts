// Zama's key files stop partway on some networks and never end; the site must get them whole or give up.
import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { siteKey } from "../src/lib/fhe-key/browser.ts";
import { downloadWhole } from "../src/lib/fhe-key/download.ts";
import { kept } from "../src/lib/fhe-key/server.ts";

const FILE = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);

/** A server that sends `sizes[n]` bytes on its n-th answer, then goes quiet unless that reaches the end. */
function server(sizes: number[], { ranges = true } = {}) {
  const asked: string[] = [];
  const request = (async (_: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range") ?? "";
    const from = ranges ? Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0) : 0;
    const size = sizes[Math.min(asked.length, sizes.length - 1)]!;
    asked.push(range);
    const part = FILE.slice(from, from + size);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        if (part.length) c.enqueue(part);
        if (from + part.length >= FILE.length) c.close();
        else init?.signal?.addEventListener("abort", () => c.error(init.signal!.reason));
      },
    });
    const partial = ranges && from > 0;
    return new Response(body, {
      status: partial ? 206 : 200,
      headers: partial ? { "content-range": `bytes ${from}-${FILE.length - 1}/${FILE.length}` } : { "content-length": String(FILE.length) },
    });
  }) as typeof fetch;
  return { request, asked };
}

describe("downloading a key file", () => {
  it("takes a file that arrives at once", async () => {
    const s = server([1000]);
    expect(await downloadWhole("u", { request: s.request, idleMs: 20 })).toEqual(FILE);
    expect(s.asked).toHaveLength(1);
  });

  it("carries on from where a download stopped", async () => {
    const s = server([300, 300, 1000]);
    expect(await downloadWhole("u", { request: s.request, idleMs: 20 })).toEqual(FILE);
    expect(s.asked).toEqual(["", "bytes=300-", "bytes=600-"]);
  });

  it("starts over when the server ignores the range", async () => {
    const s = server([300, 1000], { ranges: false });
    expect(await downloadWhole("u", { request: s.request, idleMs: 20 })).toEqual(FILE);
  });

  it("gives up when nothing more arrives, instead of waiting for ever", async () => {
    const s = server([300, 0]);
    await expect(downloadWhole("u", { request: s.request, idleMs: 10, deadTries: 3 })).rejects.toThrow(/stopped at 300 of 1000/);
    expect(s.asked).toHaveLength(4);
  });

  it("drops a connection that only trickles, and carries on over a new one", async () => {
    let asked = 0;
    const request = (async (_: string, init?: RequestInit) => {
      const from = Number(/bytes=(\d+)-/.exec(new Headers(init?.headers).get("range") ?? "")?.[1] ?? 0);
      const trickles = asked++ === 0;
      let timer: ReturnType<typeof setInterval>;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          if (!trickles) return void (c.enqueue(FILE.slice(from)), c.close());
          let at = from;
          timer = setInterval(() => c.enqueue(FILE.slice(at, ++at)), 2); // never quiet, never done in time
          init?.signal?.addEventListener("abort", () => (clearInterval(timer), c.error(init.signal!.reason)));
        },
      });
      return new Response(body, {
        status: from ? 206 : 200,
        headers: from ? { "content-range": `bytes ${from}-999/1000` } : { "content-length": "1000" },
      });
    }) as typeof fetch;
    expect(await downloadWhole("u", { request, idleMs: 30, minBytes: 100, totalMs: 1_000 })).toEqual(FILE);
    expect(asked).toBe(2);
  });

  it("gives up after its time limit however slowly bytes trickle", async () => {
    const s = server([1]);
    await expect(downloadWhole("u", { request: s.request, idleMs: 10, totalMs: 60 })).rejects.toThrow(/stopped at/);
  });
});

describe("the key as the browser gets it from this site", () => {
  it("asks again after a failure, and keeps what it got", async () => {
    let down = true;
    let asked = 0;
    const request = (async (path: string) => {
      asked++;
      if (down) return new Response(null, { status: 502 });
      return path.includes("part=")
        ? new Response(new Uint8Array([7]))
        : Response.json({ publicKey: { id: "a" }, crs: { id: "b", capacity: 2048 } });
    }) as typeof fetch;
    await expect(siteKey("r", 97, request)).rejects.toThrow("502");
    down = false;
    const key = await siteKey("r", 97, request);
    expect(key.crsBytes).toEqual({ id: "b", capacity: 2048, bytes: new Uint8Array([7]) });
    const before = asked;
    await siteKey("r", 97, request);
    expect(asked).toBe(before);
  });
});

describe("the server's own copy", () => {
  it("is downloaded once, and a failed download leaves nothing behind", async () => {
    const folder = await mkdtemp(join(tmpdir(), "fhe-key-"));
    const url = "https://s3.example/PUB/CRS/04";
    let asked = 0;
    await expect(kept(url, folder, async () => Promise.reject(new Error("stopped")))).rejects.toThrow("stopped");
    const download = async () => (asked++, new Uint8Array(FILE));
    expect(await kept(url, folder, download)).toEqual(FILE);
    expect(await kept(url, folder, download)).toEqual(FILE);
    expect(asked).toBe(1);
    await rm(folder, { recursive: true });
  });
});
