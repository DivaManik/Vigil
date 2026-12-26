// Sends each named step exactly once, also across crashes. A transaction is signed and written to the
// journal before it leaves; a later run finds its receipt, or sends the very same bytes again. The
// journal holds signed transactions and hashes, never a key.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { keccak256, type Address, type Hex, type LocalAccount, type PublicClient, type TransactionReceipt } from 'viem';

export interface Tx {
  to?: Address;
  data?: Hex;
  value?: bigint;
  /** Skips the estimate. */
  gas?: bigint;
}

interface Sent {
  hash: Hex;
  raw: Hex;
  nonce: number;
  gasPrice: string;
}

interface Journal {
  chainId: number;
  sender: Address;
  steps: Record<string, { sent: Sent[]; done?: Hex }>;
  notes: Record<string, unknown>;
}

export interface SenderOptions {
  publicClient: PublicClient;
  account: LocalAccount;
  journal: string;
  /** Tests replace it to break a run; `key` names the step. */
  broadcast?: (raw: Hex, key: string) => Promise<unknown>;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export interface Sender {
  account: LocalAccount;
  publicClient: PublicClient;
  send(key: string, build: () => Promise<Tx>): Promise<TransactionReceipt>;
  done(key: string): Promise<boolean>;
  /** Mined steps whose key starts with `prefix`, in the order first sent, across runs. */
  keys(prefix: string): Promise<string[]>;
  /** Number of steps sent and mined. */
  count(): Promise<number>;
  /** A value that must be the same on every run, such as a balance before the first transfer. */
  note<T>(key: string, make: () => Promise<T>): Promise<T>;
  peek<T>(key: string): Promise<T | undefined>;
}

export function createSender(options: SenderOptions): Sender {
  const { publicClient, account, journal: file, log = () => {} } = options;
  const timeoutMs = options.timeoutMs ?? 180_000;
  const broadcast =
    options.broadcast ?? ((raw: Hex) => publicClient.sendRawTransaction({ serializedTransaction: raw }));

  let journal: Journal | undefined;
  async function load(): Promise<Journal> {
    if (journal) return journal;
    const chainId = await publicClient.getChainId();
    if (!existsSync(file)) return (journal = { chainId, sender: account.address, steps: {}, notes: {} });
    const found = JSON.parse(readFileSync(file, 'utf8')) as Journal;
    if (found.chainId !== chainId || found.sender !== account.address) {
      throw new Error(`The journal ${file} belongs to chain ${found.chainId} and sender ${found.sender}.`);
    }
    // A local chain that was restarted has none of the recorded receipts; better to stop than to mix.
    const first = Object.values(found.steps).find((s) => s.done)?.done;
    if (first && !(await receiptOf(first))) {
      throw new Error(`The journal ${file} records a transaction this chain does not have.`);
    }
    return (journal = found);
  }

  function save(): void {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(journal, null, 2) + '\n');
    renameSync(`${file}.tmp`, file);
  }

  async function receiptOf(hash: Hex): Promise<TransactionReceipt | undefined> {
    try {
      return await publicClient.getTransactionReceipt({ hash });
    } catch (error) {
      if ((error as Error).name === 'TransactionReceiptNotFoundError') return undefined;
      throw error;
    }
  }

  async function firstReceipt(sent: Sent[]): Promise<TransactionReceipt | undefined> {
    for (const { hash } of sent) {
      const receipt = await receiptOf(hash);
      if (receipt) return receipt;
    }
    return undefined;
  }

  async function sign(tx: Tx, nonce: number, gasPrice: bigint): Promise<Sent> {
    const gas =
      tx.gas ?? ((await publicClient.estimateGas({ account, to: tx.to, data: tx.data, value: tx.value })) * 12n) / 10n;
    const raw = await account.signTransaction({
      chainId: journal!.chainId,
      type: 'legacy',
      to: tx.to,
      data: tx.data,
      value: tx.value ?? 0n,
      gas,
      gasPrice,
      nonce,
    });
    return { hash: keccak256(raw), raw, nonce, gasPrice: gasPrice.toString() };
  }

  async function push(key: string, sent: Sent): Promise<void> {
    try {
      await broadcast(sent.raw, key);
    } catch (error) {
      // The node may have taken it although the reply was lost or reports the revert: the receipt decides.
      if (await receiptOf(sent.hash)) return;
      // Re-sending what a node already has is not a failure.
      if (!/already known|already imported|nonce too low|nonce has already/i.test(String((error as Error).message))) {
        throw error;
      }
    }
  }

  async function wait(key: string, sent: Sent[]): Promise<TransactionReceipt> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const receipt = await firstReceipt(sent);
      if (receipt) return receipt;
      if (Date.now() > until) {
        throw new Error(
          `Step "${key}": ${sent.at(-1)!.hash} is not mined yet. Run again to keep waiting or re-price it.`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  function settle(key: string, receipt: TransactionReceipt): TransactionReceipt {
    const step = journal!.steps[key]!;
    if (receipt.status !== 'success') {
      delete journal!.steps[key];
      save();
      throw Object.assign(new Error(`Step "${key}" reverted: ${receipt.transactionHash}`), { receipt });
    }
    step.done = receipt.transactionHash;
    save();
    return receipt;
  }

  return {
    account,
    publicClient,

    async note<T>(key: string, make: () => Promise<T>): Promise<T> {
      const { notes } = await load();
      if (!(key in notes)) {
        notes[key] = await make();
        save();
      }
      return notes[key] as T;
    },

    async peek<T>(key: string): Promise<T | undefined> {
      return (await load()).notes[key] as T | undefined;
    },

    async done(key) {
      return !!(await load()).steps[key]?.done;
    },

    async keys(prefix) {
      return Object.entries((await load()).steps)
        .filter(([key, s]) => s.done && key.startsWith(prefix))
        .map(([key]) => key);
    },

    async count() {
      return Object.values((await load()).steps).filter((s) => s.done).length;
    },

    async send(key, build) {
      const { steps } = await load();
      const step = steps[key];
      if (step?.done) {
        const receipt = await receiptOf(step.done);
        if (!receipt) throw new Error(`Step "${key}" is recorded as done but this chain has no ${step.done}.`);
        return receipt;
      }
      if (step) {
        const found = await firstReceipt(step.sent);
        // A revert recorded here is retried by the next run, with a new transaction.
        if (found) return settle(key, found);
        const last = step.sent.at(-1)!;
        const mined = await publicClient.getTransactionCount({ address: account.address });
        if (mined > last.nonce) {
          // Look once more: it may have been mined between the two reads.
          const late = await firstReceipt(step.sent);
          if (late) return settle(key, late);
          log(`${key}: nonce ${last.nonce} was used by something else, signing again`);
          delete steps[key];
        } else {
          const price = await publicClient.getGasPrice();
          if (price > BigInt(last.gasPrice)) {
            // Same nonce, so only one of the two can ever be mined.
            const bumped = (BigInt(last.gasPrice) * 125n) / 100n;
            step.sent.push(await sign(await build(), last.nonce, price > bumped ? price : bumped));
            save();
          }
          await push(key, step.sent.at(-1)!);
          return settle(key, await wait(key, step.sent));
        }
      }
      const nonce = await publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' });
      const sent = await sign(await build(), nonce, await publicClient.getGasPrice());
      steps[key] = { sent: [sent] };
      save();
      log(`${key}: ${sent.hash}`);
      await push(key, sent);
      return settle(key, await wait(key, steps[key]!.sent));
    },
  };
}
