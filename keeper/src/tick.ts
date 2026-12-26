// One position's tick: five transactions (docs/vault-spec.md 4), resumed wherever it stands.
import type { Address, Chain, Position, Step } from "./chain.ts";

export type Outcome = "completed" | "skipped" | "stopped" | "contended";

const NEXT: Step[] = ["tickAccrue", "tickDefend", "tickLockPlan", "tickSell", "tickFinish"];
/** Enough for a leftover finish, a whole tick and a few lost races. */
const ATTEMPTS = 14;

const nextStep = (p: Position): Step => (p.stale ? "tickAccrue" : NEXT[p.phase]!);
const same = (a: Position, b: Position) => a.phase === b.phase && a.stale === b.stale && a.runs === b.runs;

/**
 * Drives the position until one tick that began before or during this call is complete. Another keeper may
 * take any step: a refused call is then ignored and the work goes on from where the vault stands.
 */
export async function tickPosition(chain: Chain, user: Address, stopped: () => boolean): Promise<Outcome> {
  const start = await chain.position(user);
  let runs = start.runs;
  // A sale waiting to be finished is old: finish it and then tick once more.
  let leftover = start.phase === 4;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const at = await chain.position(user);
    if (at.runs > runs) {
      if (!leftover) return "completed";
      leftover = false;
      runs = at.runs;
    }
    if (stopped()) return "stopped";
    const step = nextStep(at);
    try {
      await chain.tick(step, user);
    } catch (error) {
      if (same(at, await chain.position(user))) throw error;
      continue;
    }
    if (step === "tickAccrue") {
      const after = await chain.position(user);
      // Still idle and nothing completed: the price was not usable.
      if (after.phase === 0 && after.runs === at.runs) return "skipped";
    }
  }
  return "contended";
}
