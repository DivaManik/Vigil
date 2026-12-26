import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RULES,
  SHARE,
  healthBps,
  openVault,
  tick,
  valueOf,
  type Market,
  type Rules,
  type Vault,
} from "../src/vigil.ts";

const USD = 1_000_000n;
const OPEN: Market = { priceCents: 10_000n, open: true, nearClose: false, dt: 0n };
const at = (priceCents: bigint, more: Partial<Market> = {}): Market => ({ ...OPEN, priceCents, ...more });
const rules = (more: Partial<Rules> = {}): Rules => ({ ...DEFAULT_RULES, spreadBps: 0n, ...more });

/** 100 shares bought at $100, Balanced, lock +20% / 30%. */
function vault(debtUsd: bigint, savingsUsd = 0n): Vault {
  const v = openVault({ stock: 100n * SHARE, debt: debtUsd * USD, priceCents: 10_000n });
  v.savings = savingsUsd * USD;
  return v;
}

describe("units (spec 6.2)", () => {
  it("values 100 shares at $100 as 10,000 USD with 6 decimals", () => {
    assert.equal(valueOf(100n * SHARE, 10_000n), 10_000n * USD);
    assert.equal(healthBps(vault(5_000n), 10_000n), 14_000n);
  });
});

describe("profit lock (F-06)", () => {
  it("T-07: +25% sells 30% of the gain into savings and moves the anchor", () => {
    const v = vault(4_000n);
    const event = tick(v, at(12_500n), rules());
    assert.equal(event.code, 1);
    assert.equal(v.savings, 750n * USD); // 30% of 2,500
    assert.equal(v.stock, 94n * SHARE);
    assert.equal(v.anchorValue, valueOf(v.stock, 12_500n));
    assert.equal(v.debt, 4_000n * USD);
  });

  it("T-08: +10% does nothing with a 20% trigger", () => {
    const v = vault(4_000n);
    assert.equal(tick(v, at(11_000n), rules()).code, 0);
    assert.equal(v.stock, 100n * SHARE);
  });
});

describe("defence layers (F-07..F-10)", () => {
  it("T-09: repays from savings up to the target and keeps every share", () => {
    const v = vault(4_000n, 3_000n);
    const event = tick(v, at(7_000n), rules()); // value 7,000: HF 1.225
    assert.equal(event.code, 2);
    assert.equal(v.stock, 100n * SHARE);
    assert.equal(healthBps(v, 7_000n), 17_000n);
  });

  it("T-10: with no savings it sells at most 5% per tick", () => {
    const v = vault(4_000n);
    assert.equal(tick(v, at(7_000n), rules()).code, 4);
    assert.equal(v.stock, 95n * SHARE);
    assert.equal(v.debt, 3_650n * USD);
  });

  it("T-11: below 1.05 it sells more than 5%, without a penalty", () => {
    const v = vault(5_000n);
    const event = tick(v, at(7_000n), rules({ sellSizing: "gross-up" })); // HF 0.98
    assert.equal(event.code, 5);
    assert.ok(100n * SHARE - v.stock > 5n * SHARE);
    assert.ok(healthBps(v, 7_000n) >= 17_000n);
    const repaid = 5_000n * USD - v.debt;
    assert.equal(repaid, valueOf(100n * SHARE - v.stock, 7_000n));
  });

  it("SPEC BUG: stockFor(need) as written ends far below the target", () => {
    const v = vault(5_000n);
    tick(v, at(7_000n), rules({ sellSizing: "spec" }));
    assert.ok(healthBps(v, 7_000n) < 12_200n, `${healthBps(v, 7_000n)}`);
  });

  it("T-12: market closed and no savings: nothing is sold, code 6", () => {
    const v = vault(5_000n);
    assert.equal(tick(v, at(7_000n, { open: false }), rules()).code, 6);
    assert.equal(v.stock, 100n * SHARE);
    assert.equal(v.debt, 5_000n * USD);
  });

  it("T-13: near the close, HF between 1.4 and 1.6 is defended with code 3", () => {
    const v = vault(4_600n, 3_000n); // HF 1.52
    assert.equal(tick(v, at(10_000n), rules()).code, 0);
    assert.equal(tick(v, at(10_000n, { nearClose: true }), rules()).code, 3);
    assert.equal(healthBps(v, 10_000n), 17_000n);
  });

  it("T-14: the three caution choices repay to three different targets", () => {
    const after = [0, 1, 2].map((caution) => {
      const v = vault(5_000n, 9_000n);
      v.caution = caution as 0 | 1 | 2;
      tick(v, at(7_000n), rules());
      return healthBps(v, 7_000n);
    });
    assert.deepEqual(after, [17_000n, 20_000n, 23_000n]);
  });

  it("a sale larger than the holding transfers nothing as written (ERC-7984)", () => {
    const v = vault(9_000n);
    tick(v, at(3_000n), rules({ sellSizing: "spec" }));
    assert.equal(v.stock, 100n * SHARE);
    const fixed = vault(9_000n);
    tick(fixed, at(3_000n), rules({ sellSizing: "gross-up" }));
    assert.equal(fixed.stock, 0n);
    assert.equal(fixed.debt, 6_000n * USD);
  });
});

describe("accrual and spread", () => {
  it("adds borrower interest rounded up and savings interest rounded down", () => {
    const v = vault(1_000n, 1_000n);
    tick(v, at(10_000n, { dt: 31_536_000n }), rules({ borrowAprBps: 500n }));
    assert.equal(v.debt, 1_050n * USD);
    assert.equal(v.savings, 1_035n * USD);
  });

  it("a market-maker spread reduces what a sale repays", () => {
    const v = vault(4_000n);
    tick(v, at(7_000n), rules({ spreadBps: 100n }));
    assert.equal(v.debt, 4_000n * USD - (350n * USD * 99n) / 100n);
  });
});
