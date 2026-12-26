// One Vigil position, following the `tick` pseudocode of spec 6.6 in contract units.
// Plaintext only: it models the arithmetic, not FHE, tokens or the pool.
import { BPS, YEAR, IDLE_APR_BPS, ceilDiv } from "./rates.ts";

/** cTSLAB wrapper units per share. Assumes 6 decimals: confirm with decimals() on the deployed wrapper. */
export const SHARE = 1_000_000n;

export const LT_BPS = 7_000n;
export const MAX_SELL_BPS = 500n;
export const EMERGENCY_HF_BPS = 10_500n;
export const CAUTION = [
  { target: 17_000n, defend: 14_000n, weekend: 16_000n }, // Balanced
  { target: 20_000n, defend: 16_000n, weekend: 19_000n }, // Careful
  { target: 23_000n, defend: 18_000n, weekend: 21_000n }, // Very careful
] as const;
export const LOCK_TRIGGER_BPS = [1_000n, 2_000n, 3_000n] as const;
export const LOCK_SHARE_BPS = [2_000n, 3_000n, 5_000n] as const;

export type Choice = 0 | 1 | 2;
/** lastAction codes of spec 6.4. */
export type ActionCode = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface Rules {
  /** Borrower APR in force. In the contract it is secret and set by utilisation. */
  borrowAprBps: bigint;
  /** DemoMarketMaker discount to the oracle price. The spec gives no value. */
  spreadBps: bigint;
  /**
   * "spec": sellNeed = stockFor(rest, price), as written in 6.6. It does not reach the target.
   * "gross-up": sell rest x target / (target - LT), which does.
   */
  sellSizing: "spec" | "gross-up";
}

export const DEFAULT_RULES: Rules = { borrowAprBps: 700n, spreadBps: 50n, sellSizing: "spec" };

export interface Market {
  priceCents: bigint;
  /** NYSE session open. */
  open: boolean;
  /** Within weekendWindowH of the close. */
  nearClose: boolean;
  /** Seconds since the previous tick. */
  dt: bigint;
}

export interface Vault {
  stock: bigint;
  debt: bigint;
  savings: bigint;
  anchorValue: bigint;
  trigger: Choice;
  share: Choice;
  caution: Choice;
}

export interface TickEvent {
  code: ActionCode;
  paidFromSavings: bigint;
  /** Shares sold to repay debt (layers 2 and 3). */
  sold: bigint;
  /** Shares sold into savings by the profit lock. */
  locked: bigint;
}

export function openVault(start: { stock: bigint; debt: bigint; priceCents: bigint }): Vault {
  return {
    stock: start.stock,
    debt: start.debt,
    savings: 0n,
    anchorValue: valueOf(start.stock, start.priceCents),
    trigger: 1,
    share: 1,
    caution: 0,
  };
}

/** Stock (6 decimals) x cents -> USD with 6 decimals. */
export function valueOf(stock: bigint, priceCents: bigint): bigint {
  return (stock * priceCents) / 100n;
}

/** Health factor in bps; 2^63 when there is no debt. */
export function healthBps(v: Vault, priceCents: bigint): bigint {
  return v.debt === 0n ? 1n << 63n : (valueOf(v.stock, priceCents) * LT_BPS) / v.debt;
}

const satSub = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

function proceeds(stock: bigint, priceCents: bigint, rules: Rules): bigint {
  return (valueOf(stock, priceCents) * (BPS - rules.spreadBps)) / BPS;
}

/** Shares the layers 2 and 3 want to sell so that `rest` of extra repayment is covered. */
function sellNeed(rest: bigint, priceCents: bigint, targetHf: bigint, rules: Rules): bigint {
  if (rules.sellSizing === "spec") return (rest * 100n) / priceCents;
  // Selling v at the oracle price removes v of collateral and v x (1 - spread) of debt.
  // (debt - v(1-s)) x target <= (value - v) x LT  =>  v >= rest x target / (target x (1-s) - LT)
  const usd = ceilDiv(rest * targetHf * BPS, targetHf * (BPS - rules.spreadBps) - LT_BPS * BPS);
  return ceilDiv(usd * 100n, priceCents);
}

export function tick(v: Vault, market: Market, rules: Rules): TickEvent {
  const { priceCents, open, nearClose, dt } = market;

  // Accrual. Borrower rounds up, savings round down.
  v.debt += ceilDiv(v.debt * rules.borrowAprBps * dt, BPS * YEAR);
  v.savings += (v.savings * IDLE_APR_BPS * dt) / (BPS * YEAR);

  const value = valueOf(v.stock, priceCents);
  const hf = CAUTION[v.caution];
  const guardHf = nearClose || !open ? hf.weekend : hf.defend;
  const safe = value * LT_BPS >= v.debt * guardHf;
  const safeInSession = value * LT_BPS >= v.debt * hf.defend;
  const need = satSub(v.debt, (value * LT_BPS) / hf.target);

  // Layer 1: savings.
  const paidFromSavings = safe ? 0n : min(need, v.savings);
  v.savings -= paidFromSavings;
  v.debt -= paidFromSavings;
  const rest = safe ? 0n : satSub(need, paidFromSavings);

  // Layers 2 and 3: sell, only while the market is open.
  const emergency = value * LT_BPS < v.debt * EMERGENCY_HF_BPS;
  let sold = 0n;
  if (open && !safe) {
    const wanted = sellNeed(rest, priceCents, hf.target, rules);
    sold = emergency ? wanted : min(wanted, (v.stock * MAX_SELL_BPS) / BPS);
    // ERC-7984 transfers nothing when the balance is short, so an unclamped sale does nothing.
    if (sold > v.stock) sold = rules.sellSizing === "spec" ? 0n : v.stock;
  }
  if (sold > 0n) {
    const got = proceeds(sold, priceCents, rules);
    v.stock -= sold;
    v.savings += satSub(got, v.debt); // surplus of an over-sized sale
    v.debt = satSub(v.debt, got);
  }

  // Profit lock, only when safe. As written it does not check that the market is open.
  const up = value * BPS >= v.anchorValue * (BPS + LOCK_TRIGGER_BPS[v.trigger]);
  let locked = 0n;
  if (up && safe) {
    const lockValue = (satSub(value, v.anchorValue) * LOCK_SHARE_BPS[v.share]) / BPS;
    locked = min((lockValue * 100n) / priceCents, v.stock);
    v.stock -= locked;
    v.savings += proceeds(locked, priceCents, rules);
    v.anchorValue = valueOf(v.stock, priceCents);
  }

  // The pseudocode leaves _code() open. Priority here: sale, savings, lock, then "insufficient".
  let code: ActionCode = 0;
  if (sold > 0n) code = emergency ? 5 : 4;
  else if (!open && rest > 0n) code = 6;
  else if (paidFromSavings > 0n) code = nearClose && safeInSession ? 3 : 2;
  else if (locked > 0n) code = 1;

  return { code, paidFromSavings, sold, locked };
}
