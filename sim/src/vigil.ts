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
/** D25: a plan lives this long and survives this much price movement. */
export const MAX_PLAN_AGE = 120n;
export const MAX_PLAN_DRIFT_BPS = 200n;

/** lastAction codes: 0-6 of spec 6.4, 7 added by D21. Priority: 5, 4, 6/7, 3/2, 1. */
export type ActionCode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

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
  /** Bumped by every owner call; cancels only the profit lock of a pending plan. */
  version: bigint;
  /** Savings were used since the last recorded action code. */
  paidSinceCode: bigint;
  /** A tick has accrued and its layer 1 has not run yet; savings stay put meanwhile (D27). */
  awaitingLayer1: Snapshot | null;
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
    version: 0n,
    paidSinceCode: 0n,
    awaitingLayer1: null,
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

export function borrow(v: Vault, amount: bigint, market: Market): bigint {
  const usable = market.valid && market.confirmed && !market.possiblyStale && market.open;
  const lent = usable && amount <= maxBorrow(v, market.priceCents) ? amount : 0n;
  v.debt += lent;
  v.version++;
  return lent;
}

export function repay(v: Vault, amount: bigint): bigint {
  const paid = min(amount, v.debt);
  v.debt -= paid;
  v.version++;
  return paid;
}

export function setCaution(v: Vault, caution: Choice): void {
  v.caution = caution;
  v.version++;
}

/**
 * D22: keeps the target health of the chosen caution; the market may be closed. With an unusable price
 * shares are released only when there is no debt.
 */
export function withdrawStock(v: Vault, amount: bigint, market: Market): bigint {
  const usable = market.valid && market.confirmed && !market.possiblyStale;
  const safe = usable
    ? v.debt * CAUTION[v.caution].target <= valueOf(satSub(v.stock, amount), market.priceCents) * LT_BPS
    : v.debt === 0n;
  const out = amount <= v.stock && safe ? amount : 0n;
  v.stock -= out;
  v.version++;
  return out;
}

/**
 * D27: needs the target health of the chosen caution, or no debt. Pays nothing while a fresh tick still
 * owes this vault its layer 1. Nothing can pause it.
 */
export function withdrawSavings(v: Vault, amount: bigint, market: Market): bigint {
  const usable = market.valid && market.confirmed && !market.possiblyStale;
  const safe = usable ? v.debt * CAUTION[v.caution].target <= valueOf(v.stock, market.priceCents) * LT_BPS : v.debt === 0n;
  const held = v.awaitingLayer1 !== null && !planIsStale(v.awaitingLayer1, market);
  const value = savingsValue(v, market.savingsIndex);
  const out = safe && !held ? min(amount, value) : 0n;
  v.savingsShares = out === value ? 0n : v.savingsShares - ceilDiv(out * INDEX_ONE, market.savingsIndex);
  v.version++;
  return out;
}

/** D15: a deposit raises the anchor to the current price, never lowers it. */
export function deposit(v: Vault, amount: bigint, market: Market): void {
  v.version++;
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

/** The public market facts a plan is made on. */
export interface Snapshot {
  priceCents: bigint;
  open: boolean;
  confirmed: boolean;
  possiblyStale: boolean;
  strict: boolean;
  madeAt: bigint;
}

/** What phases 1 to 3 leave behind for the settlement. */
export interface Plan extends Snapshot {
  version: bigint;
  /** Unsafe only under the strict target (code 3 rather than 2). */
  safeAtDefend: boolean;
  uncapped: boolean;
  sellAmount: bigint;
  lockAmount: bigint;
}

function accrue(v: Vault, market: Market, rules: Rules): void {
  v.debt += ceilDiv(v.debt * rules.borrowAprBps * market.dt, BPS * YEAR);
}

/** Phase 1 on its own, for calls made before layer 1 runs. Follow it with planTick at dt 0. */
export function startTick(v: Vault, market: Market, rules: Rules): void {
  const { priceCents, open, confirmed, possiblyStale, strict } = market;
  accrue(v, market, rules);
  v.awaitingLayer1 = { priceCents, open, confirmed, possiblyStale, strict, madeAt: market.now };
}

/** Phases 1 to 3: accrual, layer 1, and the sizes of a sale or lock. Needs a valid price. */
export function planTick(v: Vault, market: Market, rules: Rules): Plan {
  const { priceCents, open, confirmed, possiblyStale, strict, savingsIndex } = market;
  accrue(v, market, rules);

  const value = valueOf(v.stock, priceCents);
  const hf = CAUTION[v.caution];
  const guardHf = strict ? hf.weekend : hf.defend;
  const safe = value * LT_BPS >= v.debt * guardHf;
  const safeAtDefend = value * LT_BPS >= v.debt * hf.defend;
  const need = satSub(v.debt, (value * LT_BPS) / hf.target);

  // Layer 1: savings. Needs only a valid price.
  const available = savingsValue(v, savingsIndex);
  const paid = safe ? 0n : min(need, available);
  v.savingsShares = paid === available ? 0n : v.savingsShares - ceilDiv(paid * INDEX_ONE, savingsIndex);
  v.debt -= paid;
  v.paidSinceCode += paid;
  v.awaitingLayer1 = null;
  const rest = safe ? 0n : need - paid;

  // Layers 2 and 3.
  const uncapped = value * LT_BPS < v.debt * EMERGENCY_HF_BPS && !possiblyStale;
  let sellAmount = 0n;
  if (!safe && open && confirmed) {
    const wanted = min(sharesToSell(rest, priceCents, hf.target, rules), v.stock);
    const cooled = market.now >= v.lastSellAt + rules.cooldownSeconds;
    if (uncapped) sellAmount = wanted;
    else if (cooled) sellAmount = min(wanted, (v.stock * MAX_SELL_BPS) / BPS);
  }

  // Profit lock (D15, D16).
  let lockAmount = 0n;
  if (safe && open && confirmed && !possiblyStale) {
    // A vault opened while the price was not usable has no anchor yet: set it, lock nothing.
    if (v.anchorPriceCents === 0n) v.anchorPriceCents = priceCents;
    if (priceCents * BPS >= v.anchorPriceCents * (BPS + LOCK_TRIGGER_BPS[v.trigger])) {
      const gain = valueOf(v.stock, priceCents - v.anchorPriceCents);
      const wanted = (gain * LOCK_SHARE_BPS[v.share]) / BPS;
      const room = satSub(value, ceilDiv(v.debt * hf.target, LT_BPS));
      lockAmount = (min(wanted, room) * 100n) / priceCents;
    }
  }

  return {
    priceCents,
    open,
    confirmed,
    possiblyStale,
    strict,
    madeAt: market.now,
    version: v.version,
    safeAtDefend,
    uncapped,
    sellAmount,
    lockAmount,
  };
}

/** D25. Owner calls do not make a plan stale. */
export function planIsStale(plan: Snapshot, market: Market): boolean {
  const move = market.priceCents > plan.priceCents ? market.priceCents - plan.priceCents : plan.priceCents - market.priceCents;
  return (
    market.now - plan.madeAt > MAX_PLAN_AGE ||
    !market.valid ||
    (market.open && market.confirmed) !== (plan.open && plan.confirmed) ||
    (market.possiblyStale && !plan.possiblyStale) ||
    market.strict !== plan.strict ||
    move * BPS > plan.priceCents * MAX_PLAN_DRIFT_BPS
  );
}

/** Phase 4: check the vault again as it is now, then sell, cover bad debt and record the code. */
export function settleTick(v: Vault, plan: Plan, market: Market, rules: Rules): TickEvent {
  if (planIsStale(plan, market)) throw new Error("stale plan");
  const { priceCents, open, confirmed, savingsIndex } = market;
  const event: TickEvent = { code: 0, paidFromSavings: v.paidSinceCode, sold: 0n, locked: 0n, covered: 0n };
  const hf = CAUTION[v.caution];
  const guardHf = plan.strict ? hf.weekend : hf.defend;
  const value = valueOf(v.stock, priceCents);
  const safe = value * LT_BPS >= v.debt * guardHf;

  // D20: never more than planned, than the shares held, than clears the debt, or than the rules allow now.
  const uncapped = plan.uncapped && value * LT_BPS < v.debt * EMERGENCY_HF_BPS;
  if (!safe && plan.sellAmount > 0n) {
    const cooled = market.now >= v.lastSellAt + rules.cooldownSeconds;
    const allowed = uncapped ? v.stock : cooled ? (v.stock * MAX_SELL_BPS) / BPS : 0n;
    const netPrice = (priceCents * (BPS - rules.spreadBps)) / BPS;
    event.sold = min(min(plan.sellAmount, allowed), ceilDiv(v.debt * 100n, netPrice));
  }
  if (event.sold > 0n) {
    const got = proceeds(event.sold, priceCents, rules);
    const repaid = min(got, v.debt);
    v.stock -= event.sold;
    v.debt -= repaid;
    intoSavings(v, got - repaid, savingsIndex);
    v.lastSellAt = market.now;
  }

  // The lock is cancelled by any owner call, and by a price below the one it was sized at.
  if (safe && plan.version === v.version && priceCents >= plan.priceCents) {
    event.locked = min(plan.lockAmount, v.stock);
    if (event.locked > 0n) {
      v.stock -= event.locked;
      intoSavings(v, proceeds(event.locked, priceCents, rules), savingsIndex);
      v.anchorPriceCents = priceCents;
    }
  }

  // Bad debt (D17).
  if (open && confirmed && v.stock === 0n && v.savingsShares === 0n) {
    event.covered = min(v.debt, market.reserve);
    v.debt -= event.covered;
  }

  // D21.
  const weighted = valueOf(v.stock, priceCents) * LT_BPS;
  if (event.sold > 0n) event.code = uncapped ? 5 : 4;
  else if (weighted < v.debt * guardHf) event.code = weighted < v.debt * hf.defend && !open ? 6 : 7;
  else if (v.paidSinceCode > 0n) event.code = plan.strict && plan.safeAtDefend ? 3 : 2;
  else if (event.locked > 0n) event.code = 1;
  v.paidSinceCode = 0n;

  return event;
}

/** A tick with nothing happening between its phases. */
export function tick(v: Vault, market: Market, rules: Rules): TickEvent {
  if (!market.valid) {
    accrue(v, market, rules);
    return { code: 0, paidFromSavings: 0n, sold: 0n, locked: 0n, covered: 0n };
  }
  const plan = planTick(v, market, rules);
  return settleTick(v, plan, { ...market, dt: 0n }, rules);
}
