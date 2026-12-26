// The Chain the keeper uses, over viem.
import type { Account, PublicClient, WalletClient } from 'viem';
import { ledgerAbi, userEvents, vaultAbi } from './abi.ts';
import type { Address, Chain, Position } from './chain.ts';

const RECEIPT_TIMEOUT_MS = 120_000;

export function viemChain(client: PublicClient, wallet: WalletClient, vault: Address): Chain {
  const account = wallet.account as Account;
  let ledgerAddress: Address | undefined;
  const ledger = async () =>
    (ledgerAddress ??= await client.readContract({ address: vault, abi: vaultAbi, functionName: 'ledger' }));

  /** Simulates first, so that a refused call costs nothing, then sends and waits for the result. */
  async function send(call: {
    address: Address;
    abi: typeof vaultAbi | typeof ledgerAbi;
    functionName: string;
    args?: [Address];
  }) {
    const { request } = await client.simulateContract({ ...call, account } as never);
    const hash = await wallet.writeContract(request as never);
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
    if (receipt.status !== 'success') throw new Error(`${call.functionName} reverted in ${hash}`);
  }

  return {
    head: () => client.getBlockNumber({ cacheTime: 0 }),

    async users(from, to) {
      const logs = await client.getLogs({
        address: vault,
        events: userEvents,
        fromBlock: from,
        toBlock: to,
        strict: true,
      });
      const positions: Address[] = [];
      const lenders: Address[] = [];
      for (const log of logs) {
        if (log.eventName === 'VaultOpened') positions.push(log.args.user);
        else lenders.push(log.args.lender);
      }
      return { positions, lenders };
    },

    async position(user): Promise<Position> {
      // One block for all three, so that they describe the same state.
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
      const read = { address: vault, abi: vaultAbi, args: [user], blockNumber } as const;
      const [phase, stale, runs] = await Promise.all([
        client.readContract({ ...read, functionName: 'phaseOf' }),
        client.readContract({ ...read, functionName: 'planStale' }),
        client.readContract({ ...read, functionName: 'runCount' }),
      ]);
      return { phase, stale, runs };
    },

    tick: (step, user) => send({ address: vault, abi: vaultAbi, functionName: step, args: [user] }),

    async ledgerDue() {
      const address = await ledger();
      const [index, pending] = await Promise.all([
        client.readContract({ address, abi: ledgerAbi, functionName: 'index' }),
        client.readContract({ address, abi: ledgerAbi, functionName: 'pendingIndex' }),
      ]);
      return pending > index;
    },

    accrueLedger: async () => send({ address: await ledger(), abi: ledgerAbi, functionName: 'accrue' }),
    accrueLender: (lender) => send({ address: vault, abi: vaultAbi, functionName: 'accrueLender', args: [lender] }),
  };
}
