// One pass: find new vaults and lenders, move the ledger index, tick every vault, book some lenders.
import type { Address, Chain } from "./chain.ts";
import { tickPosition } from "./tick.ts";

/** Blocks looked at again each time, in case the chain reorganised. */
const OVERLAP = 20n;

export interface State {
  fromBlock: bigint;
  /** Last block whose events are known. */
  scannedTo: bigint;
  positions: Set<Address>;
  lenders: Set<Address>;
  /** Which lender is booked next. */
  cursor: number;
}

export interface CycleOptions {
  /** Most blocks asked for in one log request. */
  logRange: bigint;
  lendersPerCycle: number;
}

export interface CycleResult {
  completed: number;
  skipped: number;
  errors: string[];
}

export function newState(fromBlock: bigint): State {
  return { fromBlock, scannedTo: fromBlock - 1n, positions: new Set(), lenders: new Set(), cursor: 0 };
}

/** First line of an error, without URLs: an RPC address may carry a key. */
export function safeMessage(error: unknown): string {
  const e = error as { shortMessage?: string; message?: string };
  const line = (e?.shortMessage ?? e?.message ?? String(error)).split("\n")[0]!;
  return line.replace(/\b(?:https?|wss?):\/\/\S+/g, "<url>").slice(0, 300);
}

/** Reads events up to the head, halving the block range each time the RPC refuses it. */
async function discover(chain: Chain, state: State, logRange: bigint, stopped: () => boolean) {
  const head = await chain.head();
  const resume = state.scannedTo + 1n - OVERLAP;
  let from = resume > state.fromBlock ? resume : state.fromBlock;
  let range = logRange;
  while (from <= head && !stopped()) {
    const to = from + range - 1n < head ? from + range - 1n : head;
    try {
      const found = await chain.users(from, to);
      for (const who of found.positions) state.positions.add(who);
      for (const who of found.lenders) state.lenders.add(who);
    } catch (error) {
      if (to === from) throw error;
      range = (to - from + 1n) / 2n;
      continue;
    }
    if (to > state.scannedTo) state.scannedTo = to;
    from = to + 1n;
    if (range < logRange) range = range * 2n < logRange ? range * 2n : logRange;
  }
}

export async function runCycle(
  chain: Chain,
  state: State,
  options: CycleOptions,
  stopped: () => boolean,
): Promise<CycleResult> {
  const result: CycleResult = { completed: 0, skipped: 0, errors: [] };
  /** One failure must not keep the others waiting. */
  const attempt = async (what: string, work: () => Promise<void>) => {
    if (stopped()) return;
    try {
      await work();
    } catch (error) {
      result.errors.push(`${what}: ${safeMessage(error)}`);
    }
  };

  await attempt("events", () => discover(chain, state, options.logRange, stopped));
  await attempt("ledger", async () => {
    if (await chain.ledgerDue()) await chain.accrueLedger();
  });
  for (const user of state.positions) {
    await attempt(`tick ${user}`, async () => {
      const outcome = await tickPosition(chain, user, stopped);
      if (outcome === "completed") result.completed++;
      if (outcome === "skipped") result.skipped++;
    });
  }
  const lenders = [...state.lenders];
  for (let i = 0; i < Math.min(options.lendersPerCycle, lenders.length) && !stopped(); i++) {
    const lender = lenders[state.cursor++ % lenders.length]!;
    await attempt(`lender ${lender}`, () => chain.accrueLender(lender));
  }
  return result;
}
