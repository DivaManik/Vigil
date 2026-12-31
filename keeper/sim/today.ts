// A day like 29 December 2026 on testnet: the public actions of that afternoon's two vaults, an unchanged price,
// a keeper installed after the first loan and restarted once, and one owner running the check by hand. The
// times are those of the vault's events and of the keeper's log; after 16:50 UTC nobody does anything.
import type { Step } from '../src/chain.ts';
import { newState, runCycle, type CycleOptions } from '../src/cycle.ts';
import { loadState, saveState } from '../src/state.ts';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BOARD_LIMITS } from '../src/writer.ts';
import { GAS, newOwner, random, tbnb, World } from './world.ts';

const at = (clock: string) => {
  const [h, m, s] = clock.split(':').map(Number);
  return Date.UTC(2026, 11, 29, h, m, s) / 1000;
};
const STEPS: Step[] = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish'];

export interface Today {
  /** Checks the keeper sent, as vault runs finished by it, and the single steps among them. */
  steps: { time: number; owner: number; step: Step }[];
  tbnb: number;
}

/** `before`: the keeper without the price at an action and without leaving an owner's run alone. */
export async function today(options: { before?: boolean; until?: string } = {}): Promise<Today> {
  const world = new World();
  world.noPriceAt = !!options.before;
  const owners = [newOwner(0, random(1)), newOwner(1, random(2))];
  const [first, second] = owners as [(typeof owners)[0], (typeof owners)[0]];
  for (const o of owners) Object.assign(o, { caution: 0, borrows: true, accruedAt: at('16:20:00') });
  const manual =
    (count: number, from = 0) =>
    async () => {
      for (const step of STEPS.slice(from, from + count)) await world.tick(step, second.who);
    };
  const events: [string, () => unknown][] = [
    ['16:24:53', () => world.open(first, 2)],
    ['16:25:07', () => world.borrow(first, 0.6)],
    ['16:28:55', () => world.open(second, 2)],
    ['16:29:39', () => world.borrow(second, 0.6)],
    ['16:33:53', () => world.borrow(second, 0.8)],
    // The owner's own run: three steps, then they go on two minutes later.
    ['16:35:00', manual(3)],
    ['16:37:00', manual(2, 3)],
    ['16:45:01', () => world.repay(second, 0.5)],
    ['16:45:39', () => world.emit('withdraw', second.who)],
  ];

  const steps: Today['steps'] = [];
  let keeping = false;
  const keeper = new Proxy(world, {
    get(target, key) {
      if (key === 'tick' && keeping)
        return (step: Step, user: `0x${string}`) => {
          steps.push({ time: target.t, owner: owners.findIndex((o) => o.who === user), step });
          return target.tick(step, user);
        };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const cycle: CycleOptions = {
    logRange: 5_000n,
    lendersPerCycle: 5,
    heartbeat: 21_600,
    followUps: 15,
    safe: { routine: 259_200, interval: 60 },
  };
  const saved = path.join(tmpdir(), `vigil-today-${process.pid}-${options.before ? 'before' : 'now'}.json`);
  const vault = `0x${'11'.repeat(20)}` as const;
  let state = newState(0n);
  const start = at('16:20:00');
  const end = at(options.until ?? '23:59:00');
  for (let t = start; t <= end; t += 60) {
    world.t = t;
    world.block = BigInt((t - start) / 60 + 1);
    if (t - world.board.at >= BOARD_LIMITS.maxAge / 2) world.board = { price: 386.65, at: t };
    for (const [clock, event] of events) if (at(clock) > t - 60 && at(clock) <= t) await event();
    if (t < at('16:29:00')) continue;
    // The restart of the installation.
    if (t === at('16:32:00')) {
      saveState(saved, vault, state);
      state = newState(0n);
      loadState(saved, vault, state);
      rmSync(saved);
    }
    keeping = true;
    const { errors } = await runCycle(keeper, state, cycle, () => false);
    keeping = false;
    if (errors.length) throw new Error(errors[0]);
  }
  return { steps, tbnb: tbnb(steps.length * (GAS.check / STEPS.length) + world.sent.ledger * GAS.ledger) };
}
