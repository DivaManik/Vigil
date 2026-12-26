// One Vigil position under the decided rules (docs/decisions.md), following the order of steps in
// docs/vault-spec.md, in contract units. Plaintext only: no FHE, tokens or pool.
import { BPS, YEAR, ceilDiv } from "./rates.ts";

/** cTSLAB wrapper units per share. Assumes 6 decimals: confirm with decimals() on the deployed wrapper. */
export const SHARE = 1_000_000n;
/** Savings ledger index: value = shares x index / INDEX_ONE. */
export const INDEX_ONE = 1_000_000_000n;
/** Scale of the public factor that turns a repayment into shares to sell. */
export const FACTOR_SCALE = 1_000_000n;

export const LT_BPS = 7_000n;
export const OPEN_MAX_LTV_BPS = 6_000n;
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
/** lastAction codes of spec 6.4, priority as in D18. */
export type ActionCode = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface Rules {
  /** Borrower APR in force. In the contract it is secret and set by utilisation. */
  borrowAprBps: bigint;
  /** DemoMarketMaker discount to the oracle price. Not fixed by the spec or a decision. */
  spreadBps: bigint;
  /** D13: 30 minutes, 2 minutes in demo mode. */
  cooldownSeconds: bigint;
}

export const DEFAULT_RULES: Rules = { borrowAprBps: 700n, spreadBps: 50n, cooldownSeconds: 1_800n };

/** Everything public that a tick reads. */
export interface Market {
  priceCents: bigint;
  valid: boolean;
  confirmed: boolean;
  possiblyStale: boolean;
  /** calendar.isOpen() */
  open: boolean;
  /** calendar.strictTargetActive() */
  strict: boolean;
  now: bigint;
  /** Seconds of borrower interest to add (the accumulator difference at a constant rate). */
  dt: bigint;
  savingsIndex: bigint;
  /** Pool reserve available to cover bad debt. */
  reserve: bigint;
}

export interface Vault {
  stock: bigint;
  debt: bigint;
  savingsShares: bigint;
  anchorPriceCents: bigint;
  lastSellAt: bigint;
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
  /** Bad debt paid by the reserve. */
  covered: bigint;
}

export function openVault(start: { stock: bigint; debt: bigint; priceCents: bigint }): Vault {
  return {
    stock: start.stock,
    debt: start.debt,
    savingsShares: 0n,
    anchorPriceCents: start.priceCents,
    lastSellAt: 0n,
    trigger: 1,
    share: 1,
    caution: 0,
  };
}

/** Stock (6 decimals) x cents -> USD with 6 decimals. */
export function valueOf(stock: bigint, priceCents: bigint): bigint {
  return (stock * priceCents) / 100n;
}

export function savingsValue(v: Vault, index: bigint): bigint {
  return (v.savingsShares * index) / INDEX_ONE;
}

/** Health factor in bps; 2^63 when there is no debt. */
export function healthBps(v: Vault, priceCents: bigint): bigint {
  return v.debt === 0n ? 1n << 63n : (valueOf(v.stock, priceCents) * LT_BPS) / v.debt;
}

const satSub = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** D14: the most that can still be borrowed. */
export function maxBorrow(v: Vault, priceCents: bigint): bigint {
  const value = valueOf(v.stock, priceCents);
  const byTarget = (value * LT_BPS) / CAUTION[v.caution].target;
  const byLtv = (value * OPEN_MAX_LTV_BPS) / BPS;
  return satSub(min(byTarget, byLtv), v.debt);
}

/** D15: a deposit raises the anchor to the current price, never lowers it. */
export function deposit(v: Vault, amount: bigint, market: Market): void {
  v.stock += amount;
  if (amount > 0n && market.valid && market.confirmed && market.priceCents > v.anchorPriceCents) {
    v.anchorPriceCents = market.priceCents;
  }
}

/** What the market maker pays for `shares`: the spread is folded into the public price first. */
function proceeds(shares: bigint, priceCents: bigint, rules: Rules): bigint {
  return valueOf(shares, (priceCents * (BPS - rules.spreadBps)) / BPS);
}

/**
 * D12: shares to sell so that the debt left fits the target. Selling v at the oracle price removes v of
 * collateral and v x (1 - spread) of debt, so v = rest x target / (target x (1 - spread) - LT).
 */
export function sharesToSell(rest: bigint, priceCents: bigint, targetHf: bigint, rules: Rules): bigint {
  const netPrice = (priceCents * (BPS - rules.spreadBps)) / BPS;
  const factor = ceilDiv(targetHf * BPS * 100n * FACTOR_SCALE, targetHf * netPrice * BPS - LT_BPS * priceCents * BPS);
  return ceilDiv(rest * factor, FACTOR_SCALE);
}

function intoSavings(v: Vault, amount: bigint, index: bigint): void {
  v.savingsShares += (amount * INDEX_ONE) / index;
}

export function tick(v: Vault, market: Market, rules: Rules): TickEvent {
  const { priceCents, open, confirmed, possiblyStale, savingsIndex } = market;
  const event: TickEvent = { code: 0, paidFromSavings: 0n, sold: 0n, locked: 0n, covered: 0n };

  // Accrual needs no price, so it comes before the price check (D7).
  v.debt += ceilDiv(v.debt * rules.borrowAprBps * market.dt, BPS * YEAR);
  if (!market.valid) return event;

  const value = valueOf(v.stock, priceCents);
  const hf = CAUTION[v.caution];
  const guardHf = market.strict ? hf.weekend : hf.defend;
  const safe = value * LT_BPS >= v.debt * guardHf;
  const safeAtDefend = value * LT_BPS >= v.debt * hf.defend;
  const need = satSub(v.debt, (value * LT_BPS) / hf.target);

  // Layer 1: savings. Needs only a valid price.
  const available = savingsValue(v, savingsIndex);
  event.paidFromSavings = safe ? 0n : min(need, available);
  v.savingsShares =
    event.paidFromSavings === available
      ? 0n
      : v.savingsShares - ceilDiv(event.paidFromSavings * INDEX_ONE, savingsIndex);
  v.debt -= event.paidFromSavings;
  const rest = safe ? 0n : need - event.paidFromSavings;

  // Layers 2 and 3.
  const emergency = value * LT_BPS < v.debt * EMERGENCY_HF_BPS;
  const uncapped = emergency && !possiblyStale;
  if (!safe && open && confirmed) {
    const wanted = min(sharesToSell(rest, priceCents, hf.target, rules), v.stock);
    const cooled = market.now >= v.lastSellAt + rules.cooldownSeconds;
    if (uncapped) event.sold = wanted;
    else if (cooled) event.sold = min(wanted, (v.stock * MAX_SELL_BPS) / BPS);
  }
  if (event.sold > 0n) {
    const got = proceeds(event.sold, priceCents, rules);
    const repaid = min(got, v.debt);
    v.stock -= event.sold;
    v.debt -= repaid;
    intoSavings(v, got - repaid, savingsIndex);
    v.lastSellAt = market.now;
  }

  // Profit lock (D15, D16).
  if (safe && open && confirmed && !possiblyStale) {
    // A vault opened while the price was not usable has no anchor yet: set it, lock nothing.
    if (v.anchorPriceCents === 0n) v.anchorPriceCents = priceCents;
    if (priceCents * BPS >= v.anchorPriceCents * (BPS + LOCK_TRIGGER_BPS[v.trigger])) {
      const gain = valueOf(v.stock, priceCents - v.anchorPriceCents);
      const wanted = (gain * LOCK_SHARE_BPS[v.share]) / BPS;
      const room = satSub(value, ceilDiv(v.debt * hf.target, LT_BPS));
      event.locked = (min(wanted, room) * 100n) / priceCents;
      if (event.locked > 0n) {
        v.stock -= event.locked;
        intoSavings(v, proceeds(event.locked, priceCents, rules), savingsIndex);
        v.anchorPriceCents = priceCents;
      }
    }
  }

  // Bad debt (D17).
  if (open && confirmed && v.stock === 0n && v.savingsShares === 0n) {
    event.covered = min(v.debt, market.reserve);
    v.debt -= event.covered;
  }

  // D18. "Still unsafe and nothing sold" ranks above the savings codes: see vault-spec.md.
  if (event.sold > 0n) event.code = uncapped ? 5 : 4;
  else if (valueOf(v.stock, priceCents) * LT_BPS < v.debt * guardHf) event.code = 6;
  else if (event.paidFromSavings > 0n) event.code = market.strict && safeAtDefend ? 3 : 2;
  else if (event.locked > 0n) event.code = 1;

  return event;
}
