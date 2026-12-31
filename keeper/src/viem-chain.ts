// The Chain the keeper uses, over viem.
import {
  ContractFunctionRevertedError,
  getAddress,
  type Account,
  type BaseError,
  type PublicClient,
  type WalletClient,
} from 'viem';
import {
  actionEvents,
  calendarAbi,
  ledgerAbi,
  oracleAbi,
  priceAbi,
  switchEvents,
  tickedEvent,
  userEvents,
  vaultAbi,
} from './abi.ts';
import type { Signals } from './schedule.ts';
import type { Kind } from './safe.ts';
import type { Action, Address, Chain, Position, Switch } from './chain.ts';
import { freshReads } from './fresh.ts';
import { submit } from './submit.ts';

const RECEIPT_TIMEOUT_MS = 120_000;
/** Above the gas of one vault's five phases (10.3 million) with the ledger accrual. */
const TICK_GAS = 12_000_000n;

const KINDS: Record<string, Kind> = {
  ChoicesUpdated: 'choices',
  Deposited: 'deposit',
  Borrowed: 'borrow',
  Repaid: 'repay',
  Withdrawn: 'withdraw',
  SavingsWithdrawn: 'savings',
  Ticked: 'ticked',
};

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

  let feed: Promise<{ oracle: Address; asset: Address }> | undefined;
  /** The price without a test scale: the source's own oracle. `confirmed` and the stale flag are already real. */
  async function oraclePrice(source: Address, blockNumber: bigint): Promise<Pick<Signals, 'cents' | 'valid'>> {
    feed ??= Promise.all([
      client.readContract({ address: source, abi: priceAbi, functionName: 'oracle' }),
      client.readContract({ address: source, abi: priceAbi, functionName: 'asset' }),
    ])
      .then(([oracle, asset]) => ({ oracle, asset }))
      .catch((error: unknown) => {
        feed = undefined;
        throw error;
      });
    const { oracle, asset } = await feed;
    try {
      const raw = await client.readContract({
        address: oracle,
        abi: oracleAbi,
        functionName: 'getPrice',
        args: [asset],
        blockNumber,
      });
      const cents = raw / 10n ** 16n;
      return cents > 0n && cents <= 10_000_000n ? { cents, valid: true } : { cents: 0n, valid: false };
    } catch (error) {
      const reverted = (error as Partial<BaseError>).walk?.((e) => e instanceof ContractFunctionRevertedError);
      if (!reverted) throw error;
      return { cents: 0n, valid: false };
    }
  }

  /** The last strict flag seen with no forced session; unknown is taken as strict. */
  let realStrict = true;
  /**
   * The session under a forced one. The calendar gives only the real close, so the strict target is taken as it
   * was before the switch, and as on in the last four hours of any session.
   */
  async function realSession(calendar: Address, blockNumber: bigint, now: number) {
    const close = Number(
      await client.readContract({
        address: calendar,
        abi: calendarAbi,
        functionName: 'currentSessionClose',
        blockNumber,
      }),
    );
    const open = close !== 0;
    const strict = realStrict || (open && close - now <= 4 * 3_600);
    return { open, strict, preClose: open && (strict || close - now <= 3_600) };
  }

  /** Simulates first, so that a refused call costs nothing, then sends and waits for the result. */
  async function send(call: {
    address: Address;
    abi: typeof vaultAbi | typeof ledgerAbi | typeof priceAbi;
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
      const { price, calendar } = await settings();
      const logs = await client.getLogs({
        address: [...new Set([vault, price, calendar])],
        events: [...userEvents, ...actionEvents, tickedEvent, ...switchEvents],
        fromBlock: from,
        toBlock: to,
        strict: true,
      });
      const positions: Address[] = [];
      const lenders: Address[] = [];
      const actions: Action[] = [];
      const switches: Switch[] = [];
      for (const log of logs) {
        const id = `${log.blockHash}:${log.logIndex}`;
        if (log.eventName === 'DemoOverride' || log.eventName === 'Paused' || log.eventName === 'Unpaused') {
          const test = log.eventName === 'DemoOverride';
          // The sender is public. Without it every active owner is taken to be testing. A transaction names its
          // sender in lower case and the events in mixed case: one spelling everywhere, as the events have it.
          const by = test
            ? await client.getTransaction({ hash: log.transactionHash }).then(
                (tx) => getAddress(tx.from),
                () => undefined,
              )
            : undefined;
          switches.push({ id, block: log.blockNumber, test, by });
        } else if (log.address.toLowerCase() !== vault.toLowerCase()) continue;
        else if (log.eventName === 'VaultOpened') positions.push(log.args.user);
        else if (log.eventName === 'Supplied') lenders.push(log.args.lender);
        else actions.push({ id, block: log.blockNumber, user: log.args.user, kind: KINDS[log.eventName] });
      }
      return { positions, lenders, actions, switches };
    },

    async signals() {
      const { price, calendar } = await settings();
      // One block for all of them, and its time.
      const block = await client.getBlock({ blockTag: 'latest' });
      const at = { blockNumber: block.number };
      const session = { address: calendar, abi: calendarAbi, ...at } as const;
      const [[cents, valid, confirmed, possiblyStale], open, preClose, strict, [, scaledUntil], [, forcedUntil]] =
        await Promise.all([
          client.readContract({ address: price, abi: priceAbi, functionName: 'peek', ...at }),
          client.readContract({ ...session, functionName: 'isOpen' }),
          client.readContract({ ...session, functionName: 'inPreCloseWindow' }),
          client.readContract({ ...session, functionName: 'strictTargetActive' }),
          client.readContract({ address: price, abi: priceAbi, functionName: 'activeOverride', ...at }),
          client.readContract({ ...session, functionName: 'forcedSession' }),
        ]);
      const now = Number(block.timestamp);
      const seen = { cents, valid, confirmed, possiblyStale, open, preClose, strict };
      if (forcedUntil === 0n) realStrict = strict;
      if (scaledUntil === 0n && forcedUntil === 0n) return { ...seen, now };
      const real: Signals = { ...seen, ...(await oraclePrice(price, block.number)) };
      if (forcedUntil !== 0n) Object.assign(real, await realSession(calendar, block.number, now));
      return { ...seen, now, real };
    },

    cooldown: async () => (await settings()).cooldown,

    async position(user): Promise<Position> {
      // One block for all three, so that they describe the same state.
      const blockNumber = await fresh.head();
      const read = { address: vault, abi: vaultAbi, args: [user] } as const;
      const [phase, stale, runs, startedAt] = await Promise.all([
        fresh.read<number>({ ...read, functionName: 'phaseOf' }, blockNumber),
        fresh.read<boolean>({ ...read, functionName: 'planStale' }, blockNumber),
        fresh.read<bigint>({ ...read, functionName: 'runCount' }, blockNumber),
        fresh.read<bigint>({ ...read, functionName: 'planStartedAt' }, blockNumber),
      ]);
      return { phase, stale, runs, startedAt: phase ? Number(startedAt) : 0 };
    },

    async priceAt(block) {
      const { price } = await settings();
      // The block before too: a post in the event's own block may have landed after the event.
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const read = { address: price, abi: priceAbi, functionName: 'peek' } as const;
          const found = await Promise.all(
            [block - 1n, block].map((blockNumber) => client.readContract({ ...read, blockNumber })),
          );
          const cents = found.filter(([, valid]) => valid).map(([value]) => Number(value));
          return cents.length ? { low: Math.min(...cents), high: Math.max(...cents) } : null;
        } catch {
          // Public nodes keep the state of about the last hour only.
        }
      }
      return null;
    },

    tick: (step, user) => send({ address: vault, abi: vaultAbi, functionName: step, args: [user] }),

    async canPay(keep = 0n) {
      const [balance, price] = await Promise.all([
        client.getBalance({ address: account.address }),
        client.getGasPrice(),
      ]);
      return balance >= TICK_GAS * price + keep;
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
    readPrice: async () => send({ address: (await settings()).price, abi: priceAbi, functionName: 'read' }),
  };
}
