// Plaintext model of the pool in spec 6.7 with the arithmetic of D33: no FHE, no tokens.
// The vault holds the cUSDC. Savings and idle pool cash are shares of the ledger index kept inside the
// vault; the ledger only publishes the index and holds the pre-funded yield.
import {
  BPS,
  ACC_UNIT_DOWN,
  ACC_UNIT_UP,
  BORROW_TIERS,
  borrowInterest,
  ceilDiv,
  lenderInterest,
  splitInterest,
  tierIndex,
  type Comparison,
  type Tiers,
} from "./rates.ts";
import { DEBT_CAP, INDEX_ONE, ledgerIndex, sharesForCredit, sharesForDebit, sharesValue } from "./vigil.ts";

/** TBillLedger: 1.035^(1/31536000) in ray, 3.5% per 365 days compounded every second. */
const RATE_PER_SECOND = 1_000_000_001_090_862_085_746_321_732n;
const RAY = 10n ** 27n;
/** Most shares the ledger is funded for; the funding sets how far the index may rise. */
export const LEDGER_CAP_SHARES = 100_000_000_000_000n;

/** D24: keeper pay per completed run and the daily limits, in micro-USD. */
export const KEEPER_FEE = 20_000n;
export const KEEPER_DAILY_PER_ADDRESS = 5_000_000n;
export const KEEPER_DAILY_TOTAL = 50_000_000n;

/**
 * D28: nobody can decrypt keeperFund, so testnet-run.json records this estimate: seed minus fee times
 * completed paid runs, ignoring the 5% share. The run-out date assumes a rate of paid runs per day.
 */
export function keeperFundEstimate(seed: bigint, paidRuns: bigint, paidRunsPerDay: bigint, at: bigint) {
  const spent = paidRuns * KEEPER_FEE;
  const remaining = seed > spent ? seed - spent : 0n;
  return { remaining, runOutAt: at + ceilDiv(remaining / KEEPER_FEE, paidRunsPerDay) * 86_400n };
}

export interface PoolConfig {
  tiers: Tiers;
  cmp: Comparison;
  /**
   * "accumulator": rate x time is summed every time the pool changes (recommended).
   * "at-accrual": the rate in force at accrual time is applied to the whole interval (spec 6.6 as written).
   */
  timing: "accumulator" | "at-accrual";
  /** Yield pre-funded in the ledger. Default: enough for the index to reach 2.0. */
  yieldFunding?: bigint;
}

interface Account {
  principal: bigint;
  /** Accumulator value (units of 2^-52) at the last accrual. */
  snapshot: bigint;
  /** Time of the last accrual. */
  since: bigint;
}

export class Pool {
  reserve = 0n;
  keeper = 0n;
  private now = 0n;
  private supplied = 0n;
  private debt = 0n;
  /** cUSDC the vault holds. */
  private held = 0n;
  /** Yield the ledger owes the vault and has not paid yet. */
  private owed = 0n;
  private funding: bigint;
  private ceiling: bigint;
  private index = INDEX_ONE;
  /** Idle pool cash, in ledger shares (C10). */
  private poolShares = 0n;
  private savings = new Map<string, bigint>();
  private borrowApr: bigint;
  private lenderApr: bigint;
  private borrowAcc = 0n;
  private lenderAcc = 0n;
  private borrowers = new Map<string, Account>();
  private lenders = new Map<string, Account>();
  /** Runs counted toward the daily limits, per "day" and per "day address". */
  private runs = new Map<string, bigint>();
  private config: PoolConfig;

  constructor(config: PoolConfig) {
    this.config = config;
    this.borrowApr = BORROW_TIERS[0];
    this.lenderApr = config.tiers[0];
    this.funding = config.yieldFunding ?? LEDGER_CAP_SHARES;
    this.ceiling = INDEX_ONE + (this.funding * INDEX_ONE) / LEDGER_CAP_SHARES;
  }

  advance(dt: bigint): void {
    this.now += dt;
    this.borrowAcc += this.borrowApr * dt * ACC_UNIT_UP;
    this.lenderAcc += this.lenderApr * dt * ACC_UNIT_DOWN;
    // Share totals are constant between calls, so the yield of the interval is exact here.
    const index = this.ledgerNow();
    const step = ledgerIndex(index) - ledgerIndex(this.index);
    let shares = this.poolShares;
    for (const s of this.savings.values()) shares += s;
    this.owed += (shares * step + (1n << 19n) - 1n) >> 19n;
    this.index = index;
  }

  supply(who: string, amount: bigint): void {
    this.accrueLender(who);
    this.account(this.lenders, who).principal += amount;
    this.supplied += amount;
    this.takeIn(amount);
    this.refresh();
  }

  withdraw(who: string, amount: bigint): void {
    this.accrueLender(who);
    const account = this.account(this.lenders, who);
    const paid = min(amount, account.principal, this.cash());
    account.principal -= paid;
    this.supplied -= paid;
    this.payOut(paid);
    this.refresh();
  }

  borrow(who: string, amount: bigint): void {
    this.accrueBorrower(who);
    const lent = min(amount, this.cash());
    this.account(this.borrowers, who).principal += lent;
    this.debt += lent;
    this.payOut(lent);
    this.refresh();
  }

  repay(who: string, amount: bigint): void {
    this.accrueBorrower(who);
    const account = this.account(this.borrowers, who);
    const paid = min(amount, account.principal);
    account.principal -= paid;
    this.debt -= paid;
    this.takeIn(paid);
    this.refresh();
  }

  /** Money from a sale that goes to a borrower's savings. */
  save(who: string, amount: bigint): void {
    this.held += amount;
    this.savings.set(who, (this.savings.get(who) ?? 0n) + sharesForCredit(amount, this.index));
  }

  /** Layer 1: savings repay debt. No token moves. */
  repayFromSavings(who: string, amount: bigint): void {
    this.accrueBorrower(who);
    const account = this.account(this.borrowers, who);
    const paid = min(amount, account.principal, this.savingsOf(who));
    this.burnSavings(who, paid);
    account.principal -= paid;
    this.debt -= paid;
    this.poolShares += sharesForCredit(paid, this.index);
    this.refresh();
  }

  withdrawSavings(who: string, amount: bigint): void {
    const paid = min(amount, this.savingsOf(who));
    this.burnSavings(who, paid);
    this.pull(paid);
    this.held -= paid;
  }

  /** Takes the yield owed by the ledger, as far as its funding goes. Permissionless in the contract. */
  harvest(): void {
    const paid = min(this.owed, this.funding);
    this.held += paid;
    this.owed -= paid;
    this.funding -= paid;
  }

  accrueBorrower(who: string): void {
    const account = this.account(this.borrowers, who);
    const delta = this.delta(account, this.borrowAcc, this.borrowApr, ACC_UNIT_UP);
    const interest = min(borrowInterest(account.principal, delta), DEBT_CAP - account.principal);
    account.principal += interest;
    this.debt += interest;
    const parts = splitInterest(interest);
    this.reserve += parts.reserve;
    this.keeper += parts.keeper;
    this.mark(account, this.borrowAcc);
    this.refresh();
  }

  accrueLender(who: string): void {
    const account = this.account(this.lenders, who);
    const interest = lenderInterest(account.principal, this.delta(account, this.lenderAcc, this.lenderApr, ACC_UNIT_DOWN));
    account.principal += interest;
    this.supplied += interest;
    this.mark(account, this.lenderAcc);
    this.refresh();
  }

  /** Testnet only: a labelled demo seed. On mainnet the fund fills only from the 5% share. */
  seedKeeper(amount: bigint): void {
    this.keeper += amount;
    this.takeIn(amount);
  }

  /** The limits count every completed run, because whether it was paid is secret in the contract. */
  payKeeper(who: string, day: bigint): bigint {
    const total = this.runs.get(`${day}`) ?? 0n;
    const own = this.runs.get(`${day} ${who}`) ?? 0n;
    // A run past the address limit is not paid, so it does not use up the total.
    if (own < KEEPER_DAILY_PER_ADDRESS / KEEPER_FEE) this.runs.set(`${day}`, total + 1n);
    this.runs.set(`${day} ${who}`, own + 1n);
    const within = own < KEEPER_DAILY_PER_ADDRESS / KEEPER_FEE && total < KEEPER_DAILY_TOTAL / KEEPER_FEE;
    // The share amount for the fee is public, so the check needs no encrypted product and cannot wrap.
    const shares = ceilDiv(KEEPER_FEE * ceilDiv(1n << 38n, ledgerIndex(this.index)), 1n << 19n);
    const fee = within && this.keeper >= KEEPER_FEE && this.poolShares >= shares ? KEEPER_FEE : 0n;
    this.keeper -= fee;
    this.payOut(fee);
    return fee;
  }

  debtOf(who: string): bigint {
    return this.account(this.borrowers, who).principal;
  }

  balanceOf(who: string): bigint {
    return this.account(this.lenders, who).principal;
  }

  savingsOf(who: string): bigint {
    return sharesValue(this.savings.get(who) ?? 0n, this.index);
  }

  /** Idle pool cash: what `borrow`, `withdrawSupply` and the keeper fee may take. */
  cash(): bigint {
    return sharesValue(this.poolShares, this.index);
  }

  /** Tokens the vault holds or can pull from the ledger today. */
  private tokens(): bigint {
    return this.held + min(this.owed, this.funding);
  }

  /** Tokens left after the idle pool cash and all savings. Negative = a claim has no token behind it. */
  unbacked(): bigint {
    let claims = this.cash();
    for (const who of this.savings.keys()) claims += this.savingsOf(who);
    return this.tokens() - claims;
  }

  /**
   * The unbooked buffer (D10): tokens held or pullable plus debts, minus lender balances, reserve, keeper
   * fund and savings, including interest not yet accrued. Negative = insolvent.
   */
  surplus(): bigint {
    let assets = this.tokens();
    for (const a of this.borrowers.values()) {
      assets += a.principal + borrowInterest(a.principal, this.delta(a, this.borrowAcc, this.borrowApr, ACC_UNIT_UP));
    }
    let owedOut = this.reserve + this.keeper;
    for (const a of this.lenders.values()) {
      owedOut += a.principal + lenderInterest(a.principal, this.delta(a, this.lenderAcc, this.lenderApr, ACC_UNIT_DOWN));
    }
    for (const who of this.savings.keys()) owedOut += this.savingsOf(who);
    return assets - owedOut;
  }

  private takeIn(amount: bigint): void {
    this.held += amount;
    this.poolShares += sharesForCredit(amount, this.index);
  }

  private payOut(amount: bigint): void {
    this.poolShares -= sharesForDebit(amount, this.cash(), this.poolShares, this.index);
    this.pull(amount);
    this.held -= amount;
  }

  /** Harvests when the tokens held do not cover a payment. */
  private pull(amount: bigint): void {
    if (this.held < amount) this.harvest();
    if (this.held < amount) throw new Error("the vault does not hold the tokens");
  }

  private burnSavings(who: string, amount: bigint): void {
    const shares = this.savings.get(who) ?? 0n;
    this.savings.set(who, shares - sharesForDebit(amount, this.savingsOf(who), shares, this.index));
  }

  /** The ledger index at scale 1e9, compounded to now and stopped at the funded ceiling. */
  private ledgerNow(): bigint {
    let value = RAY;
    let factor = RATE_PER_SECOND;
    const max = this.ceiling * (RAY / INDEX_ONE);
    for (let t = this.now; t > 0n && value < max; t >>= 1n) {
      if (t & 1n) value = (value * factor) / RAY;
      factor = (factor * factor) / RAY;
      if (factor > max) factor = max;
    }
    return (value < max ? value : max) / (RAY / INDEX_ONE);
  }

  /** Accumulator growth to charge an account for the time since its last accrual. */
  private delta(account: Account, accumulator: bigint, currentApr: bigint, unit: bigint): bigint {
    return this.config.timing === "accumulator"
      ? accumulator - account.snapshot
      : currentApr * (this.now - account.since) * unit;
  }

  private mark(account: Account, accumulator: bigint): void {
    account.snapshot = accumulator;
    account.since = this.now;
  }

  private refresh(): void {
    const i = tierIndex(this.debt, this.supplied, this.config.cmp);
    this.borrowApr = BORROW_TIERS[i];
    this.lenderApr = this.config.tiers[i];
  }

  private account(map: Map<string, Account>, who: string): Account {
    let a = map.get(who);
    if (!a) {
      a = { principal: 0n, snapshot: 0n, since: this.now };
      map.set(who, a);
    }
    return a;
  }
}

function min(...values: bigint[]): bigint {
  return values.reduce((a, b) => (b < a ? b : a));
}
