// Sends the chart series to Upstash Redis, from where the website's read-only route answers. Off until both
// settings exist. It never holds the writer up: the caller does not wait for it.
import { RANGES, type Range, type Series } from './history.ts';

/** Seconds between two sends: 288 commands a day of the free plan's 500,000 a month. */
export const SEND_EVERY = 300;
export const KEY = (stock: string, range: Range) => `vigil:price-history:${stock}:${range}`;
const TIMEOUT_MS = 5_000;

/** The series of every stock, by symbol. */
export type AllSeries = Record<string, Record<Range, Series>>;

/** One MSET for every stock and range, so that a send is one command. */
export async function sendSeries(
  url: string,
  token: string,
  series: AllSeries,
  request: typeof fetch = fetch,
): Promise<void> {
  const response = await request(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify([
      'MSET',
      ...Object.entries(series).flatMap(([stock, ranges]) =>
        RANGES.flatMap((range) => [KEY(stock, range), JSON.stringify(ranges[range])]),
      ),
    ]),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // Only the status: an answer may repeat the address or the token.
  if (!response.ok) throw new Error(`the price history store answered ${response.status}`);
}
