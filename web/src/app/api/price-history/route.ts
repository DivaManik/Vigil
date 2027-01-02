// GET /api/price-history?stock=TSLAB&range=24h|7d|all, read only. The series is made and sent by the price
// writer (docs/price-history.md). It comes from the store when its settings exist, else from the JSON file named
// by PRICE_HISTORY_FILE, and otherwise the answer says there is no data yet.
import { readFile } from "node:fs/promises";
import { redisFromEnv } from "@/lib/guest/limits.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LABEL = "Venus price on BNB Chain mainnet";
const RANGES = ["24h", "7d", "all"];

async function fromStore(stock: string, range: string): Promise<unknown> {
  const redis = redisFromEnv(process.env);
  if (!redis) return null;
  const { url, token } = redis;
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(["GET", `vigil:price-history:${stock}:${range}`]),
    signal: AbortSignal.timeout(5_000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`the price history store answered ${response.status}`);
  const { result } = (await response.json()) as { result: string | null };
  return result ? JSON.parse(result) : null;
}

async function fromFile(stock: string, range: string): Promise<unknown> {
  const file = process.env.PRICE_HISTORY_FILE;
  if (!file) return null;
  const all = JSON.parse(await readFile(/*turbopackIgnore: true*/ file, "utf8"));
  return all?.[stock]?.[range] ?? null;
}

export async function GET(request: Request) {
  const asked = new URL(request.url).searchParams;
  const stock = asked.get("stock") ?? "TSLAB";
  const range = asked.get("range") ?? "24h";
  if (!/^[A-Z0-9]{1,12}$/.test(stock) || !RANGES.includes(range)) {
    return Response.json({ error: "Use range=24h, 7d or all, and a stock symbol such as TSLAB." }, { status: 400 });
  }
  for (const source of [fromStore, fromFile]) {
    try {
      const series = await source(stock, range);
      // A minute at the edge, so that visitors do not each cost the store a command.
      if (series) return Response.json(series, { headers: { "cache-control": "public, max-age=0, s-maxage=60" } });
    } catch (error) {
      console.warn("price-history:", (error as Error).message);
    }
  }
  const none = { label: LABEL, stock, range, status: "no data yet", updatedAt: null, points: [], closes: [] };
  return Response.json(none, { headers: { "cache-control": "no-store" } });
}
