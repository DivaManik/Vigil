// The price history: what it stores and thins, and that nothing wrong with its file reaches the writer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openHistory, thin, type Reading } from '../src/history.ts';
import { sendSeries, type AllSeries } from '../src/history-send.ts';
import { farFrom, mayHold } from '../src/writer.ts';

const T = Date.UTC(2026, 11, 29, 20) / 1000;
const CLOSE = T + 3_600;
const reading = (t: number, price: number | null, more: Partial<Reading> = {}): Reading => ({
  stock: 'TSLAB',
  t,
  price,
  board: price,
  post: null,
  held: false,
  session: 0,
  ...more,
});
const directory = () => mkdtempSync(path.join(tmpdir(), 'history-'));
const inDirectory = async (work: (file: string, at: string) => Promise<void>) => {
  const at = directory();
  try {
    await work(path.join(at, 'price-history.db'), at);
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
};

describe('the chart series', () => {
  const rows = [
    reading(T, 100),
    reading(T + 60, 103),
    reading(T + 120, 99),
    reading(T + 180, 101),
    reading(T + 300, null),
    reading(T + 900, 102, { session: CLOSE }),
    reading(CLOSE - 60, 105, { session: CLOSE }),
  ];

  it('gives open, high, low and close per bucket, and marks the gaps', () => {
    const series = thin('TSLAB', '24h', rows, new Map([[CLOSE, 104.99]]), CLOSE + 60);
    assert.equal(series.label, 'Venus price on BNB Chain mainnet');
    assert.deepEqual(series.points[0], { t: T, o: 100, h: 103, l: 99, c: 101, n: 4 });
    assert.deepEqual(series.points[1], { t: T + 300, gap: true });
    assert.deepEqual(series.points[2], { t: T + 600, gap: true });
    assert.equal(series.updatedAt, CLOSE - 60);
    assert.deepEqual(series.closes, [{ session: CLOSE, price: 105, recorded: 104.99 }]);
  });

  it('keeps a long history under 400 points and drops what is older than the range', () => {
    const long = Array.from({ length: 25 * 24 * 6 }, (_, i) => reading(T + i * 600, 100));
    const end = long.at(-1)!.t;
    assert.ok(thin('TSLAB', 'all', long, new Map(), end).points.length <= 400);
    assert.ok(thin('TSLAB', '7d', long, new Map(), end).points.length <= 337);
    assert.ok(thin('TSLAB', '24h', long, new Map(), end).points.length <= 289);
    assert.deepEqual(thin('TSLAB', 'all', [], new Map(), end).points, []);
  });
});

describe('the price history database', () => {
  it('stores readings, leaves held ones out of the reference, and keeps a daily copy', () =>
    inDirectory(async (file, at) => {
      const history = await openHistory(file);
      assert.equal(history.reference('TSLAB'), null);
      history.add(reading(T, 100));
      history.add(reading(T + 60, 110, { held: true }));
      history.add(reading(T + 120, null));
      assert.equal(history.reference('TSLAB'), 100);
      history.add(reading(T + 60, 139, { stock: 'NVDAB' }), reading(T + 120, null, { stock: 'NVDAB' }));
      assert.equal(history.reference('NVDAB'), 139);
      assert.equal(history.reference('TSLAB'), 100);
      assert.deepEqual(history.stocks(), ['NVDAB', 'TSLAB']);
      assert.equal(history.series('NVDAB', T + 120)!.all.points.length, 1);
      for (let day = 0; day < 9; day++) history.copy(T + day * 86_400);
      assert.equal(readdirSync(at).filter((f) => f.includes('.copy-')).length, 7);
      assert.equal(history.series('TSLAB', T + 120)!['24h'].points.length, 1);
      assert.equal(history.warning, null);
    }));

  it('makes a new file when it is missing, also after it was removed', () =>
    inDirectory(async (file) => {
      const history = await openHistory(file);
      history.add(reading(T, 100));
      rmSync(file);
      assert.equal(history.reference('TSLAB'), null);
      history.add(reading(T + 60, 101));
      assert.ok(existsSync(file));
      assert.equal(history.warning, null);
    }));

  it('warns, and no more, when the directory is missing', async () => {
    const history = await openHistory(path.join(tmpdir(), 'no-such-directory', 'x', 'h.db'));
    history.add(reading(T, 100));
    assert.match(history.warning!, /price history/);
    assert.equal(history.reference('TSLAB'), null);
    assert.equal(history.series('TSLAB', T), null);
  });

  it('gives up on a locked file within its short wait, and goes on when it is free', () =>
    inDirectory(async (file) => {
      const history = await openHistory(file);
      history.add(reading(T, 100));
      const other = new DatabaseSync(file);
      other.exec('BEGIN EXCLUSIVE');
      const started = Date.now();
      history.add(reading(T + 60, 101));
      assert.ok(Date.now() - started < 1_000);
      assert.match(history.warning!, /locked/);
      assert.equal(history.reference('TSLAB'), null);
      other.exec('ROLLBACK');
      other.close();
      history.add(reading(T + 120, 102));
      assert.equal(history.warning, null);
      assert.equal(history.reference('TSLAB'), 102);
    }));

  it('warns on a corrupt file and leaves it as it is', () =>
    inDirectory(async (file) => {
      writeFileSync(file, 'this is not a database, '.repeat(100));
      const history = await openHistory(file);
      history.add(reading(T, 100));
      history.copy(T);
      assert.match(history.warning!, /not a database/);
      assert.equal(history.reference('TSLAB'), null);
      assert.match(readFileSync(file, 'utf8'), /^this is not/);
    }));

  it('warns when the disk is full, and skips the alarm', () =>
    inDirectory(async (file) => {
      (await openHistory(file)).add(reading(T, 100));
      const history = await openHistory(file, { maxPages: 1 });
      for (let i = 1; i < 2_000 && !history.warning; i++) history.add(reading(T + i * 60, 100));
      assert.match(history.warning!, /full/);
      assert.equal(history.reference('TSLAB'), null);
    }));
});

describe('the alarm', () => {
  const dollars = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n;

  it('is for a move of more than 3% either way', () => {
    assert.ok(!farFrom(dollars(400), dollars(412)));
    assert.ok(farFrom(dollars(400), dollars(412.01)));
    assert.ok(farFrom(dollars(400), dollars(387)));
  });

  it('holds one reading only, and none near the expiry or the end of a session', () => {
    const limits = { maxAge: 5_400 };
    const view = { heldLast: false, postedAt: T, now: T + 600, close: 0 };
    assert.ok(mayHold(view, limits));
    assert.ok(!mayHold({ ...view, heldLast: true }, limits));
    assert.ok(!mayHold({ ...view, now: T + 5_100 }, limits));
    assert.ok(!mayHold({ ...view, close: T + 700 }, limits));
    assert.ok(mayHold({ ...view, close: T + 7_000 }, limits));
  });
});

describe('the sender', () => {
  it('sends every range in one command and keeps the answer out of its error', async () => {
    const series = Object.fromEntries(
      (['24h', '7d', 'all'] as const).map((r) => [r, thin('TSLAB', r, [], new Map(), T)]),
    ) as AllSeries[string];
    let body: string[] = [];
    await sendSeries('https://store.example', 'secret', { TSLAB: series }, (async (_: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response('{}');
    }) as typeof fetch);
    assert.equal(body[0], 'MSET');
    assert.equal(body.length, 7);
    await assert.rejects(
      sendSeries(
        'https://store.example',
        'secret',
        { TSLAB: series },
        (async () => new Response('secret', { status: 401 })) as typeof fetch,
      ),
      (error: Error) => !error.message.includes('secret'),
    );
  });
});
