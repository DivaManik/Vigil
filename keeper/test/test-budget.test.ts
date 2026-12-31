// Anyone can press the test switches. A press must cost one vault's checks, from a budget of its own.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newState, runCycle, type CycleOptions } from '../src/cycle.ts';
import { newOwner, random, World } from '../sim/world.ts';

const START = Date.UTC(2027, 0, 4, 15) / 1000;

/** Four borrowers in an open market, all of them just active, and one press of the price button. */
async function press(options: Partial<CycleOptions>, by: number | null, price = 0.82) {
  const world = new World();
  world.noPriceAt = false;
  const owners = [0, 1, 2, 3].map((n) => ({ ...newOwner(n, random(n + 1)), caution: 0, borrows: true }));
  const state = newState(0n);
  const cycle: CycleOptions = {
    logRange: 5_000n,
    lendersPerCycle: 0,
    heartbeat: 0,
    followUps: 15,
    safe: { routine: 259_200, interval: 60 },
    ...options,
  };
  const checked: number[] = [];
  const costs: boolean[] = [];
  const tick = world.tick.bind(world);
  world.tick = async (step, user) => {
    if (step === 'tickFinish') {
      checked.push(owners.findIndex((o) => o.who === user));
      costs.push(state.charging);
    }
    return tick(step, user);
  };
  let result;
  for (let minute = 0; minute < 20; minute++) {
    world.t = START + minute * 60;
    world.block = BigInt(minute + 1);
    world.board = { price: 400, at: world.t };
    if (minute === 1) {
      for (const o of owners) {
        world.open({ ...o, accruedAt: world.t }, 10);
        world.borrow(world.owners.get(o.who)!, 0.9);
      }
    }
    if (minute === 10) {
      world.multiplier = { value: price, until: START + 3_600 };
      world.emit('switch', '0x0000000000000000000000000000000000000000', by === null ? undefined : owners[by]!.who);
    }
    result = await runCycle(world, state, cycle, () => false);
    assert.deepEqual(result.errors, []);
  }
  return { checked, costs, result: result!, state };
}

describe('a press of the test price', () => {
  it('checks the vault of whoever pressed, and no other, on the test budget', async () => {
    const { checked, costs } = await press({}, 2);
    assert.ok(checked.length > 0);
    assert.deepEqual([...new Set(checked)], [2]);
    assert.ok(costs.every(Boolean));
  });

  it('checks every owner who was just active when the node does not say who pressed', async () => {
    const { checked } = await press({}, null);
    assert.equal(new Set(checked).size, 4);
  });

  it('sends nothing when the test budget is used up, and leaves nobody unwatched for it', async () => {
    const { checked, result } = await press({ mayTest: () => false }, 2);
    assert.deepEqual(checked, []);
    assert.equal(result.testsPaused, true);
    assert.deepEqual(result.leftOut, []);
    assert.equal(result.capReached, false);
  });

  it('runs on its own budget when the one for the real price is used up', async () => {
    const { checked } = await press({ maySpend: () => false }, 2);
    assert.deepEqual([...new Set(checked)], [2]);
  });
});
