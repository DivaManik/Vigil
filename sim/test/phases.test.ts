// A tick split into a plan and a settlement, with owner calls in between (D20, D25).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RULES,
  INDEX_ONE,
  SHARE,
  borrow,
  deposit,
  healthBps,
  openVault,
  planIsStale,
  planTick,
  repay,
  setCaution,
  settleTick,
  tick,
  withdrawStock,
  type Market,
  type Rules,
  type Vault,
} from '../src/vigil.ts';

const USD = 1_000_000n;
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
/** The 5% cap of 100 shares: floor(2^20 / 20) / 2^20, so a little under 5 shares. */
const CAP_SALE = 4_999_923n;
const vault = (debtUsd: bigint): Vault => openVault({ stock: 100n * SHARE, debt: debtUsd * USD, priceCents: 10_000n });

describe('D20: owner calls never cancel a pending sale', () => {
  it('still sells, within the cap, after the owner spams small repays', () => {
    const v = vault(4_000n); // at $70: HF 1.225
    const plan = planTick(v, at(7_000n), rules);
    assert.equal(plan.sellAmount, CAP_SALE);
    for (let i = 0; i < 50; i++) repay(v, 1n * USD);
    const event = settleTick(v, plan, at(7_000n, { now: NOW + 30n }), rules);
    assert.equal(event.sold, CAP_SALE);
    assert.equal(event.code, 4);
    assert.equal(v.stock, 100n * SHARE - CAP_SALE);
  });

  it('completes an emergency sale that small repays did not change', () => {
    const v = vault(5_000n); // at $70: HF 0.98
    const plan = planTick(v, at(7_000n), rules);
    for (let i = 0; i < 50; i++) repay(v, 1n * USD);
    const event = settleTick(v, plan, at(7_000n), rules);
    assert.equal(event.code, 5);
    assert.equal(event.sold, plan.sellAmount);
    assert.ok(v.debt >= 0n && v.stock >= 0n);
  });

  it('sells nothing once the vault is safe at settlement', () => {
    const v = vault(4_000n);
    const plan = planTick(v, at(7_000n), rules);
    repay(v, 1_000n * USD); // HF 1.63
    const event = settleTick(v, plan, at(7_000n), rules);
    assert.equal(event.sold, 0n);
    assert.equal(event.code, 0);
  });

  it('caps an emergency plan when the vault is no longer an emergency', () => {
    const v = vault(5_000n);
    const plan = planTick(v, at(7_000n), rules);
    repay(v, 700n * USD); // HF 1.14: unsafe, not an emergency
    const event = settleTick(v, plan, at(7_000n), rules);
    assert.equal(event.sold, CAP_SALE);
    assert.equal(event.code, 4);
  });

  it('sells nothing and reports 7 when that capped sale is in cooldown', () => {
    const v = vault(5_000n);
    v.lastSellAt = NOW - 60n;
    const plan = planTick(v, at(7_000n), rules);
    repay(v, 700n * USD);
    const event = settleTick(v, plan, at(7_000n), rules);
    assert.equal(event.sold, 0n);
    assert.equal(event.code, 7);
  });

  it('cannot be enlarged by borrowing, depositing or a more cautious choice', () => {
    const v = vault(4_000n);
    const plan = planTick(v, at(7_000n), rules);
    assert.equal(borrow(v, 1n * USD, at(7_000n)), 0n);
    deposit(v, 1n * SHARE, at(7_000n));
    setCaution(v, 2);
    assert.ok(settleTick(v, plan, at(7_000n), rules).sold <= plan.sellAmount);
  });

  it('is dropped when the owner picks a choice under which the vault is safe', () => {
    const v = vault(4_000n);
    v.caution = 2; // defend 1.8
    const plan = planTick(v, at(10_000n), rules); // HF 1.75
    assert.ok(plan.sellAmount > 0n);
    setCaution(v, 0);
    assert.equal(settleTick(v, plan, at(10_000n), rules).sold, 0n);
  });

  it('cancels the profit lock of a pending plan', () => {
    const locked = (ownerActs: boolean) => {
      const v = vault(2_000n);
      const plan = planTick(v, at(12_500n), rules);
      assert.ok(plan.lockAmount > 0n);
      if (ownerActs) repay(v, 1n * USD);
      return settleTick(v, plan, at(12_500n), rules).locked;
    };
    assert.ok(locked(false) > 0n);
    assert.equal(locked(true), 0n);
  });

  it('skips the lock when the price fell since the plan', () => {
    const v = vault(2_000n);
    const plan = planTick(v, at(12_500n), rules);
    assert.equal(settleTick(v, plan, at(12_400n), rules).locked, 0n);
  });
});

describe('D25: plan expiry', () => {
  const plan = () => planTick(vault(4_000n), at(10_000n), rules);

  it('lasts 120 seconds and 200 bps of price movement', () => {
    assert.equal(planIsStale(plan(), at(10_000n, { now: NOW + 120n })), false);
    assert.equal(planIsStale(plan(), at(10_000n, { now: NOW + 121n })), true);
    assert.equal(planIsStale(plan(), at(10_200n)), false);
    assert.equal(planIsStale(plan(), at(10_201n)), true);
    assert.equal(planIsStale(plan(), at(9_799n)), true);
  });

  it('expires when the right to sell changes either way', () => {
    assert.equal(planIsStale(plan(), at(10_000n, { open: false })), true);
    assert.equal(planIsStale(plan(), at(10_000n, { confirmed: false })), true);
    const closed = planTick(vault(4_000n), at(10_000n, { open: false }), rules);
    assert.equal(planIsStale(closed, at(10_000n)), true);
  });

  it('refuses to settle a stale plan', () => {
    const v = vault(4_000n);
    const p = planTick(v, at(7_000n), rules);
    assert.throws(() => settleTick(v, p, at(7_000n, { now: NOW + 121n }), rules), /stale/);
    assert.equal(v.stock, 100n * SHARE);
  });
});

describe('D21: codes 6 and 7', () => {
  const code = (debtUsd: bigint, market: Partial<Market>) => tick(vault(debtUsd), at(10_000n, market), rules).code;

  it('6 only below the normal defend health with the market closed', () => {
    assert.equal(code(5_500n, { open: false }), 6); // HF 1.27
  });

  it('7 for a vault that only the strict weekend target calls unsafe', () => {
    assert.equal(code(4_600n, { open: false, strict: true }), 7); // HF 1.52
  });

  it('7 below defend health while the price is unconfirmed', () => {
    assert.equal(code(5_500n, { confirmed: false }), 7);
  });

  it('7 while the cooldown runs, after a 4', () => {
    const v = vault(5_500n);
    assert.equal(tick(v, at(10_000n), rules).code, 4);
    assert.equal(tick(v, at(10_000n, { now: NOW + 60n }), rules).code, 7);
  });
});

describe('D22: withdrawStock', () => {
  it('keeps the target health of the chosen caution while open', () => {
    const v = vault(4_000n);
    assert.equal(withdrawStock(v, 10n * SHARE, at(10_000n)), 0n);
    assert.equal(withdrawStock(v, 2n * SHARE, at(10_000n)), 2n * SHARE);
    assert.ok(healthBps(v, 10_000n) >= 17_000n);
  });

  it('keeps debt within 30% while closed, at the lower of the closing and the current price (D38)', () => {
    const closed = { open: false, closePriceCents: 10_000n };
    const v = vault(2_700n); // 90 shares at $100 carry exactly $2,700
    assert.equal(withdrawStock(v, 10n * SHARE + 1n, at(20_000n, closed)), 0n);
    assert.equal(withdrawStock(v, 10n * SHARE, at(20_000n, closed)), 10n * SHARE);
    assert.equal(withdrawStock(vault(1n), 1n, at(10_000n, { open: false })), 0n);
    assert.equal(withdrawStock(vault(0n), 100n * SHARE, at(10_000n, { open: false })), 100n * SHARE);
  });

  it('with an unusable price releases shares only if there is no debt', () => {
    for (const market of [{ valid: false }, { confirmed: false }, { possiblyStale: true }]) {
      assert.equal(withdrawStock(vault(1n), 1n * SHARE, at(10_000n, market)), 0n);
      assert.equal(withdrawStock(vault(0n), 100n * SHARE, at(10_000n, market)), 100n * SHARE);
    }
  });
});

describe('D20: layer 1 alone can settle a plan', () => {
  it('sells nothing when savings lift the vault above the guard, even below target', () => {
    const v = vault(4_000n);
    v.savingsShares = 300n * USD; // at $70: debt 3,700, HF 1.32 is still unsafe
    assert.ok(tick(v, at(7_000n), rules).sold > 0n);
    const w = vault(4_000n);
    w.savingsShares = 600n * USD; // debt 3,400, HF 1.44: above 1.4, below 1.7
    const event = tick(w, at(7_000n), rules);
    assert.equal(event.sold, 0n);
    assert.equal(event.code, 2);
  });
});
