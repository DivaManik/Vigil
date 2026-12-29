// The Chain the keeper uses, over viem.
import {
  ContractFunctionRevertedError,
  type Account,
  type BaseError,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { actionEvents, calendarAbi, ledgerAbi, priceAbi, userEvents, vaultAbi } from './abi.ts';
import type { Action, Address, Chain, Position } from './chain.ts';
import { freshReads } from './fresh.ts';
import { submit } from './submit.ts';

const RECEIPT_TIMEOUT_MS = 120_000;
/** Above the gas of one vault's five phases (10.3 million) with the ledger accrual. */
const TICK_GAS = 12_000_000n;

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
  const fresh = freshReads(client);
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
    // The block is named, so a revert is a real answer. Anything else may be a node that does not have the
    // block yet, and is asked again.
    let simulated;
    for (let attempt = 1; !simulated; attempt++) {
      try {
        simulated = await client.simulateContract({ ...call, account, blockNumber: await fresh.head() } as never);
      } catch (error) {
        const reverted = (error as Partial<BaseError>).walk?.((e) => e instanceof ContractFunctionRevertedError);
        if (reverted || attempt >= 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
    const { request } = simulated;
    const hash = await submit(() => wallet.writeContract(request as never));
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
    fresh.sawBlock(receipt.blockNumber);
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
            deposit: log.eventName === 'Deposited',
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
      const blockNumber = await fresh.head();
      const read = { address: vault, abi: vaultAbi, args: [user] } as const;
      const [phase, stale, runs] = await Promise.all([
        fresh.read<number>({ ...read, functionName: 'phaseOf' }, blockNumber),
        fresh.read<boolean>({ ...read, functionName: 'planStale' }, blockNumber),
        fresh.read<bigint>({ ...read, functionName: 'runCount' }, blockNumber),
      ]);
      return { phase, stale, runs };
    },

    tick: (step, user) => send({ address: vault, abi: vaultAbi, functionName: step, args: [user] }),

    async canPay() {
      const [balance, price] = await Promise.all([
        client.getBalance({ address: account.address }),
        client.getGasPrice(),
      ]);
      return balance >= TICK_GAS * price;
    },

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
