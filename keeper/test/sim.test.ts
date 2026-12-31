// The cheaper rule on the model of the vault (sim/world.ts), through the keeper's own cycle: nothing the check on
// every change would protect is reached later, and the margin covers interest. `node sim/run.ts` prints the costs.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runCycle, newState } from '../src/cycle.ts';
import { DAY, newOwner, random, simulate, START, World, type Scenario } from '../sim/world.ts';

const scenarios: Scenario[] = ['calm', 'falling', 'crashing', 'rising', 'long-close', 'switches'];

describe('the safe price against a check on every change', () => {
  for (const scenario of scenarios) {
    for (const [vaults, days] of [
      [3, 14],
      [10, 14],
      [30, 4],
    ] as const) {
      it(`${scenario}, ${vaults} vaults, ${days} days: nothing is missed`, async () => {
        const r = await simulate({ scenario, vaults, days, seed: 1, schedule: 'safe' });
        assert.equal(r.missedDefend, 0);
        assert.equal(r.missedLock, 0);
        // Only a test switch may delay a profit lock.
        if (scenario !== 'switches') assert.equal(r.waitedLocks, 0);
        assert.equal(r.closesMissed, 0);
        // The jump guard needs 10 minutes, and no more than a poll or two on top.
        assert.ok(r.longestUnconfirmed <= 720, `${r.longestUnconfirmed} s`);
      });
    }
  }

  /**
   * A balanced vault borrowed to the limit at $400, then $333 for 40 days: health 1.415, above the guard of 1.4
   * until interest at the highest rate. The safe price is $332.7 at first, so without a margin no price would ever
   * call for a check. Returns the lowest health seen and whether a check came before the guard was passed.
   */
  async function interestRun(routine: number) {
    const world = new World();
    const state = newState(1n);
    const options = {
      logRange: 5_000n,
      lendersPerCycle: 0,
      heartbeat: 0,
      followUps: 15,
      safe: { routine, interval: 600 },
    };
    const owner = { ...newOwner(0, random(1)), caution: 0 };
    // Ordinary open hours throughout: no long close, whose stricter guard would sell and hide the interest.
    world.forced = { mode: { open: true, preClose: false, strict: false }, until: Infinity };
    let lowest = Infinity;
    let firstCheck: number | null = null;
    for (let step = 0; step < (40 * DAY) / 600; step++) {
      // From a Monday afternoon, New York open.
      world.t = START + 2 * DAY + 15 * 3_600 + step * 600;
      world.block = BigInt(step + 1);
      world.board = { price: step < 3 ? 400 : 333, at: world.t };
      if (step === 2) {
        world.open(owner, 10);
        world.borrow(owner, 1);
      }
      await runCycle(world, state, options, () => false);
      if (step < 3) continue;
      world.accrue(owner);
      if (world.sent.check > 0) firstCheck ??= world.health(owner);
      lowest = Math.min(lowest, world.health(owner));
    }
    assert.ok(owner.debt > 0);
    return { lowest, firstCheck };
  }

  it('interest: the margin on the safe price brings a check before health passes the guard', async () => {
    const { firstCheck } = await interestRun(1e12);
    assert.ok(firstCheck !== null && firstCheck >= 1.4, `health ${firstCheck} at the first check`);
  });

  it('interest after that check, at an unchanged price, is left to the routine one: under 0.1% of the guard', async () => {
    const { lowest } = await interestRun(3 * DAY);
    assert.ok(lowest >= 1.4 * (1 - 0.001), `health fell to ${lowest}`);
  });
});
