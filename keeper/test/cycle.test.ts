import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newState, runCycle, safeMessage } from '../src/cycle.ts';
import type { Address } from '../src/chain.ts';
import { FakeVault } from './fake.ts';

const who = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const go = () => false;
const options = { logRange: 5_000n, lendersPerCycle: 2 };

function vaultWith(positions: number, lenders: number) {
  const vault = new FakeVault();
  vault.headBlock = 100_000n;
  for (let i = 1; i <= positions; i++) vault.logs.push({ block: BigInt(i) * 7_000n, kind: 'position', who: who(i) });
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

describe('a cycle', () => {
  it('accrues the ledger before the ticks, only when it has something to send', async () => {
    const vault = vaultWith(1, 0);
    vault.ledgerBehind = true;
    const state = newState(0n);
    await runCycle(vault, state, options, go);
    assert.equal(vault.calls[0], 'ledger.accrue');
    vault.calls = [];
    await runCycle(vault, state, options, go);
    assert.ok(!vault.calls.includes('ledger.accrue'));
  });

  it('books lenders in turns', async () => {
    const vault = vaultWith(0, 3);
    const state = newState(0n);
    for (let i = 0; i < 3; i++) await runCycle(vault, state, options, go);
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
