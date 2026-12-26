import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RULES,
  SHARE,
  healthBps,
  openVault,
  tick,
  type Market,
  type Rules,
  type Vault,
} from "../src/vigil-v3.ts";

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

describe("spec v3 as written: the faults the decisions fix", () => {
  it("D12: stockFor(need) ends far below the target", () => {
    const v = vault(5_000n);
    tick(v, at(7_000n), rules());
    assert.ok(healthBps(v, 7_000n) < 12_200n, `${healthBps(v, 7_000n)}`);
  });

  it("D12: a sale larger than the holding transfers nothing (ERC-7984)", () => {
    const v = vault(9_000n);
    tick(v, at(3_000n), rules());
    assert.equal(v.stock, 100n * SHARE);
  });

  it("D13: with no cooldown, ticks in a row keep selling", () => {
    const v = vault(4_000n);
    tick(v, at(7_000n), rules());
    tick(v, at(7_000n), rules());
    assert.ok(v.stock < 91n * SHARE);
  });

  it("D16: the lock can sell while the market is closed", () => {
    const v = vault(4_000n);
    assert.ok(tick(v, at(12_500n, { open: false }), rules()).locked > 0n);
  });
});
