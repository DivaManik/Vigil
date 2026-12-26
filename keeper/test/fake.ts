// An in-memory vault with the tick rules of docs/vault-spec.md 4.1, for the keeper's unit tests.
import type { Address, Chain, Position, Step } from "../src/chain.ts";

export const USER = "0x0000000000000000000000000000000000000001" as Address;

export class FakeVault implements Chain {
  phase = 0;
  stale = false;
  runs = 0n;
  priceValid = true;
  calls: string[] = [];
  /** Set to make one call fail without changing anything. */
  broken: string | null = null;
  /** Runs before each call, as another keeper's transaction landing first would. */
  before: ((call: string) => void) | null = null;
  logs: { block: bigint; kind: "position" | "lender"; who: Address }[] = [];
  headBlock = 0n;
  /** Largest block span one log request may cover. */
  maxRange = 1_000_000n;
  requests = 0;
  ledgerBehind = false;

  async head() {
    return this.headBlock;
  }

  async users(from: bigint, to: bigint) {
    this.requests++;
    if (to - from + 1n > this.maxRange) throw new Error("exceed maximum block range");
    const hit = this.logs.filter((l) => l.block >= from && l.block <= to);
    return {
      positions: hit.filter((l) => l.kind === "position").map((l) => l.who),
      lenders: hit.filter((l) => l.kind === "lender").map((l) => l.who),
    };
  }

  async position(): Promise<Position> {
    return { phase: this.phase, stale: this.phase >= 1 && this.phase <= 3 && this.stale, runs: this.runs };
  }

  async tick(step: Step) {
    this.before?.(step);
    if (this.broken === step) throw new Error(`${step} failed`);
    this.apply(step);
    this.calls.push(step);
  }

  apply(step: Step) {
    const needs = { tickDefend: 1, tickLockPlan: 2, tickSell: 3, tickFinish: 4 } as const;
    if (step === "tickAccrue") {
      if (this.phase === 4) throw new Error("TickOutOfOrder");
      if (this.phase !== 0 && !this.stale) throw new Error("PlanStillFresh");
      this.phase = this.priceValid ? 1 : 0;
      this.stale = false;
      return;
    }
    if (this.phase !== needs[step]) throw new Error("TickOutOfOrder");
    if (step !== "tickFinish" && this.stale) throw new Error("PlanExpired");
    this.phase = step === "tickFinish" ? 0 : this.phase + 1;
    if (step === "tickFinish") this.runs++;
  }

  async ledgerDue() {
    return this.ledgerBehind;
  }

  async accrueLedger() {
    this.calls.push("ledger.accrue");
    this.ledgerBehind = false;
  }

  async accrueLender(lender: Address) {
    if (this.broken === "accrueLender") throw new Error("accrueLender failed");
    this.calls.push(`accrueLender ${lender.slice(-2)}`);
  }
}
