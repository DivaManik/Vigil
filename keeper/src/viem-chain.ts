// The Chain the keeper uses, over viem.
import type { Account, PublicClient, WalletClient } from 'viem';
import { actionEvents, calendarAbi, ledgerAbi, priceAbi, userEvents, vaultAbi } from './abi.ts';
import type { Action, Address, Chain, Position } from './chain.ts';

const RECEIPT_TIMEOUT_MS = 120_000;

/** One transaction the keeper sent and saw mined. */
export interface Sent {
  hash: `0x${string}`;
  call: string;
  user: Address | null;
  ok: boolean;
  gasUsed: bigint;
  gasPrice: bigint;
  block: bigint;
}

export function viemChain(
  client: PublicClient,
  wallet: WalletClient,
  vault: Address,
  onSent: (sent: Sent) => void = () => {},
): Chain {
  const account = wallet.account as Account;
  let ledgerAddress: Address | undefined;
  const ledger = async () =>
    (ledgerAddress ??= await client.readContract({ address: vault, abi: vaultAbi, functionName: 'ledger' }));

  let fixed: Promise<{ price: Address; calendar: Address; cooldown: number }> | undefined;
  /** What cannot change: the vault is not upgradeable. A failed read is tried again. */
  const settings = () =>
    (fixed ??= Promise.all([
      client.readContract({ address: vault, abi: vaultAbi, functionName: 'priceSource' }),
      client.readContract({ address: vault, abi: vaultAbi, functionName: 'calendar' }),
      client.readContract({ address: vault, abi: vaultAbi, functionName: 'demoMode' }),
    ])
      .then(([price, calendar, demo]) => ({ price, calendar, cooldown: demo ? 120 : 1_800 }))
      .catch((error: unknown) => {
        fixed = undefined;
        throw error;
      }));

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
    onSent({
      hash,
      call: call.functionName,
      user: call.args?.[0] ?? null,
      ok: receipt.status === 'success',
      gasUsed: receipt.gasUsed,
      gasPrice: receipt.effectiveGasPrice,
      block: receipt.blockNumber,
    });
    if (receipt.status !== 'success') throw new Error(`${call.functionName} reverted in ${hash}`);
  }

  return {
    head: () => client.getBlockNumber({ cacheTime: 0 }),

    async users(from, to) {
      const logs = await client.getLogs({
        address: vault,
        events: [...userEvents, ...actionEvents],
        fromBlock: from,
        toBlock: to,
        strict: true,
      });
      const positions: Address[] = [];
      const lenders: Address[] = [];
      const actions: Action[] = [];
      for (const log of logs) {
        if (log.eventName === 'VaultOpened') positions.push(log.args.user);
        else if (log.eventName === 'Supplied') lenders.push(log.args.lender);
        else {
          actions.push({
            id: `${log.blockHash}:${log.logIndex}`,
            block: log.blockNumber,
            user: log.args.user,
            choices: log.eventName === 'ChoicesUpdated',
          });
        }
      }
      return { positions, lenders, actions };
    },

    async signals() {
      const { price, calendar } = await settings();
      // One block for all of them, and its time.
      const block = await client.getBlock({ blockTag: 'latest' });
      const at = { blockNumber: block.number };
      const session = { address: calendar, abi: calendarAbi, ...at } as const;
      const [[cents, valid, confirmed, possiblyStale], open, preClose, strict] = await Promise.all([
        client.readContract({ address: price, abi: priceAbi, functionName: 'peek', ...at }),
        client.readContract({ ...session, functionName: 'isOpen' }),
        client.readContract({ ...session, functionName: 'inPreCloseWindow' }),
        client.readContract({ ...session, functionName: 'strictTargetActive' }),
      ]);
      return { cents, valid, confirmed, possiblyStale, open, preClose, strict, now: Number(block.timestamp) };
    },

    cooldown: async () => (await settings()).cooldown,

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
