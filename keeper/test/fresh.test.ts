import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { freshReads } from '../src/fresh.ts';

/** A load-balanced RPC: some answers come from a node that has not seen block 10 yet. */
function rpc(behind: number) {
  const asked: bigint[] = [];
  return {
    asked,
    getBlockNumber: async () => 8n,
    async readContract(call: { blockNumber?: bigint }) {
      asked.push(call.blockNumber!);
      if (behind-- > 0) throw new Error('header not found');
      return call.blockNumber! >= 10n ? 'new' : 'old';
    },
  };
}

describe('reading after our own transaction', () => {
  it('asks for a block no older than its receipt, and waits for a node that is behind', async () => {
    const client = rpc(2);
    const reads = freshReads(client as never, 1);
    reads.sawBlock(10n);
    assert.equal(await reads.read({} as never), 'new');
    assert.deepEqual(client.asked, [10n, 10n, 10n]);
  });

  it('uses the head when that is newer, and never goes back', async () => {
    const client = rpc(0);
    const reads = freshReads(client as never, 1);
    reads.sawBlock(5n);
    await reads.read({} as never);
    reads.sawBlock(12n);
    reads.sawBlock(11n);
    await reads.read({} as never);
    assert.deepEqual(client.asked, [8n, 12n]);
  });

  it('gives up with the error of the node in the end', async () => {
    const reads = freshReads(rpc(1_000) as never, 1);
    await assert.rejects(reads.read({} as never), /header not found/);
  });
});
