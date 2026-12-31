// The cycle under the safe price: what it sends, against the in-memory vault.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newState, runCycle, type State } from '../src/cycle.ts';
import { loadState, saveState } from '../src/state.ts';
import { newVault, type Kind } from '../src/safe.ts';
import { FakeVault, USER } from './fake.ts';

const go = () => false;
const options = {
  logRange: 5_000n,
  lendersPerCycle: 0,
  heartbeat: 21_600,
  followUps: 15,
  safe: { routine: 259_200, interval: 60 },
};

/** Reads a minute later, after the given events. */
function world() {
  const vault = new FakeVault();
  const state: State = newState(0n);
  const poll = async (...events: (Kind | 'position' | 'switch')[]) => {
    vault.now += 60;
    vault.headBlock += 100n;
    for (const kind of events) vault.logs.push({ block: vault.headBlock, kind, who: USER });
    const result = await runCycle(vault, state, options, go);
    assert.deepEqual(result.errors, []);
    return result.reasons;
  };
  const price = (cents: number) => (vault.market = { ...vault.market, cents: BigInt(cents) });
  return { vault, state, poll, price };
}

async function borrowed() {
  const w = world();
  await w.poll();
  await w.poll('position', 'deposit', 'borrow');
  // Past the time the owner is given to run a check themselves.
  w.vault.now += 300;
  return w;
}

describe('the cycle under the safe price', () => {
  it('sends nothing for a vault that never borrowed, whatever the price does', async () => {
    const { vault, poll, price } = world();
    await poll();
    await poll('position', 'deposit');
    price(20_000);
    assert.deepEqual(await poll(), []);
    assert.deepEqual(vault.calls, []);
  });

  it('sends nothing for a borrower above the safe price, then checks below it', async () => {
    const { poll, price } = await borrowed();
    price(34_000);
    assert.deepEqual(await poll(), []);
    price(33_000);
    assert.deepEqual(await poll(), ['below']);
  });

  it('checks after a test switch and a savings withdrawal', async () => {
    const { vault, poll } = await borrowed();
    vault.real = { ...vault.market };
    // The owner was just here: theirs to check for five minutes.
    assert.deepEqual(await poll('switch'), []);
    vault.now += 300;
    assert.deepEqual(await poll(), ['forced']);
    vault.real = undefined;
    // The switch ends: nothing to force, and the vault is above its safe price.
    assert.deepEqual(await poll('switch'), []);
    assert.deepEqual(await poll('savings'), []);
    vault.now += 300;
    assert.deepEqual(await poll(), ['forced']);
    assert.deepEqual(await poll(), []);
  });

  it('under a switch leaves an owner who has been away alone until the real price says otherwise', async () => {
    const { vault, poll, price } = await borrowed();
    vault.now += 2 * 86_400;
    await poll();
    vault.real = { ...vault.market };
    price(20_000);
    assert.deepEqual(await poll('switch'), []);
    vault.real = { ...vault.real, cents: 30_000n };
    assert.deepEqual(await poll(), ['below']);
  });

  it('names a vault that is due and left out for the cap', async () => {
    const { vault, state, price } = await borrowed();
    price(33_000);
    vault.now += 60;
    const result = await runCycle(vault, state, { ...options, maySpend: () => false }, go);
    assert.deepEqual(result.leftOut, [USER]);
    assert.equal(result.capReached, true);
    assert.deepEqual(result.reasons, []);
  });

  it('leaves a run that is under way to whoever started it, then finishes it', async () => {
    const { vault, poll } = await borrowed();
    vault.phase = 3;
    vault.startedAt = vault.now;
    assert.deepEqual(await poll(), []);
    vault.now += 240;
    assert.deepEqual(await poll(), ['pending']);
  });

  it('takes the price at an action from the chain when it was not there to sample it', async () => {
    const { vault, state, poll } = world();
    vault.priceAt = async () => ({ low: 40_000, high: 40_000 });
    assert.deepEqual(await poll('position', 'deposit', 'borrow'), []);
    assert.equal(state.records.get(USER)!.unknown, false);
    assert.equal(state.records.get(USER)!.anchor, 40_400);
    vault.now += 300;
    assert.deepEqual(await poll(), []);
  });

  it('gives no safe price to a borrow it did not sample: history from before it started', async () => {
    const { state, poll } = world();
    await poll('position', 'deposit', 'borrow');
    assert.equal(state.records.get(USER)!.unknown, true);
  });

  it('forgets what it knew when the node has thrown events away', async () => {
    const { vault, state, poll } = await borrowed();
    vault.headBlock += 50_000n;
    vault.prunedBefore = vault.headBlock - 2_000n;
    await poll();
    assert.equal(state.records.get(USER)!.unknown, true);
  });

  it('keeps the anchor over a restart, and looks again below the safe price', async () => {
    const { vault, state, poll, price } = await borrowed();
    price(33_000);
    await poll();
    const directory = mkdtempSync(path.join(tmpdir(), 'keeper-'));
    const file = path.join(directory, 'state.json');
    const address = '0x00000000000000000000000000000000000000aa';
    saveState(file, address, state);
    const restarted = newState(0n);
    const soon = newState(0n);
    loadState(file, address, soon);
    loadState(file, address, restarted, Date.now() / 1000 + 3_600);
    rmSync(directory, { recursive: true });
    // Back at once, the check it just made still stands; after an hour it is made again.
    assert.equal(soon.records.get(USER)!.low, 33_000);
    assert.equal(restarted.records.get(USER)!.low, null);
    assert.equal(restarted.records.get(USER)!.anchor, state.records.get(USER)!.anchor);
    assert.equal(restarted.records.get(USER)!.unknown, false);
    vault.now += 60;
    const result = await runCycle(vault, restarted, options, go);
    assert.deepEqual(result.reasons, ['below']);
  });
});

describe('the order under the cap', () => {
  const owner = (n: number) => `0x${String(n).padStart(40, '0')}` as const;

  it('forced checks first, then the highest safe price', async () => {
    const vault = new FakeVault();
    const state: State = newState(0n);
    const record = (n: number, anchor: number, forced: boolean) => {
      const v = { ...newVault('known'), borrowed: true, anchor, anchorAt: vault.now, forced };
      state.positions.add(owner(n));
      state.records.set(owner(n), v);
    };
    record(1, 60_000, false);
    record(2, 70_000, false);
    record(3, 40_000, true);
    const result = await runCycle(vault, state, { ...options, maySpend: () => false }, go);
    assert.deepEqual(result.leftOut, [owner(3), owner(2), owner(1)]);
  });
});
