// A public RPC is several nodes behind one address, and a read right after a receipt may reach one that has
// not seen that block: it would show the state from before our transaction. So reads name a block no older
// than the last receipt, and are tried again while the node catches up.
import type { PublicClient } from 'viem';

const ATTEMPTS = 20;

export function freshReads(client: Pick<PublicClient, 'getBlockNumber' | 'readContract'>, waitMs = 1_000) {
  let seen = 0n;
  const head = async () => {
    const latest = await client.getBlockNumber({ cacheTime: 0 });
    return latest > seen ? latest : seen;
  };
  return {
    head,
    /** Call with the block of each receipt. */
    sawBlock(block: bigint) {
      if (block > seen) seen = block;
    },
    /** `readContract` at `blockNumber`, or at the newest block known. */
    async read<T>(call: Parameters<PublicClient['readContract']>[0], blockNumber?: bigint): Promise<T> {
      const at = blockNumber ?? (await head());
      for (let attempt = 1; ; attempt++) {
        try {
          return (await client.readContract({ ...call, blockNumber: at } as never)) as T;
        } catch (error) {
          if (attempt >= ATTEMPTS) throw error;
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
      }
    },
  };
}
