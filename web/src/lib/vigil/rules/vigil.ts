// Copied from sim/src/vigil.ts by `npm run data`. Do not edit here.
// One Vigil position under the decided rules (docs/decisions.md), following the order of steps in
// docs/vault-spec.md, in contract units. Plaintext only: no FHE, tokens or pool.
// The arithmetic is the contract's (D33): public divisors are a multiplier and a right shift, every
// rounding goes in the pool's favour, and u64() marks each product done in euint64.
import { ACC_UNIT_UP, BPS, borrowInterest, ceilDiv } from './rates.ts';

/** cTSLAB wrapper units per share. Assumes 6 decimals: confirm with decimals() on the deployed wrapper. */
export const SHARE = 1_000_000n;
/** Savings ledger index: value = shares x index / INDEX_ONE. */
export const INDEX_ONE = 1_000_000_000n;
/** Input limits, enforced by the contract (spec 6.2). */
export const MAX_STOCK = 10_000_000_000n;
export const MAX_PRICE_CENTS = 10_000_000n;
export const MAX_POSITION_MONEY = 10_000_000_000_000n; // debt borrowed, savings bought by a lock
/** Interest and sale remainders can pass the input limit, so the stored values are capped too. */
export const DEBT_CAP = (1n << 44n) - 1n;
export const SAVINGS_CAP = (1n << 44n) - 1n;
/** Public factors are at most this, so that (value <= 2^44) x factor stays below 2^64. */
export const FACTOR_MAX = 1n << 20n;

function u64(x: bigint): bigint {
  if (x < 0n || x >> 64n !== 0n) throw new Error(`euint64 overflow: ${x}`);
  return x;
}

/** The largest shift (up to 62) for which the factor, rounded up, still fits FACTOR_MAX. */
function shiftFor(numerator: bigint, divisor: bigint): bigint {
  let shift = 0n;
  while (shift < 62n && ceilDiv(numerator << (shift + 1n), divisor) <= FACTOR_MAX) shift++;
  return shift;
}

/** The public ledger index truncated to units of 2^-19, below 2.0. */
export function ledgerIndex(index: bigint): bigint {
  const l = (index << 19n) / INDEX_ONE;
  return l < 1n << 20n ? l : (1n << 20n) - 1n;
}

/** What `shares` are worth, rounded down. */
export function sharesValue(shares: bigint, index: bigint): bigint {
  return (shares * ledgerIndex(index)) >> 19n;
}

/**
 * floor(2^38 / L) with L rounded UP here: shares bought at a truncated index would be worth more than the
 * money once the index steps.
 */
function creditFactor(index: bigint): bigint {
  const up = ceilDiv(index << 19n, INDEX_ONE);
  return (1n << 38n) / (up < 1n << 20n ? up : 1n << 20n);
}

/** Shares given for money received, rounded down: their value never exceeds it, now or later. */
export function sharesForCredit(amount: bigint, index: bigint): bigint {
  return (amount * creditFactor(index)) >> 19n;
}

/**
 * Shares taken for paying out `amount` of `shares` worth `value`, rounded up: the value removed is never
 * less than the amount.
 */
export function sharesForDebit(amount: bigint, value: bigint, shares: bigint, index: bigint): bigint {
  if (amount === value) return shares;
  const part = ceilDiv(amount * ceilDiv(1n << 38n, ledgerIndex(index)), 1n << 19n);
  return part < shares ? part : shares;
}

export const LT_BPS = 7_000n;
export const OPEN_MAX_LTV_BPS = 6_000n;
export const MAX_SELL_BPS = 500n;
/** floor(2^20 / 20): the 5% cap, never above 5%. */
const fivePercent = (stock: bigint) => u64(stock * ((MAX_SELL_BPS << 20n) / BPS)) >> 20n;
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
  /** calendar.inPreCloseWindow(). Absent: false. */
  preClose?: boolean;
  /** The recorded closing price of the session that just closed. Absent: no valid record. */
  closePriceCents?: bigint;
  now: bigint;
  /** Seconds of borrower interest to add (the accumulator difference at a constant rate). */
  dt: bigint;
  savingsIndex: bigint;
  /** Pool reserve available to cover bad debt. */
  reserve: bigint;
  /** capShares minus all savings shares, idle pool cash included (D33). Absent: plenty. */
  shareRoom?: bigint;
  /** The smaller room a profit lock is held to (the vault's openRoom); sales and repayments use shareRoom. */
  openRoom?: bigint;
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

/** stock x price x LT, exact. A vault is at health H or better when this is >= debt x H. */
function weighted(stock: bigint, priceCents: bigint): bigint {
  return u64(stock * u64(priceCents * 70n));
}

/** Stock (6 decimals) x cents -> USD with 6 decimals. */
export function valueOf(stock: bigint, priceCents: bigint): bigint {
  return (stock * priceCents) / 100n;
}

export function savingsValue(v: Vault, index: bigint): bigint {
  u64(v.savingsShares * ledgerIndex(index));
  return sharesValue(v.savingsShares, index);
}

/** Health factor in bps; 2^63 when there is no debt. */
export function healthBps(v: Vault, priceCents: bigint): bigint {
  return v.debt === 0n ? 1n << 63n : (valueOf(v.stock, priceCents) * LT_BPS) / v.debt;
}

const satSub = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const limited = (amount: bigint, room: bigint | undefined) => (room === undefined ? amount : min(amount, room));

/** The largest debt that leaves the target health, rounded down by under 1 + stock / 2^15. */
function maxDebt(stock: bigint, priceCents: bigint, targetHf: bigint): bigint {
  return u64(stock * ((u64(priceCents * 70n) << 15n) / targetHf)) >> 15n;
}

/**
 * D38: what a loan is measured against: the price, and whether the 30% cap applies. While closed, the lower
 * of the closing and the current price; null when there is no closing price.
 */
export function loanTerms(market: Market): { priceCents: bigint; capped: boolean } | null {
  if (market.open) return { priceCents: market.priceCents, capped: market.preClose === true };
  if (market.closePriceCents === undefined) return null;
  return { priceCents: min(market.priceCents, market.closePriceCents), capped: true };
}

/** The 30% cap: debt x 1000 <= stock x cents x 3. */
const withinCap = (debt: bigint, stock: bigint, priceCents: bigint) =>
  u64(debt * 1_000n) <= u64(stock * u64(priceCents * 3n));

/**
 * D14: the most that can still be borrowed. The 60% limit of D14 cannot bind while every target is at
 * least 1.4 (the target allows at most 41%), so it is not computed.
 */
export function maxBorrow(v: Vault, priceCents: bigint): bigint {
  const room = satSub(maxDebt(v.stock, priceCents, CAUTION[v.caution].target), v.debt);
  return min(room, satSub(MAX_POSITION_MONEY, v.debt));
}

/** All or nothing. The vault reverts where this returns 0 for an unusable price or a missing closing price. */
export function borrow(v: Vault, amount: bigint, market: Market): bigint {
  const usable = market.valid && market.confirmed && !market.possiblyStale;
  const terms = usable ? loanTerms(market) : null;
  let fits = false;
  if (terms?.capped) {
    fits = v.debt + amount <= MAX_POSITION_MONEY && withinCap(v.debt + amount, v.stock, terms.priceCents);
  } else if (terms) fits = amount <= maxBorrow(v, terms.priceCents);
  const lent = fits ? amount : 0n;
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
 * D22 and D38: keeps the target health of the chosen caution, or the 30% cap while closed or in a pre-close
 * window. With an unusable price, or closed without a closing price, shares are released only without debt.
 */
export function withdrawStock(v: Vault, amount: bigint, market: Market): bigint {
  const usable = market.valid && market.confirmed && !market.possiblyStale;
  const terms = usable ? loanTerms(market) : null;
  const left = satSub(v.stock, amount);
  let safe = v.debt === 0n;
  if (terms?.capped) safe = withinCap(v.debt, left, terms.priceCents);
  else if (terms) safe = u64(v.debt * CAUTION[v.caution].target) <= weighted(left, terms.priceCents);
  const out = amount <= v.stock && safe ? amount : 0n;
  v.stock -= out;
  v.version++;
  return out;
}

/**
 * D27: needs the target health of the chosen caution, or no debt. Pays nothing while a fresh tick still
 * owes this vault its layer 1. Nothing can pause it. While closed the health is taken at the lower of the
 * closing and the current price (D38), at the caution's own target.
 */
export function withdrawSavings(v: Vault, amount: bigint, market: Market): bigint {
  const usable = market.valid && market.confirmed && !market.possiblyStale;
  const terms = usable ? loanTerms(market) : null;
  const safe = terms ? u64(v.debt * CAUTION[v.caution].target) <= weighted(v.stock, terms.priceCents) : v.debt === 0n;
  const held = v.awaitingLayer1 !== null && !planIsStale(v.awaitingLayer1, market);
  const value = savingsValue(v, market.savingsIndex);
  const out = safe && !held ? min(amount, value) : 0n;
  burnSavings(v, out, value, market.savingsIndex);
  v.version++;
  return out;
}

/** D15: a deposit raises the anchor to the current price, never lowers it. */
export function deposit(v: Vault, amount: bigint, market: Market): void {
  v.version++;
  if (amount > satSub(MAX_STOCK, v.stock)) return;
  v.stock += amount;
  if (amount > 0n && market.valid && market.confirmed && market.priceCents > v.anchorPriceCents) {
    v.anchorPriceCents = market.priceCents;
  }
}

/** The public price the market maker pays: the spread is folded in first. */
function netPrice(priceCents: bigint, rules: Rules): bigint {
  return (priceCents * (BPS - rules.spreadBps)) / BPS;
}

/** DemoMarketMaker's limits and the largest factor of its quote. */
const MARKET_MAX_SALE = 10_000_000_000n;
const MARKET_MAX_NET_CENTS = 10_000_000n;
const MARKET_MAX_FACTOR = 1_800_000_000n;

/**
 * What DemoMarketMaker.sell keeps and pays: (sold * factor) >> shift, never above floor(sold * net / 100)
 * and short of it by at most 1 + that / 900,000,000. A quote of 0 keeps no shares.
 */
export function saleQuote(amount: bigint, netCents: bigint): { sold: bigint; paid: bigint } {
  if (netCents === 0n || netCents > MARKET_MAX_NET_CENTS) return { sold: 0n, paid: 0n };
  const taken = min(amount, MARKET_MAX_SALE);
  let shift = 0n;
  while ((netCents << (shift + 1n)) / 100n <= MARKET_MAX_FACTOR) shift++;
  const paid = u64(taken * ((netCents << shift) / 100n)) >> shift;
  return { sold: paid > 0n ? taken : 0n, paid };
}

/**
 * D12: shares to sell so that the debt left fits the target. Selling v at the oracle price removes v of
 * collateral and v x (1 - spread) of debt, so v = rest x target / (target x (1 - spread) - LT).
 */
export function sharesToSell(rest: bigint, priceCents: bigint, targetHf: bigint, rules: Rules): bigint {
  const net = netPrice(priceCents, rules);
  const divisor = (target: bigint) => target * net - LT_BPS * priceCents;
  // A price so low that selling cannot raise health (1 cent): nothing is planned.
  if (divisor(CAUTION[0].target) <= 0n) return 0n;
  // One shift for all choices, set by the largest factor (Balanced).
  const shift = shiftFor(CAUTION[0].target * 100n, divisor(CAUTION[0].target));
  const factor = ceilDiv((targetHf * 100n) << shift, divisor(targetHf));
  // The shift rounds down; one unit is added when anything is owed, so that the target is reached.
  return (u64(rest * factor) >> shift) + min(rest, 1n);
}

function intoSavings(v: Vault, amount: bigint, market: Market): void {
  u64(amount * creditFactor(market.savingsIndex));
  const shares = limited(sharesForCredit(amount, market.savingsIndex), market.shareRoom);
  v.savingsShares = min(v.savingsShares + shares, SAVINGS_CAP);
}

/** Removes `amount` of the savings, which are worth `value`. */
function burnSavings(v: Vault, amount: bigint, value: bigint, index: bigint): void {
  u64(amount * ceilDiv(1n << 38n, ledgerIndex(index)));
  v.savingsShares -= sharesForDebit(amount, value, v.savingsShares, index);
}

/** Shares that repay all the debt at the net price, rounded up. */
function sharesToClear(debt: bigint, net: bigint): bigint {
  const shift = shiftFor(100n, net);
  return (u64(debt * ceilDiv(100n << shift, net)) >> shift) + 1n;
}

/** D15: share of the gain, in share units. Rounds down. */
function lockWanted(stock: bigint, priceCents: bigint, anchorCents: bigint, shareBps: bigint): bigint {
  const rise = priceCents - min(anchorCents, priceCents);
  const coarse = u64(stock * rise) >> 20n;
  const denominator = BPS * priceCents;
  let shift = 20n;
  while ((5_000n << (shift + 1n)) / denominator <= 100_000_000n && shift < 60n) shift++;
  return u64(coarse * ((shareBps << shift) / denominator)) >> (shift - 20n);
}

/** D16: shares that may be sold while the rest still covers the debt at the target. Rounds down. */
function lockHeadroom(stock: bigint, debt: bigint, priceCents: bigint, targetHf: bigint): bigint {
  const per = LT_BPS * priceCents;
  const shift = shiftFor(CAUTION[2].target * 100n, per);
  const keep = u64(debt * ceilDiv((targetHf * 100n) << shift, per)) >> shift;
  // One unit is set aside so that the floored shift still keeps enough.
  return satSub(satSub(stock, 1n), keep);
}

/** Shares whose sale keeps the savings at or below 1e13. Rounds down. */
function lockRoom(savingsShares: bigint, net: bigint, shareRoom: bigint | undefined): bigint {
  const shift = shiftFor(100n, net);
  return u64(limited(satSub(MAX_POSITION_MONEY, savingsShares), shareRoom) * ((100n << shift) / net)) >> shift;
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
  const interest = borrowInterest(v.debt, rules.borrowAprBps * market.dt * ACC_UNIT_UP);
  v.debt = min(v.debt + interest, DEBT_CAP);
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

  const collateral = weighted(v.stock, priceCents);
  const hf = CAUTION[v.caution];
  const guardHf = strict ? hf.weekend : hf.defend;
  const safe = collateral >= u64(v.debt * guardHf);
  const safeAtDefend = collateral >= u64(v.debt * hf.defend);
  const need = satSub(v.debt, maxDebt(v.stock, priceCents, hf.target));

  // Layer 1: savings. Needs only a valid price.
  const available = savingsValue(v, savingsIndex);
  const paid = safe ? 0n : min(need, available);
  burnSavings(v, paid, available, savingsIndex);
  v.debt -= paid;
  v.paidSinceCode += paid;
  v.awaitingLayer1 = null;
  const rest = safe ? 0n : need - paid;

  // Layers 2 and 3.
  const uncapped = collateral < u64(v.debt * EMERGENCY_HF_BPS) && !possiblyStale;
  let sellAmount = 0n;
  if (!safe && open && confirmed) {
    const wanted = min(sharesToSell(rest, priceCents, hf.target, rules), v.stock);
    const cooled = market.now >= v.lastSellAt + rules.cooldownSeconds;
    if (uncapped) sellAmount = wanted;
    else if (cooled) sellAmount = min(wanted, fivePercent(v.stock));
  }

  // Profit lock (D15, D16).
  let lockAmount = 0n;
  if (open && confirmed && !possiblyStale) {
    // A vault opened while the price was not usable has no anchor yet: set it, safe or not, lock nothing.
    if (v.anchorPriceCents === 0n) v.anchorPriceCents = priceCents;
    if (safe && priceCents * BPS >= v.anchorPriceCents * (BPS + LOCK_TRIGGER_BPS[v.trigger])) {
      const wanted = lockWanted(v.stock, priceCents, v.anchorPriceCents, LOCK_SHARE_BPS[v.share]);
      const headroom = lockHeadroom(v.stock, v.debt, priceCents, hf.target);
      lockAmount = min(
        min(wanted, headroom),
        lockRoom(
          v.savingsShares,
          netPrice(priceCents, rules),
          limited(market.openRoom ?? MAX_POSITION_MONEY, market.shareRoom),
        ),
      );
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
  const move =
    market.priceCents > plan.priceCents ? market.priceCents - plan.priceCents : plan.priceCents - market.priceCents;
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
  if (planIsStale(plan, market)) throw new Error('stale plan');
  const { priceCents, open, confirmed, savingsIndex } = market;
  const event: TickEvent = { code: 0, paidFromSavings: v.paidSinceCode, sold: 0n, locked: 0n, covered: 0n };
  const hf = CAUTION[v.caution];
  const guardHf = plan.strict ? hf.weekend : hf.defend;
  const collateral = weighted(v.stock, priceCents);
  const safe = collateral >= u64(v.debt * guardHf);

  // D20: never more than planned, than the shares held, than clears the debt, or than the rules allow now.
  const uncapped = plan.uncapped && collateral < u64(v.debt * EMERGENCY_HF_BPS);
  if (!safe && plan.sellAmount > 0n) {
    const cooled = market.now >= v.lastSellAt + rules.cooldownSeconds;
    const allowed = uncapped ? v.stock : cooled ? fivePercent(v.stock) : 0n;
    event.sold = min(min(plan.sellAmount, allowed), sharesToClear(v.debt, netPrice(priceCents, rules)));
  }
  const sale = saleQuote(event.sold, netPrice(priceCents, rules));
  event.sold = sale.sold;
  if (event.sold > 0n) {
    const got = sale.paid;
    const repaid = min(got, v.debt);
    v.stock -= event.sold;
    v.debt -= repaid;
    intoSavings(v, got - repaid, market);
    v.lastSellAt = market.now;
  }

  // The lock is cancelled by any owner call, and by a price below the one it was sized at.
  if (safe && plan.version === v.version && priceCents >= plan.priceCents) {
    const quote = saleQuote(min(plan.lockAmount, v.stock), netPrice(priceCents, rules));
    event.locked = quote.sold;
    if (event.locked > 0n) {
      v.stock -= event.locked;
      intoSavings(v, quote.paid, market);
      v.anchorPriceCents = priceCents;
    }
  }

  // Bad debt (D17).
  if (open && confirmed && v.stock === 0n && v.savingsShares === 0n) {
    event.covered = min(v.debt, market.reserve);
    v.debt -= event.covered;
  }

  // D21.
  const after = weighted(v.stock, priceCents);
  if (event.sold > 0n) event.code = uncapped ? 5 : 4;
  else if (after < u64(v.debt * guardHf)) event.code = after < u64(v.debt * hf.defend) && !open ? 6 : 7;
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
