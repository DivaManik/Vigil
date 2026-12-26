import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { adjustCents, loadPrices, toCents } from '../src/data.ts';

describe('price data', () => {
  it('converts decimal text to integer cents without floating point', () => {
    assert.equal(toCents('1199.7800'), 119_978n);
    assert.equal(toCents('101.8100'), 10_181n);
    assert.equal(toCents('0.0050'), 1n);
  });

  it('divides prices before a split by the ratio and leaves later ones alone', () => {
    const splits = [{ exDate: '2022-08-25', to: 3n, from: 1n }];
    assert.equal(adjustCents(90_000n, '2022-08-24', splits), 30_000n);
    assert.equal(adjustCents(29_600n, '2022-08-25', splits), 29_600n);
  });

  it('loads the committed TSLA series: ordered, positive, no split jump', () => {
    const rows = loadPrices();
    assert.ok(rows.length > 1_200, `${rows.length} rows`);
    for (let i = 1; i < rows.length; i++) {
      const [prev, row] = [rows[i - 1]!, rows[i]!];
      assert.ok(row.date > prev.date, row.date);
      assert.ok(row.priceCents > 0n, row.date);
      // An unadjusted 3:1 split would show as a fall of about two thirds.
      assert.ok(row.priceCents * 100n > prev.priceCents * 70n, `jump on ${row.date}`);
    }
  });
});
