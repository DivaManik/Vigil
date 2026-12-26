import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SPEC_TIERS,
  RECOMMENDED_TIERS,
  borrowAprBps,
  splitInterest,
  marginBps,
  worstMarginBps,
  annualisedCompoundBps,
} from "../src/rates.ts";

const USD = 1_000_000n;
const S = 1_000_000n * USD;
const atU = (bps: bigint) => (S * bps) / 10_000n;

describe("borrow curve (spec 6.7)", () => {
  it("T-19: picks 5 / 7 / 12% by utilisation", () => {
    assert.equal(borrowAprBps(atU(1_000n), S, "gt"), 500n);
    assert.equal(borrowAprBps(atU(6_500n), S, "gt"), 700n);
    assert.equal(borrowAprBps(atU(9_000n), S, "gt"), 1200n);
  });

  it("the spec code (>=) and spec text (<=50%) disagree exactly on the boundaries", () => {
    assert.equal(borrowAprBps(atU(5_000n), S, "gte"), 700n);
    assert.equal(borrowAprBps(atU(5_000n), S, "gt"), 500n);
    assert.equal(borrowAprBps(atU(8_000n), S, "gte"), 1200n);
    assert.equal(borrowAprBps(atU(8_000n), S, "gt"), 700n);
  });

  it("an empty pool is top tier with >= and bottom tier with >", () => {
    assert.equal(borrowAprBps(0n, 0n, "gte"), 1200n);
    assert.equal(borrowAprBps(0n, 0n, "gt"), 500n);
  });
});

describe("85/10/5 split", () => {
  it("T-28: the three parts always add up to the interest", () => {
    for (const interest of [0n, 1n, 19n, 99n, 100n, 101n, 12_345_678n]) {
      const p = splitInterest(interest);
      assert.equal(p.lenders + p.reserve + p.keeper, interest);
      assert.equal(p.reserve, (interest * 10n) / 100n);
      assert.equal(p.keeper, (interest * 5n) / 100n);
    }
  });
});

describe("lender tier solvency (T-27)", () => {
  it("spec tiers: margin at each worst point, after the split", () => {
    const w = worstMarginBps(SPEC_TIERS, "gte", { split: true });
    assert.deepEqual(
      w.map((t) => [t.atUtilBps, t.marginBps]),
      [
        [0n, 0n],
        [5_000n, 22n],
        [8_000n, 186n],
      ],
    );
  });

  it("recommended tiers keep at least 20 bps at every utilisation up to 150%", () => {
    for (let u = 0n; u <= 15_000n; u++) {
      const m = marginBps(atU(u), S, RECOMMENDED_TIERS, "gt", { split: true });
      assert.ok(m >= 20n, `u=${u} margin=${m}`);
    }
  });

  it("recommended tiers survive lenders compounding while income is simple interest", () => {
    const w = worstMarginBps(RECOMMENDED_TIERS, "gt", { split: true });
    w.forEach((tier, i) => {
      const income = RECOMMENDED_TIERS[i]! + tier.marginBps;
      assert.ok(annualisedCompoundBps(RECOMMENDED_TIERS[i]!) <= income);
    });
  });

  it("the spec bottom tier does not survive that", () => {
    assert.ok(annualisedCompoundBps(SPEC_TIERS[0]) > 350n);
  });
});
