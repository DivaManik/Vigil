// Reads data/tsla-daily.csv. Source and licence: data/README.md.
import { readFileSync } from "node:fs";

export interface Split {
  exDate: string;
  to: bigint;
  from: bigint;
}

export interface PriceRow {
  /** ISO date of the trading day. */
  date: string;
  /** Split-adjusted close, in US cents. */
  priceCents: bigint;
}

export const CSV_PATH = new URL("../data/tsla-daily.csv", import.meta.url);

/** "12.3450" -> 1235n (half up). */
export function toCents(text: string): bigint {
  const [whole, fraction = ""] = text.split(".");
  const tenthsOfCent = BigInt(whole!) * 1000n + BigInt(fraction.padEnd(3, "0").slice(0, 3));
  return (tenthsOfCent + 5n) / 10n;
}

export function adjustCents(cents: bigint, date: string, splits: Split[]): bigint {
  let adjusted = cents;
  for (const s of splits) {
    if (date < s.exDate) adjusted = (adjusted * s.from + s.to / 2n) / s.to;
  }
  return adjusted;
}

export function loadPrices(path: URL = CSV_PATH): PriceRow[] {
  const [header, ...lines] = readFileSync(path, "utf8").trim().split("\n");
  const columns = header!.split(",");
  const date = columns.indexOf("date");
  const close = columns.indexOf("close");
  return lines.map((line) => {
    const cells = line.split(",");
    return { date: cells[date]!, priceCents: toCents(cells[close]!) };
  });
}
