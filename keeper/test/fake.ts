// An in-memory vault with the tick rules of docs/vault-spec.md 4.1, for the keeper's unit tests.
import type { Address, Chain, Position, Step } from '../src/chain.ts';
import type { Kind } from '../src/safe.ts';
import type { Signals } from '../src/schedule.ts';

export const USER = '0x0000000000000000000000000000000000000001' as Address;

export class FakeVault implements Chain {
  phase = 0;
  stale = false;
  startedAt = 0;
  priceAt?: Chain['priceAt'];
  runs = 0n;
  priceValid = true;
  calls: string[] = [];
  /** Set to make one call fail without changing anything. */
  broken: string | null = null;
  /** Runs before each call, as another keeper's transaction landing first would. */
  before: ((call: string) => void) | null = null;
  logs: {
    block: bigint;
    kind: 'position' | 'lender' | 'action' | 'choices' | 'deposit' | Kind | 'switch';
    who: Address;
  }[] = [];
  /** The chain's clock, in seconds. */
  now = 1_000_000;
  market: Signals = {
    cents: 40_000n,
    valid: true,
    confirmed: true,
    possiblyStale: false,
    open: true,
    preClose: false,
    strict: false,
  };
  headBlock = 0n;
  /** Largest block span one log request may cover. */
  maxRange = 1_000_000n;
  requests = 0;
  /** Logs before this block were thrown away by the node. */
  prunedBefore = 0n;
  /** Of every four log requests, this many reach a node that has thrown the logs away. */
  flaky = 0;
  /** Blocks the node throws away with every log request: its history is a moving window. */
  pruneStep = 0n;
  ledgerBehind = false;
  /** Ticks the wallet can still pay for. */
  affordable = Infinity;

  async head() {
    return this.headBlock;
  }

  async users(from: bigint, to: bigint) {
    this.requests++;
    this.prunedBefore += this.pruneStep;
    // The message viem gives for this answer of a public BSC testnet node.
    if (this.requests % 4 < this.flaky) throw new Error('Details: pruned history unavailable');
    if (from < this.prunedBefore) throw new Error('RPC Request failed.\nDetails: pruned history unavailable');
    if (to - from + 1n > this.maxRange) throw new Error('exceed maximum block range');
    const hit = this.logs.filter((l) => l.block >= from && l.block <= to);
    return {
      positions: hit.filter((l) => l.kind === 'position').map((l) => l.who),
      lenders: hit.filter((l) => l.kind === 'lender').map((l) => l.who),
      actions: hit
        .filter((l) => !['position', 'lender', 'switch'].includes(l.kind))
        .map((l) => ({
          id: `${l.block}:${l.who}:${l.kind}`,
          block: l.block,
          user: l.who,
          // `action` is any owner call that needs no special care.
          kind: (l.kind === 'action' ? 'repay' : l.kind) as Kind,
        })),
      switches: hit
        .filter((l) => l.kind === 'switch')
        .map((l) => ({ id: `${l.block}:switch`, block: l.block, test: true })),
    };
  }

  /** Set while a test switch is on: `market` is then what the vault sees. */
  real: Signals | undefined;

  async signals() {
    return { ...this.market, valid: this.priceValid && this.market.valid, now: this.now, real: this.real };
  }

  async cooldown() {
    return 1_800;
  }

  async position(): Promise<Position> {
    return {
      phase: this.phase,
      stale: this.phase >= 1 && this.phase <= 3 && this.stale,
      runs: this.runs,
      startedAt: this.startedAt,
    };
  }

  async tick(step: Step) {
    this.before?.(step);
    if (this.broken === step) throw new Error(`${step} failed`);
    this.apply(step);
    this.calls.push(step);
  }

  apply(step: Step) {
    const needs = { tickDefend: 1, tickLockPlan: 2, tickSell: 3, tickFinish: 4 } as const;
    if (step === 'tickAccrue') {
      if (this.phase === 4) throw new Error('TickOutOfOrder');
      if (this.phase !== 0 && !this.stale) throw new Error('PlanStillFresh');
      this.phase = this.priceValid ? 1 : 0;
      this.stale = false;
      return;
    }
    if (this.phase !== needs[step]) throw new Error('TickOutOfOrder');
    if (step !== 'tickFinish' && this.stale) throw new Error('PlanExpired');
    this.phase = step === 'tickFinish' ? 0 : this.phase + 1;
    if (step === 'tickFinish') this.runs++;
  }

  async canPay() {
    return this.runs < this.affordable;
  }

  async ledgerDue() {
    return this.ledgerBehind;
  }

  async accrueLedger() {
    this.calls.push('ledger.accrue');
    this.ledgerBehind = false;
  }

  async accrueLender(lender: Address) {
    if (this.broken === 'accrueLender') throw new Error('accrueLender failed');
    this.calls.push(`accrueLender ${lender.slice(-2)}`);
  }
}
