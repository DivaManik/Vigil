import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newState } from '../src/cycle.ts';
import { loadState, saveState } from '../src/state.ts';
import type { Address } from '../src/chain.ts';

const VAULT = `0x${'11'.repeat(20)}` as Address;
const A = `0x${'aa'.repeat(20)}` as Address;
const B = `0x${'bb'.repeat(20)}` as Address;
const file = () => path.join(mkdtempSync(path.join(tmpdir(), 'keeper-state-')), 'keeper-state.json');

describe('the saved list of vaults and lenders', () => {
  it('comes back after a restart, with the block reading goes on from', () => {
    const at = file();
    const before = newState(5n);
    before.positions.add(A);
    before.lenders.add(B);
    before.scannedTo = 900n;
    saveState(at, VAULT, before);
    const after = newState(5n);
    loadState(at, VAULT, after);
    assert.deepEqual([...after.positions], [A]);
    assert.deepEqual([...after.lenders], [B]);
    assert.equal(after.scannedTo, 900n);
  });

  it('is left alone when it belongs to another vault, and may be missing', () => {
    const at = file();
    const state = newState(5n);
    loadState(at, VAULT, state);
    writeFileSync(at, JSON.stringify({ vault: A, scannedTo: '900', positions: [B], lenders: [] }));
    loadState(at, VAULT, state);
    assert.equal(state.positions.size, 0);
    assert.equal(state.scannedTo, 4n);
  });
});

describe('what else is kept', () => {
  it('the empty vaults and the spending of the day', () => {
    const at = file();
    const before = newState(5n);
    before.positions.add(A);
    before.empty.add(A);
    before.spent = { day: 20_000, wei: 123n };
    saveState(at, VAULT, before);
    const after = newState(5n);
    loadState(at, VAULT, after);
    assert.deepEqual([...after.empty], [A]);
    assert.deepEqual(after.spent, { day: 20_000, wei: 123n });
  });
});
