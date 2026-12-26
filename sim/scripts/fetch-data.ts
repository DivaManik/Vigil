// Downloads TSLA daily prices from DoltHub's public SQL API and writes data/tsla-daily.csv.
// Source: https://www.dolthub.com/repositories/post-no-preference/stocks (CC BY-SA 4.0).
// Run: node scripts/fetch-data.ts
import { writeFileSync } from 'node:fs';
import { CSV_PATH, adjustCents, toCents, type Split } from '../src/data.ts';

const API = 'https://www.dolthub.com/api/v1alpha1/post-no-preference/stocks';
const SYMBOL = 'TSLA';
const YEARS = [2021, 2022, 2023, 2024, 2025];

type Row = Record<string, string>;

async function query(ref: string, sql: string): Promise<Row[]> {
  const res = await fetch(`${API}/${ref}?q=${encodeURIComponent(sql)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { query_execution_status: string; query_execution_message: string; rows: Row[] };
  // A timed-out query still returns some rows, so anything but Success is fatal.
  if (body.query_execution_status !== 'Success') throw new Error(body.query_execution_message);
  return body.rows;
}

/** Point lookups by (date, symbol): a plain date range does not finish within the API time limit. */
function weekdays(year: number): string[] {
  const days: string[] = [];
  for (let d = new Date(Date.UTC(year, 0, 1)); d.getUTCFullYear() === year; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() % 6 !== 0) days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

const factor = (text: string) => {
  if (!/^\d+(\.0+)?$/.test(text)) throw new Error(`non-integer split factor ${text}`);
  return BigInt(text.split('.')[0]!);
};

const commit = (await query('master', "SELECT HASHOF('HEAD') AS h"))[0]!.h!;
const splits: Split[] = (await query('master', `SELECT * FROM split WHERE act_symbol='${SYMBOL}'`)).map((r) => ({
  exDate: r.ex_date!,
  to: factor(r.to_factor!),
  from: factor(r.for_factor!),
}));

const usd = (cents: bigint) => `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
const lines = ['date,open,high,low,close,volume,raw_close'];
const missing: string[] = [];
/** The API cancels queries after about a minute, so ask for few days at a time and retry. */
async function batch(dates: string[]): Promise<Row[]> {
  const keys = dates.map((d) => `('${d}','${SYMBOL}')`).join(',');
  for (let attempt = 1; ; attempt++) {
    try {
      return await query(
        'master',
        `SELECT date,open,high,low,close,volume FROM ohlcv WHERE (date,act_symbol) IN (${keys})`,
      );
    } catch (error) {
      if (attempt === 5) throw error;
      console.log(`retry ${attempt} from ${dates[0]}: ${String(error)}`);
    }
  }
}

const BATCH = 40;
const all = YEARS.flatMap(weekdays);
for (let i = 0; i < all.length; i += BATCH) {
  const dates = all.slice(i, i + BATCH);
  const rows = (await batch(dates)).sort((a, b) => a.date!.localeCompare(b.date!));
  const found = new Set(rows.map((r) => r.date));
  missing.push(...dates.filter((d) => !found.has(d)));
  for (const r of rows) {
    const price = (column: string) => usd(adjustCents(toCents(r[column]!), r.date!, splits));
    // Volume is kept as published (not split-adjusted).
    lines.push([r.date, price('open'), price('high'), price('low'), price('close'), r.volume, r.close].join(','));
  }
  console.log(`${dates[0]}..${dates.at(-1)}: ${rows.length} rows`);
}

writeFileSync(CSV_PATH, `${lines.join('\n')}\n`);
console.log(`commit ${commit}`);
console.log(`splits ${splits.map((s) => `${s.exDate} ${s.to}:${s.from}`).join(', ')}`);
console.log(`weekdays without data (${missing.length}): ${missing.join(' ')}`);
