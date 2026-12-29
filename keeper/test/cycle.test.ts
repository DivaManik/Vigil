import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newState, runCycle, safeMessage } from '../src/cycle.ts';
import type { Address } from '../src/chain.ts';
import { FakeVault } from './fake.ts';

const who = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const go = () => false;
const options = { logRange: 5_000n, lendersPerCycle: 2, heartbeat: 21_600, followUps: 15 };

function vaultWith(positions: number, lenders: number) {
  const vault = new FakeVault();
  vault.headBlock = 100_000n;
  for (let i = 1; i <= positions; i++) {
    for (const kind of ['position', 'deposit'] as const)
      vault.logs.push({ block: BigInt(i) * 7_000n, kind, who: who(i) });
  }
  for (let i = 1; i <= lenders; i++) vault.logs.push({ block: BigInt(i) * 9_000n, kind: 'lender', who: who(100 + i) });
  return vault;
}

describe('finding positions', () => {
  it('shrinks the block range until the RPC accepts it, and finds everything', async () => {
    const vault = vaultWith(3, 2);
    vault.maxRange = 700n;
    const state = newState(0n);
    await runCycle(vault, state, options, go);
    assert.equal(state.positions.size, 3);
    assert.equal(state.lenders.size, 2);
    assert.equal(state.scannedTo, 100_000n);
  });

  it('later looks only at new blocks, with a small overlap for reorganisations', async () => {
    const vault = vaultWith(1, 0);
    const state = newState(0n);
    await runCycle(vault, state, options, go);
    vault.requests = 0;
    vault.headBlock = 100_100n;
    vault.logs.push({ block: 99_990n, kind: 'position', who: who(2) });
    await runCycle(vault, state, options, go);
    assert.equal(vault.requests, 1);
    assert.equal(state.positions.size, 2);
  });

  it('gives up with the error when even one block is refused, keeping what it has', async () => {
    const vault = vaultWith(1, 0);
    vault.maxRange = 0n;
    const state = newState(0n);
    const result = await runCycle(vault, state, options, go);
    assert.match(result.errors[0]!, /block range/);
    assert.equal(state.scannedTo, -1n);
  });
});

describe('a node that has thrown old logs away', () => {
  it('starts from the oldest block it still has, and says which one', async () => {
    const vault = vaultWith(3, 0);
    vault.prunedBefore = 10_000n;
    const state = newState(0n);
    const result = await runCycle(vault, state, options, go);
    assert.deepEqual(result.errors, []);
    // A margin past the oldest block: the window moves on while the keeper reads.
    assert.equal(state.historyFrom, 11_000n);
    assert.deepEqual([...state.positions], [who(2), who(3)]);
    assert.equal(state.scannedTo, 100_000n);
    assert.ok(vault.requests < 150, `${vault.requests} requests`);
  });

  it('asks again before believing it: the nodes behind one address differ', async () => {
    const vault = vaultWith(3, 2);
    vault.flaky = 3;
    const state = newState(0n);
    await runCycle(vault, state, options, go);
    assert.equal(state.positions.size, 3);
    assert.equal(state.lenders.size, 2);
    assert.equal(state.historyFrom, null);
  });

  it('gets past a window that moves while it searches', async () => {
    const vault = vaultWith(3, 0);
    vault.prunedBefore = 10_000n;
    vault.pruneStep = 5n;
    const state = newState(0n);
    const result = await runCycle(vault, state, options, go);
    assert.deepEqual(result.errors, []);
    assert.equal(state.scannedTo, 100_000n);
    assert.ok(vault.requests < 400, `${vault.requests} requests`);
    assert.deepEqual([...state.positions], [who(2), who(3)]);
  });

  it('keeps the vaults it was given, whose opening it can no longer read', async () => {
    const vault = vaultWith(1, 0);
    vault.prunedBefore = 50_000n;
    const state = newState(0n);
    state.positions.add(who(1));
    await runCycle(vault, state, options, go);
    assert.equal(vault.runs, 1n);
  });
});

describe('an error line', () => {
  it('keeps what the node answered, without addresses of RPC servers', () => {
    const error = { shortMessage: 'Transaction creation failed.', details: 'refused by https://rpc.example/key\nmore' };
    assert.equal(safeMessage(error), 'Transaction creation failed. (refused by <url>)');
  });
});

describe('a wallet running low', () => {
  it('sends nothing it cannot pay for, without errors, and goes on once topped up', async () => {
    const vault = vaultWith(3, 2);
    vault.affordable = 1;
    vault.ledgerBehind = true;
    const state = newState(0n);
    const result = await runCycle(vault, state, options, go);
    assert.equal(vault.runs, 1n);
    assert.equal(result.lowBalance, true);
    assert.deepEqual(result.errors, []);
    assert.ok(!vault.calls.some((c) => c.startsWith('accrueLender')), vault.calls.join(' '));
    vault.calls = [];
    const again = await runCycle(vault, state, options, go);
    assert.deepEqual(vault.calls, []);
    assert.equal(again.lowBalance, true);
    vault.affordable = Infinity;
    const after = await runCycle(vault, state, options, go);
    assert.equal(after.lowBalance, false);
    assert.equal(vault.runs, 3n);
  });
});

describe('a cycle', () => {
  it('accrues the ledger before the ticks, only when it has something to send', async () => {
    const vault = vaultWith(1, 0);
    vault.ledgerBehind = true;
    const state = newState(0n);
    await runCycle(vault, state, options, go);
    assert.equal(vault.calls[0], 'ledger.accrue');
    vault.calls = [];
    vault.market.cents += 1n;
    await runCycle(vault, state, options, go);
    assert.ok(vault.calls.includes('tickFinish'));
    assert.ok(!vault.calls.includes('ledger.accrue'));
  });

  it('books lenders in turns', async () => {
    const vault = vaultWith(0, 3);
    const state = newState(0n);
    for (let i = 0; i < 3; i++) {
      await runCycle(vault, state, options, go);
      vault.now += options.heartbeat;
    }
    assert.deepEqual(
      vault.calls,
      ['65', '66', '67', '65', '66', '67'].map((s) => `accrueLender ${s}`),
    );
  });

  it('goes on after a position fails, and reports it', async () => {
    const vault = vaultWith(2, 1);
    vault.broken = 'tickAccrue';
    const result = await runCycle(vault, newState(0n), options, go);
    assert.equal(result.errors.length, 2);
    assert.deepEqual(vault.calls, ['accrueLender 65']);
  });

  it('starts nothing more once told to stop', async () => {
    const vault = vaultWith(3, 2);
    await runCycle(vault, newState(0n), options, () => vault.calls.length >= 2);
    assert.deepEqual(vault.calls, ['tickAccrue', 'tickDefend']);
  });

  it('keeps addresses of an RPC, which may carry a key, out of error messages', () => {
    const message = safeMessage(new Error('HTTP request failed. URL: https://rpc.example/v3/SECRET\nmore'));
    assert.ok(!message.includes('SECRET') && !message.includes('\n'), message);
  });
});

describe('event-driven ticks', () => {
  /** One vault, already ticked once. */
  async function watched() {
    const vault = vaultWith(1, 0);
    const state = newState(0n);
    await runCycle(vault, state, options, go);
    vault.calls = [];
    const cycle = async (after = 60) => {
      vault.now += after;
      return runCycle(vault, state, options, go);
    };
    return { vault, state, cycle };
  }

  it('sends nothing, not even the ledger accrual, while nothing public changes', async () => {
    const { vault, cycle } = await watched();
    vault.ledgerBehind = true;
    for (let i = 0; i < 3; i++) assert.deepEqual((await cycle()).reasons, []);
    assert.deepEqual(vault.calls, []);
  });

  it('ticks on a new price, and says why', async () => {
    const { vault, cycle } = await watched();
    vault.market.cents = 41_000n;
    assert.deepEqual((await cycle()).reasons, ['price']);
    assert.equal(vault.calls.length, 5);
  });

  it('ticks once for an owner action, although the overlap reads its event again', async () => {
    const { vault, cycle } = await watched();
    vault.headBlock += 1n;
    vault.logs.push({ block: vault.headBlock, kind: 'action', who: who(1) });
    assert.deepEqual((await cycle()).reasons, ['owner']);
    assert.deepEqual((await cycle()).reasons, []);
  });

  it('ticks a vault opened while it runs once, with nothing to follow up', async () => {
    const { vault, cycle } = await watched();
    vault.headBlock += 1n;
    vault.logs.push({ block: vault.headBlock, kind: 'position', who: who(2) });
    vault.logs.push({ block: vault.headBlock, kind: 'deposit', who: who(2) });
    assert.deepEqual((await cycle()).reasons, ['opened']);
  });

  it('tries again next time after a tick that failed', async () => {
    const { vault, cycle } = await watched();
    vault.market.cents = 39_000n;
    vault.broken = 'tickDefend';
    assert.equal((await cycle()).errors.length, 1);
    vault.broken = null;
    assert.deepEqual((await cycle()).reasons, ['pending']);
    assert.equal(vault.phase, 0);
  });

  it('follows up a fall after the cooldown', async () => {
    const { vault, cycle } = await watched();
    vault.market.cents = 30_000n;
    await cycle();
    assert.deepEqual((await cycle(1_000)).reasons, []);
    assert.deepEqual((await cycle(1_200)).reasons, ['follow-up']);
  });
});

describe('a vault nothing was ever put in', () => {
  const opened = () => {
    const vault = vaultWith(0, 0);
    vault.logs.push({ block: 10n, kind: 'position', who: who(1) });
    return vault;
  };

  it('is not ticked, however the price moves, until its first deposit', async () => {
    const vault = opened();
    const state = newState(0n);
    assert.deepEqual((await runCycle(vault, state, options, go)).reasons, []);
    vault.market.cents -= 100n;
    assert.deepEqual((await runCycle(vault, state, options, go)).reasons, []);
    assert.deepEqual(vault.calls, []);
    vault.headBlock += 1n;
    vault.logs.push({ block: vault.headBlock, kind: 'deposit', who: who(1) });
    assert.equal((await runCycle(vault, state, options, go)).completed, 1);
    // The overlap reads the opening again: the vault stays funded.
    vault.market.cents -= 100n;
    assert.equal((await runCycle(vault, state, options, go)).completed, 1);
  });

  it('is ticked when its events may have a gap: a deposit could be in it', async () => {
    const vault = opened();
    const state = newState(0n);
    await runCycle(vault, state, options, go);
    vault.headBlock += 50_000n;
    vault.prunedBefore = state.scannedTo + 100n;
    assert.equal((await runCycle(vault, state, options, go)).completed, 1);
  });
});

describe('the daily cap', () => {
  it('stops new ticks and lender bookings, and says so', async () => {
    const vault = vaultWith(3, 2);
    const state = newState(0n);
    const asked: boolean[] = [];
    const maySpend = (urgent: boolean) => {
      asked.push(urgent);
      return vault.runs < 1n;
    };
    const result = await runCycle(vault, state, { ...options, maySpend }, go);
    assert.equal(vault.runs, 1n);
    assert.equal(result.capReached, true);
    assert.equal(result.lowBalance, false);
    assert.deepEqual(result.errors, []);
    assert.ok(!vault.calls.some((c) => c.startsWith('accrueLender')));
    assert.ok(asked.every((urgent) => !urgent));
  });

  it('marks a tick before a long close as urgent, only while a sale is possible', async () => {
    const asked: boolean[] = [];
    const maySpend = (urgent: boolean) => !asked.push(urgent) || true;
    const vault = vaultWith(1, 0);
    vault.market.strict = true;
    await runCycle(vault, newState(0n), { ...options, maySpend }, go);
    assert.deepEqual(asked, [true]);
    asked.length = 0;
    vault.market.open = false;
    await runCycle(vault, newState(0n), { ...options, maySpend }, go);
    assert.deepEqual(asked, [false]);
  });
});
