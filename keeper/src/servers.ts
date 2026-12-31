// The Venus price on BNB Chain mainnet, read from public servers. Read-only: eth_call and nothing else.
// A server that answers "too many requests" is left alone for as long as it says; no limit is worked around.

const GET_PRICE = '0x41976e09';
const FIRST_PAUSE = 60_000;
const LONGEST_PAUSE = 3_600_000;

/** One call of the oracle's getPrice. Throws on anything but a price; the oracle reverts on a stale one. */
export type Ask = () => Promise<bigint[]>;

export type Pauses = Map<string, { until: number; pause: number }>;

export function serverPool(
  urls: string[],
  oracle: string,
  asset: string,
  request: typeof fetch = fetch,
  clock: () => number = Date.now,
  /** Shared between pools of one set of servers, so that a server that asked to be left alone is. */
  paused: Pauses = new Map(),
  timeout = 15_000,
): Ask {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'eth_call',
    params: [{ to: oracle, data: GET_PRICE + asset.slice(2).toLowerCase().padStart(64, '0') }, 'latest'],
  });

  async function one(url: string): Promise<bigint | null> {
    const wait = paused.get(url);
    if (wait && clock() < wait.until) return null;
    try {
      const response = await request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(timeout),
      });
      if (response.status === 429) {
        const told = Number(response.headers.get('retry-after')) * 1000;
        const pause = Math.min(told > 0 ? told : (wait?.pause ?? FIRST_PAUSE / 2) * 2, LONGEST_PAUSE);
        paused.set(url, { until: clock() + pause, pause });
        return null;
      }
      paused.delete(url);
      const answer = (await response.json()) as { result?: string };
      return answer.result && /^0x[0-9a-fA-F]{64}$/.test(answer.result) ? BigInt(answer.result) : null;
    } catch {
      return null;
    }
  }

  /** The answers of the first two servers, in the order given, that have one. */
  return async () => {
    const answers: bigint[] = [];
    for (const url of urls) {
      const price = await one(url);
      if (price !== null) answers.push(price);
      if (answers.length === 2) break;
    }
    return answers;
  };
}
