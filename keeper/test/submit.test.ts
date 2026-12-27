import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { submit } from '../src/submit.ts';

const full = () => Object.assign(new Error('Transaction creation failed.'), { details: 'txpool is full' });
const now = async () => {};

describe('submitting a transaction', () => {
  it('asks again while the node has no room for it', async () => {
    let calls = 0;
    const hash = await submit(async () => {
      if (++calls < 4) throw full();
      return '0xabc';
    }, now);
    assert.equal(hash, '0xabc');
    assert.equal(calls, 4);
  });

  it('gives up after a while, and at once on any other refusal', async () => {
    let calls = 0;
    await assert.rejects(
      submit(async () => {
        calls++;
        throw full();
      }, now),
      /creation failed/,
    );
    assert.equal(calls, 10);
    calls = 0;
    await assert.rejects(
      submit(async () => {
        calls++;
        throw new Error('nonce too low');
      }, now),
      /nonce/,
    );
    assert.equal(calls, 1);
  });
});
