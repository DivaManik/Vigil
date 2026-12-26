import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isConfirmedAt, liquidate, runScenario, type ScenarioConfig } from '../src/scenario.ts';
import { SHARE } from '../src/vigil.ts';
import type { PriceRow } from '../src/data.ts';

const USD = 1_000_000n;
const rows = (...closes: [string, bigint][]): PriceRow[] => closes.map(([date, priceCents]) => ({ date, priceCents }));
const config: ScenarioConfig = {
  ruleSet: 'decided',
  shares: 100n,
  startLtvBps: 4_000n,
  borrowAprBps: 0n,
  spreadBps: 0n,
  caution: 0,
};
const sold = (data: PriceRow[], more: Partial<ScenarioConfig> = {}) =>
  100n * SHARE - runScenario(data, { ...config, ...more }, { lastDayIsGap: false }).vigil.stock;

describe('typical liquidation-based loan (70% threshold, 10% penalty, 50% close factor)', () => {
  it('does nothing at or above the threshold', () => {
    const loan = { stock: 100n * SHARE, debt: 4_900n * USD };
    assert.equal(liquidate(loan, 7_000n).penalty, 0n);
  });

  it('repays half the debt and seizes 110% of it', () => {
    const loan = { stock: 100n * SHARE, debt: 5_000n * USD };
    const result = liquidate(loan, 7_000n);
    assert.equal(loan.debt, 2_500n * USD);
    assert.equal(result.penalty, 250n * USD);
    assert.ok(loan.stock >= 60_714_285n && loan.stock <= 60_714_286n, `${loan.stock}`);
  });

  it('stops at zero collateral and leaves the bad debt', () => {
    const loan = { stock: 100n * SHARE, debt: 5_000n * USD };
    liquidate(loan, 1_000n);
    assert.equal(loan.stock, 0n);
    assert.ok(loan.debt > 0n);
  });
});

describe('scenario, decided rules', () => {
  // 10% down from 100 to 90: HF 1.575 at a 40% start, between 1.4 and the strict 1.6.
  const midweek = rows(['2022-01-04', 10_000n], ['2022-01-05', 9_000n], ['2022-01-06', 9_000n]);
  const friday = rows(['2022-01-06', 10_000n], ['2022-01-07', 9_000n], ['2022-01-10', 9_000n]);

  it('gives both sides the same start', () => {
    const r = runScenario(rows(['2022-01-04', 10_000n], ['2022-01-05', 10_000n]), config);
    assert.equal(r.startDebt, 4_000n * USD);
    assert.equal(r.typical.equity, 6_000n * USD);
  });

  it('D14: refuses to start above the borrow limit, which spec v3 allowed', () => {
    const flat = rows(['2022-01-04', 10_000n]);
    assert.throws(() => runScenario(flat, { ...config, startLtvBps: 5_000n }), /borrow limit/);
    runScenario(flat, { ...config, ruleSet: 'v3', startLtvBps: 5_000n });
  });

  it('D5: the strict target applies before a long close only', () => {
    assert.equal(sold(midweek), 0n);
    assert.ok(sold(friday) > 0n);
  });

  it('D13: a day has 13 half-hour slots, so at most 13 capped sales', () => {
    // -26% from a 40% start: HF 1.295, needs several 5% steps but is no emergency.
    const crash = rows(['2022-01-04', 10_000n], ['2022-01-05', 8_600n], ['2022-01-06', 7_400n]);
    const left = 100n * SHARE - sold(crash);
    assert.ok(left < 95n * SHARE, 'more than one slot sold');
    assert.ok(left > 50n * SHARE, 'stopped once above the defend target');
  });

  it('D2: a move over 15% is unconfirmed in the first slot only', () => {
    assert.equal(isConfirmedAt(10_000n, 8_400n, 0), false);
    assert.equal(isConfirmedAt(10_000n, 8_400n, 1), true);
    assert.equal(isConfirmedAt(10_000n, 8_500n, 0), true);
  });

  it('accrues interest over calendar days on both sides', () => {
    const data = rows(['2021-01-04', 10_000n], ['2022-01-04', 10_000n]);
    const r = runScenario(data, { ...config, startLtvBps: 1_000n, borrowAprBps: 500n });
    assert.equal(r.vigil.debt, 1_050_000_628n);
    assert.equal(r.typical.debt, 1_050n * USD);
  });

  it('records one series point per trading day', () => {
    const r = runScenario(friday, config);
    assert.deepEqual(
      r.series.map((p) => p.date),
      friday.map((p) => p.date),
    );
  });
});
