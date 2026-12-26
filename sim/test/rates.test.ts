import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SPEC_TIERS,
  DECIDED_TIERS,
  borrowAprBps,
  splitInterest,
  marginBps,
  worstMarginBps,
  PAUSED_TIERS,
  annualisedCompoundBps,
} from '../src/rates.ts';

const USD = 1_000_000n;
const S = 1_000_000n * USD;
const atU = (bps: bigint) => (S * bps) / 10_000n;

describe('borrow curve (spec 6.7)', () => {
  it('T-19: picks 5 / 7 / 12% by utilisation', () => {
    assert.equal(borrowAprBps(atU(1_000n), S, 'gt'), 500n);
    assert.equal(borrowAprBps(atU(6_500n), S, 'gt'), 700n);
    assert.equal(borrowAprBps(atU(9_000n), S, 'gt'), 1200n);
  });

  it('the spec code (>=) and spec text (<=50%) disagree exactly on the boundaries', () => {
    assert.equal(borrowAprBps(atU(5_000n), S, 'gte'), 700n);
    assert.equal(borrowAprBps(atU(5_000n), S, 'gt'), 500n);
    assert.equal(borrowAprBps(atU(8_000n), S, 'gte'), 1200n);
    assert.equal(borrowAprBps(atU(8_000n), S, 'gt'), 700n);
  });

  it('an empty pool is top tier with >= and bottom tier with >', () => {
    assert.equal(borrowAprBps(0n, 0n, 'gte'), 1200n);
    assert.equal(borrowAprBps(0n, 0n, 'gt'), 500n);
  });
});

describe('85/10/5 split', () => {
  it('T-28: the three parts always add up to the interest', () => {
    for (const interest of [0n, 1n, 19n, 99n, 100n, 101n, 12_345_678n]) {
      const p = splitInterest(interest);
      assert.equal(p.lenders + p.reserve + p.keeper, interest);
      assert.equal(p.reserve, (interest * 104_857n) >> 20n);
      assert.equal(p.keeper, (interest * 52_428n) >> 20n);
    }
  });
});

describe('lender tier solvency (T-27)', () => {
  it('spec tiers: margin at each worst point, after the split', () => {
    const w = worstMarginBps(SPEC_TIERS, 'gte', { split: true });
    assert.deepEqual(
      w.map((t) => [t.atUtilBps, t.marginBps]),
      [
        [0n, 0n],
        [5_000n, 22n],
        [8_000n, 186n],
      ],
    );
  });

  it('decided tiers keep at least 20 bps at every utilisation up to 150%', () => {
    for (let u = 0n; u <= 15_000n; u++) {
      const m = marginBps(atU(u), S, DECIDED_TIERS, 'gt', { split: true });
      assert.ok(m >= 20n, `u=${u} margin=${m}`);
    }
  });

  it('decided tiers survive lenders compounding while income is simple interest', () => {
    const w = worstMarginBps(DECIDED_TIERS, 'gt', { split: true });
    w.forEach((tier, i) => {
      const income = DECIDED_TIERS[i]! + tier.marginBps;
      assert.ok(annualisedCompoundBps(DECIDED_TIERS[i]!) <= income);
    });
  });

  it('the spec bottom tier does not survive that', () => {
    assert.ok(annualisedCompoundBps(SPEC_TIERS[0]) > 350n);
  });
});

describe('lender tiers while the ledger does not accrue (D34)', () => {
  it('are covered by borrower interest alone', () => {
    const margins = worstMarginBps(PAUSED_TIERS, 'gt', { split: true, idleAprBps: 0n });
    assert.deepEqual(
      margins.map((m) => m.marginBps),
      [0n, 22n, 116n],
    );
  });
});
