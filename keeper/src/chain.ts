import type { Signals } from './schedule.ts';

// What the keeper needs from a chain. It reads public views only and sends calls that take no secret:
// nothing is decrypted and no relayer is used.
export type Address = `0x${string}`;
export type Step = 'tickAccrue' | 'tickDefend' | 'tickLockPlan' | 'tickSell' | 'tickFinish';

export interface Position {
  /** 0 idle, 1 accrued, 2 defended, 3 lock planned, 4 sold and not finished. */
  phase: number;
  /** An unfinished plan of phase 1 to 3 that has expired. */
  stale: boolean;
  runs: bigint;
}

/** An owner's call that changed their own vault, named by its event. */
export interface Action {
  /** Unique for the event, so that reading it twice is noticed. */
  id: string;
  block: bigint;
  user: Address;
  /** The owner changed their choices. */
  choices: boolean;
  /** Stock was put in (by how much is secret, and may be nothing). */
  deposit: boolean;
}

/** A call that returns was mined and succeeded; anything else throws. */
export interface Chain {
  head(): Promise<bigint>;
  /** Owners of vaults and lenders named by events in the block range. */
  users(from: bigint, to: bigint): Promise<{ positions: Address[]; lenders: Address[]; actions: Action[] }>;
  /** Price and session as they are now, and the chain's clock in seconds. */
  signals(): Promise<Signals & { now: number }>;
  /** Seconds between two capped sales. */
  cooldown(): Promise<number>;
  position(user: Address): Promise<Position>;
  tick(step: Step, user: Address): Promise<void>;
  /** True when `ledger.accrue()` would move money. */
  /** Whether the wallet holds enough for one more vault's tick at the current gas price. */
  canPay(): Promise<boolean>;
  ledgerDue(): Promise<boolean>;
  accrueLedger(): Promise<void>;
  accrueLender(lender: Address): Promise<void>;
}
