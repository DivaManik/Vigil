// Plaintext model of the pool in spec 6.7 with the arithmetic of D33: no FHE, no tokens.
// The vault holds the cUSDC. Savings and idle pool cash are shares of the ledger index kept inside the
// vault. The ledger publishes the index and, in accrue(), sends the vault the yield of capShares shares.
import {
  BPS,
  ACC_UNIT_DOWN,
  ACC_UNIT_UP,
  BORROW_TIERS,
  borrowInterest,
  ceilDiv,
  lenderInterest,
  PAUSED_TIERS,
  splitInterest,
  tierIndex,
  type Comparison,
  type Tiers,
} from './rates.ts';
import { DEBT_CAP, INDEX_ONE, ledgerIndex, sharesForCredit, sharesForDebit, sharesValue } from './vigil.ts';

/** TBillLedger: 1.035^(1/31536000) in ray, 3.5% per 365 days compounded every second. */
const RATE_PER_SECOND = 1_000_000_001_090_862_085_746_321_732n;
const RAY = 10n ** 27n;
const INDEX_LIMIT = 2n * INDEX_ONE - 1n;
/** Default capShares of the model. */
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
  timing: 'accumulator' | 'at-accrual';
  /** Most shares the ledger pays yield for. */
  capShares?: bigint;
  /** Yield pre-funded at the start. Default: enough for the index to reach just under 2.0. */
  yieldFunding?: bigint;
  /**
   * Which lender tiers a span gets (D34). "since-checkpoint" (the rule): normal only if the index has not
   * reached the ceiling seen at the start of the span. "now" and "at-refresh" are the counterexamples.
   */
  pauseRule?: 'since-checkpoint' | 'now' | 'at-refresh';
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
  readonly capShares: bigint;
  private now = 0n;
  private supplied = 0n;
  private debt = 0n;
  /** cUSDC the vault holds. */
  private held = 0n;
  /** Idle pool cash, in ledger shares (C10). */
  private poolShares = 0n;
  private savings = new Map<string, bigint>();
  private borrowApr: bigint;
  /** The lender rate while the ledger accrues, and while it does not (D34). */
  private lenderAprOn: bigint;
  private lenderAprOff: bigint;
  private borrowAcc = 0n;
  private lenderAcc = 0n;
  private checkpointAt = 0n;
  /** The ledger's ceiling as seen at the last checkpoint. */
  private lastCeiling: bigint;
  private accruingAtRefresh: boolean;
  // The ledger.
  private index = INDEX_ONE;
  private ceiling: bigint;
  private baseRay = RAY;
  private baseAt = 0n;
  /** Yield on the shares that existed, up to the last checkpoint, and the index it was counted to. */
  private earned = 0n;
  private earnedTo = INDEX_ONE;
  private borrowers = new Map<string, Account>();
  private lenders = new Map<string, Account>();
  /** Runs counted toward the daily limits, per "day" and per "day address". */
  private runs = new Map<string, bigint>();
  private config: PoolConfig;

  constructor(config: PoolConfig) {
    this.config = config;
    this.borrowApr = BORROW_TIERS[0];
    this.lenderAprOn = config.tiers[0];
    this.lenderAprOff = PAUSED_TIERS[0];
    this.capShares = config.capShares ?? LEDGER_CAP_SHARES;
    const full = (this.capShares * (INDEX_LIMIT - INDEX_ONE)) / INDEX_ONE;
    this.ceiling = INDEX_ONE;
    this.fund(config.yieldFunding ?? full);
    this.lastCeiling = this.ceiling;
    this.accruingAtRefresh = this.accruing();
  }

  advance(dt: bigint): void {
    this.now += dt;
  }

  /** Pre-funds the ledger. Not a vault call: the vault does not notice until its next checkpoint. */
  fund(amount: bigint): void {
    this.baseRay = this.indexRay();
    this.baseAt = this.now;
    const rise = (amount * INDEX_ONE) / this.capShares;
    this.ceiling = min(this.ceiling + rise, INDEX_LIMIT);
  }

  pendingIndex(): bigint {
    return this.indexRay() / (RAY / INDEX_ONE);
  }

  accruing(): boolean {
    return this.pendingIndex() < this.ceiling;
  }

  /** Permissionless: raises the index and sends the vault the yield of capShares shares. */
  accrueLedger(): void {
    const index = this.pendingIndex();
    const paid = this.due(index) - this.due(this.index);
    this.held += paid;
    this.index = index;
  }

  totalShares(): bigint {
    let shares = this.poolShares;
    for (const s of this.savings.values()) shares += s;
    return shares;
  }

  /** capShares minus all shares: what money coming in may still be given. */
  private room(): bigint {
    const used = this.totalShares();
    return used < this.capShares ? this.capShares - used : 0n;
  }

  /**
   * Room for money that need not come in, a supply or a profit lock (the vault's openRoom): shares to repay
   * today's debt, and a quarter more for its interest, stay free.
   */
  openRoom(): bigint {
    const used = this.totalShares() + this.debt + (this.debt >> 2n);
    return used < this.capShares ? this.capShares - used : 0n;
  }

  supply(who: string, amount: bigint): void {
    this.accrueLedger();
    this.accrueLender(who);
    const taken = amount <= this.openRoom() ? amount : 0n;
    this.account(this.lenders, who).principal += taken;
    this.supplied += taken;
    this.takeIn(taken);
    this.refresh();
  }

  withdraw(who: string, amount: bigint): void {
    this.accrueLedger();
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

  /**
   * Money from a sale that goes to a borrower's savings. The keeper calls accrue() first: shares bought at
   * an old index would also claim the yield of the time before them.
   */
  save(who: string, amount: bigint): void {
    this.accrueLedger();
    this.checkpoint();
    const shares = min(sharesForCredit(amount, this.index), this.room());
    this.held += amount;
    this.savings.set(who, (this.savings.get(who) ?? 0n) + shares);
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
    this.checkpoint();
    const paid = min(amount, this.savingsOf(who), this.held);
    this.burnSavings(who, paid);
    this.held -= paid;
  }

  accrueBorrower(who: string): void {
    this.checkpoint();
    const account = this.account(this.borrowers, who);
    const interest = this.borrowerInterest(account, this.borrowAcc);
    account.principal += interest;
    this.debt += interest;
    const parts = splitInterest(interest);
    this.reserve += parts.reserve;
    this.keeper += parts.keeper;
    this.mark(account, this.borrowAcc);
    this.refresh();
  }

  accrueLender(who: string): void {
    this.checkpoint();
    const account = this.account(this.lenders, who);
    const delta = this.delta(account, this.lenderAcc, this.lenderApr(), ACC_UNIT_DOWN);
    const interest = lenderInterest(account.principal, delta);
    account.principal += interest;
    this.supplied += interest;
    this.mark(account, this.lenderAcc);
    this.refresh();
  }

  private borrowerInterest(account: Account, accumulator: bigint): bigint {
    const delta = this.delta(account, accumulator, this.borrowApr, ACC_UNIT_UP);
    return min(borrowInterest(account.principal, delta), DEBT_CAP - account.principal);
  }

  /** Testnet only: a labelled demo seed. On mainnet the fund fills only from the 5% share. */
  seedKeeper(amount: bigint): void {
    this.checkpoint();
    this.keeper += amount;
    this.takeIn(amount);
  }

  /** The limits count every completed run, because whether it was paid is secret in the contract. */
  payKeeper(who: string, day: bigint): bigint {
    this.checkpoint();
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

  /**
   * Tokens held, after the claims that are shares (idle pool cash and savings). Below 0 only by the
   * truncation of a credit (under 2^-19).
   */
  unbacked(): bigint {
    let claims = this.cash();
    for (const who of this.savings.keys()) claims += this.savingsOf(who);
    return this.held - claims;
  }

  /**
   * The unbooked buffer (D10): tokens held, or pullable with accrue(), plus debts, minus lender balances,
   * reserve, keeper fund and savings, including interest not yet accrued. Of the ledger's yield only that
   * on shares that existed counts, not the rest of capShares: the case of a vault at its cap. Negative =
   * insolvent.
   */
  surplus(): bigint {
    const index = this.pendingIndex();
    const acc = this.pending();
    let assets = this.held - this.due(this.index) + this.earnedAt(index);
    for (const a of this.borrowers.values()) assets += a.principal + this.borrowerInterest(a, acc.borrow);
    let owedOut = this.reserve + this.keeper;
    for (const a of this.lenders.values()) {
      owedOut += a.principal + lenderInterest(a.principal, this.delta(a, acc.lender, this.lenderApr(), ACC_UNIT_DOWN));
    }
    for (const s of this.savings.values()) owedOut += sharesValue(s, index);
    return assets - owedOut;
  }

  private takeIn(amount: bigint): void {
    this.held += amount;
    // Money always arrives; at capShares it gets no new shares and stays in the pool unbooked.
    this.poolShares += min(sharesForCredit(amount, this.index), this.room());
  }

  private payOut(amount: bigint): void {
    this.poolShares -= sharesForDebit(amount, this.cash(), this.poolShares, this.index);
    this.held -= amount;
    if (this.held < 0n) throw new Error('the vault does not hold the tokens');
  }

  private burnSavings(who: string, amount: bigint): void {
    const shares = this.savings.get(who) ?? 0n;
    this.savings.set(who, shares - sharesForDebit(amount, this.savingsOf(who), shares, this.index));
  }

  /** The ledger's checkpoint compounded to now, stopped at the funded ceiling. */
  private indexRay(): bigint {
    const max = this.ceiling * (RAY / INDEX_ONE);
    let value = this.baseRay;
    let factor = RATE_PER_SECOND;
    for (let t = this.now - this.baseAt; t > 0n && value < max; t >>= 1n) {
      if (t & 1n) value = (value * factor) / RAY;
      factor = (factor * factor) / RAY;
      if (factor > max) factor = max;
    }
    return value < max ? value : max;
  }

  /** Paid to the vault in total once the index stands at `at`. */
  private due(at: bigint): bigint {
    return (this.capShares * (at - INDEX_ONE)) / INDEX_ONE;
  }

  /** Was the yield paid for the whole span since the last checkpoint (D34)? */
  private yieldOn(): boolean {
    switch (this.config.pauseRule ?? 'since-checkpoint') {
      case 'since-checkpoint':
        return this.pendingIndex() < this.lastCeiling;
      case 'now':
        return this.accruing();
      case 'at-refresh':
        return this.accruingAtRefresh;
    }
  }

  private lenderApr(): bigint {
    return this.yieldOn() ? this.lenderAprOn : this.lenderAprOff;
  }

  private earnedAt(index: bigint): bigint {
    return this.earned + (this.totalShares() * (index - this.earnedTo)) / INDEX_ONE;
  }

  /** The two accumulators as of now. */
  private pending() {
    const span = this.now - this.checkpointAt;
    return {
      borrow: this.borrowAcc + this.borrowApr * span * ACC_UNIT_UP,
      lender: this.lenderAcc + this.lenderApr() * span * ACC_UNIT_DOWN,
    };
  }

  /** First step of every state-changing call (D7). */
  private checkpoint(): void {
    const next = this.pending();
    this.borrowAcc = next.borrow;
    this.lenderAcc = next.lender;
    this.checkpointAt = this.now;
    const index = this.pendingIndex();
    this.earned = this.earnedAt(index);
    this.earnedTo = index;
    this.lastCeiling = this.ceiling;
  }

  /** Accumulator growth to charge an account for the time since its last accrual. */
  private delta(account: Account, accumulator: bigint, currentApr: bigint, unit: bigint): bigint {
    return this.config.timing === 'accumulator'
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
    this.lenderAprOn = this.config.tiers[i];
    this.lenderAprOff = PAUSED_TIERS[i];
    this.accruingAtRefresh = this.accruing();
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
