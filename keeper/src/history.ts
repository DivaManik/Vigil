// The mainnet price the writer reads each minute, kept in a SQLite file, and the chart series made from it
// (docs/price-history.md). The database is a help, never a condition: nothing here throws to the writer, and a
// missing, locked, corrupt or full database leaves only a warning.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

export const LABEL = 'Venus price on BNB Chain mainnet';
/** The stock the writer posts to the board; the others are only stored. */
export const MAIN_STOCK = 'TSLAB';
export const RANGES = ['24h', '7d', 'all'] as const;
export type Range = (typeof RANGES)[number];

/** The longest a locked database is waited for, in milliseconds. */
const LOCK_WAIT = 100;
/** The part of a session its closing price is taken from, as the price source records it (seconds). */
const CLOSING_WINDOW = 1_800;
/** Daily copies kept beside the file. */
const COPIES = 7;

/** One stock at one minute. Prices in dollars; `price` is null when mainnet gave none: a gap, never a made-up price. */
export interface Reading {
  stock: string;
  /** Unix seconds, UTC. */
  t: number;
  price: number | null;
  board: number | null;
  /** The hash of the post made with this reading. */
  post: string | null;
  /** Held by the alarm: not yet taken as the reference for the next one. */
  held: boolean;
  /** When the session under way closes, unix seconds; 0 outside one or when unknown. */
  session: number;
}

export type Point = { t: number; gap: true } | { t: number; o: number; h: number; l: number; c: number; n: number };

export interface Series {
  label: string;
  stock: string;
  range: Range;
  bucketSeconds: number;
  /** The newest reading, unix seconds; null when there is none. */
  updatedAt: number | null;
  points: Point[];
  /** `price`: the last mainnet reading in the session's last half hour; `recorded`: what the vault holds. */
  closes: { session: number; price: number | null; recorded: number | null }[];
}

const SPANS: Record<Range, number> = { '24h': 86_400, '7d': 7 * 86_400, all: Infinity };
const BUCKETS: Record<'24h' | '7d', number> = { '24h': 300, '7d': 1_800 };
/** For `all`: the smallest of these that keeps it under 400 points. */
const STEPS = [3_600, 7_200, 14_400, 21_600, 43_200, 86_400];
const MOST_POINTS = 400;

export function thin(
  stock: string,
  range: Range,
  rows: Pick<Reading, 't' | 'price' | 'session'>[],
  recorded: Map<number, number>,
  now: number,
): Series {
  const since = now - SPANS[range];
  const kept = rows.filter((r) => r.t > since && r.t <= now);
  // Nothing is shown from before the first reading: that is not a gap.
  const first = rows.length ? Math.max(since, rows[0]!.t) : now;
  const bucket =
    range === 'all' ? (STEPS.find((step) => (now - first) / step < MOST_POINTS) ?? STEPS.at(-1)!) : BUCKETS[range];
  const filled = new Map<number, Extract<Point, { o: number }>>();
  let updatedAt: number | null = null;
  for (const { t, price } of kept) {
    if (price === null) continue;
    updatedAt = t;
    const at = t - (t % bucket);
    const p = filled.get(at);
    if (!p) filled.set(at, { t: at, o: price, h: price, l: price, c: price, n: 1 });
    else {
      p.h = Math.max(p.h, price);
      p.l = Math.min(p.l, price);
      p.c = price;
      p.n++;
    }
  }
  const points: Point[] = [];
  if (kept.length) {
    for (let at = kept[0]!.t - (kept[0]!.t % bucket); at <= now; at += bucket) {
      // The bucket under way is not a gap yet.
      if (filled.has(at)) points.push(filled.get(at)!);
      else if (at + bucket <= now) points.push({ t: at, gap: true });
    }
  }
  const sessions = [...new Set(rows.map((r) => r.session))].filter((s) => s > 0 && s <= now && s > since);
  const closes = sessions.map((session) => {
    const last = rows.findLast((r) => r.price !== null && r.t <= session && r.t > session - CLOSING_WINDOW);
    return { session, price: last?.price ?? null, recorded: recorded.get(session) ?? null };
  });
  return { label: LABEL, stock, range, bucketSeconds: bucket, updatedAt, points, closes };
}

type Database = import('node:sqlite').DatabaseSync;

export interface History {
  /** Why the last operation on the database failed; null when it worked. */
  readonly warning: string | null;
  /** A stock's last reading not held by the alarm; null when there is none or the database does not work. */
  reference(stock: string): number | null;
  add(...readings: Reading[]): void;
  /** The closing price the vault holds for a session. */
  recorded(stock: string, session: number, price: number): void;
  /** Once a UTC day, a whole copy beside the file. */
  copy(now: number): void;
  /** The stocks with rows. */
  stocks(): string[];
  /** Every range of one stock, or null when the database does not work. */
  series(stock: string, now: number): Record<Range, Series> | null;
}

export async function openHistory(file: string, { maxPages = 0 } = {}): Promise<History> {
  // A Node without SQLite must still run the writer.
  const sqlite = await import('node:sqlite').catch(() => null);
  let warning: string | null = null;
  /** The last write failed, so the newest row is not the last reading. */
  let behind = false;
  let copied = '';

  /** Opened for each use, so that a file removed or replaced meanwhile is noticed. */
  function use<T>(work: (db: Database) => T): { value: T } | null {
    let db: Database | undefined;
    try {
      if (!sqlite) throw new Error('this Node has no SQLite');
      db = new sqlite.DatabaseSync(file);
      db.exec(`PRAGMA busy_timeout = ${LOCK_WAIT}`);
      if (maxPages) db.exec(`PRAGMA max_page_count = ${maxPages}`);
      db.exec(
        'CREATE TABLE IF NOT EXISTS readings (stock TEXT NOT NULL, t INTEGER NOT NULL, price REAL, board REAL, ' +
          'post TEXT, held INTEGER NOT NULL, session INTEGER NOT NULL, PRIMARY KEY (stock, t));' +
          'CREATE TABLE IF NOT EXISTS closes (stock TEXT NOT NULL, session INTEGER NOT NULL, ' +
          'price REAL NOT NULL, PRIMARY KEY (stock, session))',
      );
      const value = work(db);
      warning = null;
      return { value };
    } catch (error) {
      warning = `price history: ${String((error as Error).message)
        .split('\n')[0]!
        .slice(0, 200)}`;
      return null;
    } finally {
      try {
        db?.close();
      } catch {
        // Nothing to do about it.
      }
    }
  }

  return {
    get warning() {
      return warning;
    },
    reference(stock) {
      if (behind || !existsSync(file)) return null;
      const found = use((db) =>
        db
          .prepare(
            'SELECT price FROM readings WHERE stock = ? AND price IS NOT NULL AND held = 0 ORDER BY t DESC LIMIT 1',
          )
          .get(stock),
      );
      return (found?.value?.price as number | undefined) ?? null;
    },
    add(...readings) {
      behind = !use((db) => {
        const insert = db.prepare('INSERT OR REPLACE INTO readings VALUES (?, ?, ?, ?, ?, ?, ?)');
        db.exec('BEGIN');
        for (const r of readings) insert.run(r.stock, r.t, r.price, r.board, r.post, r.held ? 1 : 0, r.session);
        db.exec('COMMIT');
      });
    },
    recorded(stock, session, price) {
      use((db) => db.prepare('INSERT OR REPLACE INTO closes VALUES (?, ?, ?)').run(stock, session, price));
    },
    copy(now) {
      const day = new Date(now * 1000).toISOString().slice(0, 10);
      if (day === copied) return;
      const directory = path.dirname(file);
      const name = `${path.basename(file)}.copy-`;
      const target = path.join(directory, `${name}${day}`);
      const made =
        existsSync(target) ||
        !!use((db) => {
          try {
            db.prepare('VACUUM INTO ?').run(target);
          } catch (error) {
            // Half a copy is no copy.
            rmSync(target, { force: true });
            throw error;
          }
        });
      if (!made) return;
      copied = day;
      try {
        const copies = readdirSync(directory)
          .filter((f) => f.startsWith(name))
          .sort();
        for (const old of copies.slice(0, -COPIES)) rmSync(path.join(directory, old), { force: true });
      } catch {
        // They are removed another day.
      }
    },
    stocks() {
      const found = use((db) => db.prepare('SELECT DISTINCT stock FROM readings ORDER BY stock').all());
      return found?.value.map((r) => String(r.stock)) ?? [];
    },
    series(stock, now) {
      const found = use((db) => ({
        rows: db
          .prepare('SELECT t, price, session FROM readings WHERE stock = ? ORDER BY t')
          .all(stock) as unknown as Reading[],
        recorded: db.prepare('SELECT session, price FROM closes WHERE stock = ?').all(stock) as {
          session: number;
          price: number;
        }[],
      }));
      if (!found) return null;
      const recorded = new Map(found.value.recorded.map((c) => [c.session, c.price]));
      const made = RANGES.map((range) => [range, thin(stock, range, found.value.rows, recorded, now)]);
      return Object.fromEntries(made) as Record<Range, Series>;
    },
  };
}
