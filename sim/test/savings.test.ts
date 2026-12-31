// D27: the owner takes money out of savings.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RULES,
  INDEX_ONE,
  SHARE,
  ledgerIndex,
  openVault,
  planTick,
  savingsValue,
  setCaution,
  settleTick,
  startTick,
  withdrawSavings,
  type Market,
  type Rules,
  type Vault,
} from '../src/vigil.ts';

const USD = 1_000_000n;
/** The 5% cap of 100 shares, rounded down by the shifted factor. */
const CAP_SALE = 4_999_923n;
const NOW = 1_800_000_000n;
const OPEN: Market = {
  priceCents: 10_000n,
  valid: true,
  confirmed: true,
  possiblyStale: false,
  open: true,
  strict: false,
  now: NOW,
  dt: 0n,
  savingsIndex: INDEX_ONE,
  reserve: 0n,
};
const at = (priceCents: bigint, more: Partial<Market> = {}): Market => ({ ...OPEN, priceCents, ...more });
const rules: Rules = { ...DEFAULT_RULES, spreadBps: 0n };
/** 100 shares; at $100 and Balanced the target allows a debt of $4,117.64. */
function vault(debtUsd: bigint, savingsUsd = 500n): Vault {
  const v = openVault({ stock: 100n * SHARE, debt: debtUsd * USD, priceCents: 10_000n });
  v.savingsShares = savingsUsd * USD;
  return v;
}
const unusable: Partial<Market>[] = [{ valid: false }, { confirmed: false }, { possiblyStale: true }];

describe('D27: withdrawSavings', () => {
  it('pays at or above the target health, also while the market is closed', () => {
    const v = vault(4_000n);
    const closed = { open: false, closePriceCents: 10_000n };
    assert.equal(withdrawSavings(v, 200n * USD, at(10_000n, closed)), 200n * USD);
    assert.equal(savingsValue(v, INDEX_ONE), 300n * USD);
    assert.equal(v.version, 1n);
  });

  it('gives 0 below the target health', () => {
    const v = vault(4_200n); // HF 1.667, above the guard but below the target
    assert.equal(withdrawSavings(v, 1n * USD, OPEN), 0n);
    assert.equal(savingsValue(v, INDEX_ONE), 500n * USD);
  });

  it('uses the target of the chosen caution', () => {
    const v = vault(4_000n);
    setCaution(v, 1);
    assert.equal(withdrawSavings(v, 1n * USD, OPEN), 0n);
  });

  it('pays no more than the savings, leaving no dust', () => {
    const v = vault(0n);
    const index = 1_234_567_891n;
    assert.equal(
      withdrawSavings(v, 10_000n * USD, at(10_000n, { savingsIndex: index })),
      (500n * USD * ledgerIndex(index)) >> 19n,
    );
    assert.equal(v.savingsShares, 0n);
  });

  it('with an unusable price pays only when there is no debt', () => {
    for (const flags of unusable) {
      assert.equal(withdrawSavings(vault(1n), 1n * USD, at(10_000n, flags)), 0n);
      assert.equal(withdrawSavings(vault(0n), 1n * USD, at(10_000n, flags)), 1n * USD);
    }
  });

  // Pause is not an input of the model or of the function: nothing can block the call.
  it('takes no pause flag', () => {
    assert.equal(withdrawSavings.length, 3);
  });

  it('gives 0 between accrual and layer 1, even after switching to a lower caution', () => {
    const v = vault(4_000n);
    setCaution(v, 2); // unsafe under Very careful (guard 2.1 when strict), at target under Balanced
    const market = at(10_000n, { strict: true });
    startTick(v, market, rules);
    setCaution(v, 0);
    assert.equal(withdrawSavings(v, 500n * USD, market), 0n);
    setCaution(v, 2);
    const plan = planTick(v, market, rules);
    assert.equal(settleTick(v, plan, market, rules).paidFromSavings, 500n * USD);
  });

  it('is open again once layer 1 has run', () => {
    const v = vault(4_000n);
    startTick(v, OPEN, rules);
    planTick(v, OPEN, rules);
    assert.equal(withdrawSavings(v, 1n * USD, OPEN), 1n * USD);
  });

  it('is open again once an abandoned plan is stale', () => {
    const v = vault(4_000n);
    startTick(v, OPEN, rules);
    assert.equal(withdrawSavings(v, 1n * USD, at(10_000n, { now: NOW + 120n })), 0n);
    assert.equal(withdrawSavings(v, 1n * USD, at(10_000n, { now: NOW + 121n })), 1n * USD);
  });

  it('does not stop a pending sale', () => {
    const v = vault(4_000n, 0n); // at $70: HF 1.225
    const plan = planTick(v, at(7_000n), rules);
    assert.equal(withdrawSavings(v, 1n * USD, at(7_000n)), 0n);
    assert.equal(settleTick(v, plan, at(7_000n), rules).sold, CAP_SALE);
  });
});
