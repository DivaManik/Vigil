// Copied from sim/src/rates.ts by `npm run data`. Do not edit here.
// Interest rules of spec 6.7, in integer arithmetic. All rates are annual, in basis points.

export const BPS = 10_000n;
export const YEAR = 31_536_000n; // 365 days, in seconds
export const IDLE_APR_BPS = 350n;
export const LOW_EDGE_BPS = 5_000n;
export const HIGH_EDGE_BPS = 8_000n;
export const LENDER_SHARE_PCT = 85n;
export const RESERVE_SHARE_PCT = 10n;
export const KEEPER_SHARE_PCT = 5n;

export type Tiers = readonly [bigint, bigint, bigint];

export const BORROW_TIERS: Tiers = [500n, 700n, 1200n];
export const SPEC_TIERS: Tiers = [350n, 450n, 700n]; // the example numbers of spec v3
export const DECIDED_TIERS: Tiers = [325n, 450n, 700n]; // D8
export const PAUSED_TIERS: Tiers = [0n, 275n, 700n]; // D34: while the ledger does not accrue

/** "gt" is the rule (D9). "gte" is the formula of spec v3, kept for comparison. */
export type Comparison = 'gt' | 'gte';

export function tierIndex(debt: bigint, supplied: bigint, cmp: Comparison): 0 | 1 | 2 {
  const above = (edge: bigint) => (cmp === 'gt' ? debt * BPS > supplied * edge : debt * BPS >= supplied * edge);
  if (above(HIGH_EDGE_BPS)) return 2;
  return above(LOW_EDGE_BPS) ? 1 : 0;
}

export function borrowAprBps(debt: bigint, supplied: bigint, cmp: Comparison): bigint {
  return BORROW_TIERS[tierIndex(debt, supplied, cmp)];
}

export function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}

/** D33: accumulators count in units of 2^-52 of principal, per bps-second. */
export const ACC_SHIFT = 52n;
/** Borrowers are charged the unit rounded up, lenders are paid it rounded down. */
export const ACC_UNIT_UP = ((1n << ACC_SHIFT) + BPS * YEAR - 1n) / (BPS * YEAR);
export const ACC_UNIT_DOWN = (1n << ACC_SHIFT) / (BPS * YEAR);

/** `delta`: growth of the borrower accumulator, rate x seconds x ACC_UNIT_UP. Rounds up (euint128). */
export function borrowInterest(principal: bigint, delta: bigint): bigint {
  return (principal * delta + (1n << ACC_SHIFT) - 1n) >> ACC_SHIFT;
}

/** `delta`: growth of the lender accumulator, rate x seconds x ACC_UNIT_DOWN. Rounds down (euint128). */
export function lenderInterest(balance: bigint, delta: bigint): bigint {
  return (balance * delta) >> ACC_SHIFT;
}

/** floor(2^20 / 10) and floor(2^20 / 20): the public divisors of the 10% and 5% shares. */
const RESERVE_FACTOR = (RESERVE_SHARE_PCT << 20n) / 100n;
const KEEPER_FACTOR = (KEEPER_SHARE_PCT << 20n) / 100n;

/** Reserve and keeper round down; the lender part takes the remainder, so the sum is exact. */
export function splitInterest(interest: bigint) {
  const reserve = (interest * RESERVE_FACTOR) >> 20n;
  const keeper = (interest * KEEPER_FACTOR) >> 20n;
  return { lenders: interest - reserve - keeper, reserve, keeper };
}

export interface SplitOption {
  /** true: only 85% of borrower interest is available to lenders. */
  split: boolean;
  /** What idle money earns; 0 while the ledger does not accrue. */
  idleAprBps?: bigint;
}

/** Yearly pool income available to lenders, per unit supplied, minus the lender rate. */
function margin(debt: bigint, supplied: bigint, borrowApr: bigint, lenderApr: bigint, opt: SplitOption): bigint {
  const share = opt.split ? LENDER_SHARE_PCT : 100n;
  const idle = supplied > debt ? supplied - debt : 0n;
  return floorDiv(
    debt * borrowApr * share + idle * (opt.idleAprBps ?? IDLE_APR_BPS) * 100n - supplied * lenderApr * 100n,
    supplied * 100n,
  );
}

export function marginBps(debt: bigint, supplied: bigint, tiers: Tiers, cmp: Comparison, opt: SplitOption): bigint {
  const i = tierIndex(debt, supplied, cmp);
  return margin(debt, supplied, BORROW_TIERS[i], tiers[i], opt);
}

/**
 * Smallest margin of each tier. Income rises with utilisation inside every tier
 * (85% of even the lowest borrow rate is above the idle rate), so the minimum
 * is at the tier's lower edge.
 */
export function worstMarginBps(tiers: Tiers, _cmp: Comparison, opt: SplitOption) {
  const supplied = 1_000_000_000_000n;
  return [0n, LOW_EDGE_BPS, HIGH_EDGE_BPS].map((atUtilBps, i) => ({
    atUtilBps,
    marginBps: margin((supplied * atUtilBps) / BPS, supplied, BORROW_TIERS[i]!, tiers[i]!, opt),
  }));
}

/** Effective yearly rate, rounded up, when an account is accrued every 5 minutes. */
export function annualisedCompoundBps(aprBps: bigint): bigint {
  const ONE = 10n ** 27n;
  let periods = YEAR / 300n;
  let base = ONE + ceilDiv(aprBps * ONE, BPS * periods);
  let factor = ONE;
  while (periods > 0n) {
    if (periods & 1n) factor = ceilDiv(factor * base, ONE);
    base = ceilDiv(base * base, ONE);
    periods >>= 1n;
  }
  return ceilDiv((factor - ONE) * BPS, ONE);
}
