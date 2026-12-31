// The read-only route of the price history: from the store, else from a file, else "no data yet".
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GET } from "../src/app/api/price-history/route.ts";

const get = async (query = "") => {
  const response = await GET(new Request(`http://site.test/api/price-history${query}`));
  return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() };
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /api/price-history", () => {
  it("says there is no data yet without a store or a file", async () => {
    const { status, body, cache } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({ stock: "TSLAB", range: "24h", status: "no data yet", points: [] });
    expect(body.label).toBe("Venus price on BNB Chain mainnet");
    expect(cache).toBe("no-store");
  });

  it("refuses a range or a stock it does not know the form of", async () => {
    expect((await get("?range=1y")).status).toBe(400);
    expect((await get("?stock=../x")).status).toBe(400);
  });

  it("answers from a local file, by stock and range", async () => {
    const directory = await mkdtemp(join(tmpdir(), "history-"));
    const file = join(directory, "series.json");
    await writeFile(file, JSON.stringify({ NVDAB: { "7d": { stock: "NVDAB", points: [1] } } }));
    vi.stubEnv("PRICE_HISTORY_FILE", file);
    expect((await get("?stock=NVDAB&range=7d")).body).toEqual({ stock: "NVDAB", points: [1] });
    expect((await get("?range=7d")).body.status).toBe("no data yet");
    await rm(directory, { recursive: true });
  });

  it("answers from the store, asking for one key, and copes when the store fails", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://store.example");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
    const request = vi.fn(async () => Response.json({ result: JSON.stringify({ points: [2] }) }));
    vi.stubGlobal("fetch", request);
    const answer = await get("?range=all");
    expect(answer.body).toEqual({ points: [2] });
    expect(answer.cache).toContain("s-maxage=60");
    expect(JSON.parse((request.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual(["GET", "vigil:price-history:TSLAB:all"]);
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    expect((await get()).body.status).toBe("no data yet");
  });
});
