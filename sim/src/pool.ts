// Plaintext model of the pool in spec 6.7. It models the arithmetic only: no FHE, no tokens.
import {
  BPS,
  YEAR,
  IDLE_APR_BPS,
  BORROW_TIERS,
  ceilDiv,
  splitInterest,
  tierIndex,
  type Comparison,
  type Tiers,
} from "./rates.ts";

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
}

interface Account {
  principal: bigint;
  /** Accumulator value (bps x seconds) at the last accrual. */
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
  private cash = 0n;
  private idleYield = 0n;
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
  }

  advance(dt: bigint): void {
    this.now += dt;
    this.borrowAcc += this.borrowApr * dt;
    this.lenderAcc += this.lenderApr * dt;
    // Idle money earns on the cash actually held. Past yield is not compounded (conservative).
    const principal = this.cash - this.idleYield;
    if (principal > 0n) {
      const earned = (principal * IDLE_APR_BPS * dt) / (BPS * YEAR);
      this.idleYield += earned;
      this.cash += earned;
    }
  }

  supply(who: string, amount: bigint): void {
    this.accrueLender(who);
    this.account(this.lenders, who).principal += amount;
    this.supplied += amount;
    this.cash += amount;
    this.refresh();
  }

  withdraw(who: string, amount: bigint): void {
    this.accrueLender(who);
    const account = this.account(this.lenders, who);
    const paid = min(amount, account.principal, this.cash);
    account.principal -= paid;
    this.supplied -= paid;
    this.cash -= paid;
    this.refresh();
  }

  borrow(who: string, amount: bigint): void {
    this.accrueBorrower(who);
    const lent = min(amount, this.cash);
    this.account(this.borrowers, who).principal += lent;
    this.debt += lent;
    this.cash -= lent;
    this.refresh();
  }

  repay(who: string, amount: bigint): void {
    this.accrueBorrower(who);
    const account = this.account(this.borrowers, who);
    const paid = min(amount, account.principal);
    account.principal -= paid;
    this.debt -= paid;
    this.cash += paid;
    this.refresh();
  }

  accrueBorrower(who: string): void {
    const account = this.account(this.borrowers, who);
    const interest = ceilDiv(account.principal * this.rateTime(account, this.borrowAcc, this.borrowApr), BPS * YEAR);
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
    const interest = (account.principal * this.rateTime(account, this.lenderAcc, this.lenderApr)) / (BPS * YEAR);
    account.principal += interest;
    this.supplied += interest;
    this.mark(account, this.lenderAcc);
    this.refresh();
  }

  /** Testnet only: a labelled demo seed. On mainnet the fund fills only from the 5% share. */
  seedKeeper(amount: bigint): void {
    this.keeper += amount;
    this.cash += amount;
  }

  /** The limits count every completed run, because whether it was paid is secret in the contract. */
  payKeeper(who: string, day: bigint): bigint {
    const total = this.runs.get(`${day}`) ?? 0n;
    const own = this.runs.get(`${day} ${who}`) ?? 0n;
    // A run past the address limit is not paid, so it does not use up the total.
    if (own < KEEPER_DAILY_PER_ADDRESS / KEEPER_FEE) this.runs.set(`${day}`, total + 1n);
    this.runs.set(`${day} ${who}`, own + 1n);
    const within = own < KEEPER_DAILY_PER_ADDRESS / KEEPER_FEE && total < KEEPER_DAILY_TOTAL / KEEPER_FEE;
    const fee = within && this.keeper >= KEEPER_FEE && this.cash >= KEEPER_FEE ? KEEPER_FEE : 0n;
    this.keeper -= fee;
    this.cash -= fee;
    return fee;
  }

  debtOf(who: string): bigint {
    return this.account(this.borrowers, who).principal;
  }

  balanceOf(who: string): bigint {
    return this.account(this.lenders, who).principal;
  }

  /**
   * The unbooked buffer (D10): pool assets minus lender balances, reserve and keeper fund, including
   * interest not yet accrued. Negative = insolvent.
   */
  surplus(): bigint {
    let assets = this.cash;
    for (const a of this.borrowers.values()) {
      assets += a.principal + (a.principal * this.rateTime(a, this.borrowAcc, this.borrowApr)) / (BPS * YEAR);
    }
    let owed = this.reserve + this.keeper;
    for (const a of this.lenders.values()) {
      owed += a.principal + (a.principal * this.rateTime(a, this.lenderAcc, this.lenderApr)) / (BPS * YEAR);
    }
    return assets - owed;
  }

  /** bps x seconds to charge an account for the time since its last accrual. */
  private rateTime(account: Account, accumulator: bigint, currentApr: bigint): bigint {
    return this.config.timing === "accumulator"
      ? accumulator - account.snapshot
      : currentApr * (this.now - account.since);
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
