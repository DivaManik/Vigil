import type { Kind } from './safe.ts';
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
  /** When the unfinished plan of this run began, in chain time; 0 or missing when there is none. */
  startedAt?: number;
}

/** An owner's call that changed their own vault, named by its event. */
export interface Action {
  /** Unique for the event, so that reading it twice is noticed. */
  id: string;
  block: bigint;
  user: Address;
  /** The owner's call, or `ticked`: a completed check by anyone. A deposit's size is secret and may be nothing. */
  kind: Kind;
}

/** A demo switch of the price or the session, or an admin action. */
export interface Switch {
  id: string;
  block: bigint;
  /** A demo switch of the price or the session, which anyone can press; else an admin's action. */
  test: boolean;
  /** Who sent a test switch, when the node says. */
  by?: Address;
}

/** A call that returns was mined and succeeded; anything else throws. */
export interface Chain {
  head(): Promise<bigint>;
  /** Owners of vaults and lenders named by events in the block range. */
  users(
    from: bigint,
    to: bigint,
  ): Promise<{ positions: Address[]; lenders: Address[]; actions: Action[]; switches?: Switch[] }>;
  /**
   * Price and session as the vault sees them now, and the chain's clock in seconds. `real` is given while a test
   * switch is on: the oracle's own price, and the session without the switch.
   */
  signals(): Promise<Signals & { now: number; real?: Signals }>;
  /** Seconds between two capped sales. */
  cooldown(): Promise<number>;
  position(user: Address): Promise<Position>;
  tick(step: Step, user: Address): Promise<void>;
  /** True when `ledger.accrue()` would move money. */
  /** Whether the wallet holds enough for one more vault's tick at the current gas price, beside `keep`. */
  canPay(keep?: bigint): Promise<boolean>;
  ledgerDue(): Promise<boolean>;
  accrueLedger(): Promise<void>;
  accrueLender(lender: Address): Promise<void>;
  /**
   * The vault's price in cents around an event's block, or null when the node no longer answers for it. It is
   * what gives the price at an owner's action when the keeper was not running then.
   */
  priceAt?(block: bigint): Promise<{ low: number; high: number } | null>;
  /** `priceSource.read()`: lets its jump guard see the price, which a refused call of an owner cannot. */
  readPrice?(): Promise<void>;
}
