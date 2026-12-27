// The M-13 story on a deployed Vigil: one wallet plays borrower, lender, keeper and demo operator, and a
// throwaway key with no funds plays the stranger. Each step is sent once (deploy/lib/send.ts), and its
// record holds only what the chain and a decryption really answered.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { encodeFunctionData, parseAbi, type Abi, type Address, type Hex, type LocalAccount } from 'viem';

import type { Chain, Position, Step } from '../keeper/src/chain.ts';
import { freshReads } from '../keeper/src/fresh.ts';
import { tickPosition } from '../keeper/src/tick.ts';
import { artifact } from '../deploy/lib/artifacts.ts';
import { SEEDS } from '../deploy/lib/seeds.ts';
import { createSender, type SenderOptions } from '../deploy/lib/send.ts';
import type { Fhe } from '../deploy/lib/fhe.ts';
import { TOKEN_ABI, WRAPPER_ABI } from '../deploy/testnet-core.ts';
import { keeperFundEstimate } from '../sim/src/pool.ts';
import { keepKeeperRun } from './keeper-run-core.ts';

export interface StoryContext extends Omit<SenderOptions, 'journal'> {
  journal: string;
  fhe: Fhe;
  /** The deployment file of deploy/testnet.ts. */
  deployment: string;
  /** Zama's access list on this chain, asked whether the stranger may read. */
  acl: Address;
  stranger: LocalAccount;
  out?: string;
  chainId?: number;
}

export interface StoryStep {
  id: string;
  title: string;
  transactions: { call: string; hash: Hex; url: string; gasUsed: string }[];
  expected: Record<string, string>;
  observed: Record<string, string>;
  pass: boolean;
}

const HCU_NOTE =
  'Every transaction listed was mined successfully, so each stayed within the HCU limits of chain 97 (20,000,000 per transaction and 5,000,000 of depth, read in live-gates.json). The chain does not report the HCU a transaction used.';
const ACL_ABI = parseAbi(['function isAllowed(bytes32,address) view returns (bool)']);
const DEMO_ABI = parseAbi([
  'function setPriceOverride(uint256)',
  'function activeOverride() view returns (uint256 multiplierBps, uint64 expiry)',
  'function peek() view returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale)',
  'function forceSession(uint8 mode)',
  'function forcedSession() view returns (uint8 mode, uint64 expiry)',
]);
const EXPLORER = 'https://testnet.bscscan.com/tx/';
const SHARE = 1_000_000n; // cTSLAB units per share
const SHARES = 10n * SHARE;
const SUPPLY = 1_000n * 1_000_000n;
const WITHDRAW = 500n * 1_000_000n;
/** Choices: lock when the price is 10% above the anchor, lock 50% of the gain, "Balanced". */
const CHOICES = [0n, 2n, 0n];
/** Position of the vault's "open" forced session. */
const SESSION_OPEN = 1;

export async function runStory(context: StoryContext) {
  const { publicClient, account, fhe, log = () => {} } = context;
  const chainId = await publicClient.getChainId();
  if (chainId !== (context.chainId ?? 97)) {
    throw new Error(`The evidence run is for chain 97 only; the RPC is chain ${chainId}.`);
  }
  const deployment = JSON.parse(readFileSync(context.deployment, 'utf8'));
  const vault = deployment.vault as Address;
  if (!vault || deployment.chainId !== chainId) throw new Error('No deployment for this chain: run deploy/testnet.ts.');
  const { calendar, priceSource, stockWrapper, moneyWrapper, stockToken, moneyToken } = deployment.contracts;
  const sender = createSender(context);
  const me = account.address;
  const vaultAbi = artifact('contracts/VigilVault.sol').abi;

  const fresh = freshReads(publicClient);
  /** Never from a block older than our last transaction. */
  const read = <T>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
    fresh.read<T>({ address, abi, functionName, args });
  /** Sends a step, or finds it sent, and remembers its block. */
  const sendOnce = async (key: string, build: Parameters<typeof sender.send>[1]) => {
    // The gas estimate may reach a node that is behind and see the call refused. Nothing is journalled
    // then, so asking again is safe. A transaction that was mined and reverted is never repeated here.
    let receipt;
    for (let attempt = 1; !receipt; attempt++) {
      try {
        receipt = await sender.send(key, build);
      } catch (error) {
        if ((error as { receipt?: unknown }).receipt || attempt >= 6) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
    fresh.sawBlock(receipt.blockNumber);
    return receipt;
  };
  const view = <T>(functionName: string, args: unknown[] = [me]) => read<T>(vault, vaultAbi, functionName, args);
  const now = async () => Number((await publicClient.getBlock()).timestamp);

  /**
   * The step that is running. Every key it sends starts with its id, so that its record also lists what
   * was sent by an earlier run that stopped halfway.
   */
  let current = 'setup';
  const send = (key: string, to: Address, abi: Abi, functionName: string, args: unknown[]) =>
    sendOnce(`${current}.${key}`, async () => ({ to, data: encodeFunctionData({ abi, functionName, args }) }));
  const encrypted = (key: string, functionName: string, types: 'uint8' | 'uint64', values: bigint[]) => {
    return sendOnce(`${current}.${key}`, async () => {
      const input = await fhe.encrypt(
        values.map((value) => ({ type: types, value })),
        vault,
        me,
      );
      return {
        to: vault,
        data: encodeFunctionData({ abi: vaultAbi, functionName, args: [...input.handles, input.proof] }),
      };
    });
  };

  const decrypt = async (handle: Hex, contract: Address = vault) =>
    (await fhe.decrypt([handle], contract, account))[0]!;
  const position = async () => {
    const p = await view<{ stock: Hex; debt: Hex; savingsShares: Hex; lastAction: Hex }>('positionOf');
    const [stock, debt, savings, action] = await fhe.decrypt(
      [p.stock, p.debt, p.savingsShares, p.lastAction],
      vault,
      account,
    );
    return { stock: stock!, debt: debt!, savings: savings!, action: action!, debtHandle: p.debt };
  };
  const moved = async () => decrypt(await view<Hex>('lastMoved'));
  const lent = async () => decrypt(await view<Hex>('lenderOf'));
  const balance = async (token: Address) =>
    decrypt(await read<Hex>(token, WRAPPER_ABI, 'confidentialBalanceOf', [me]), token);

  /** Demo controls expire after an hour, so each step asks the contracts and renews what it needs. */
  async function ensureSession() {
    const [mode, expiry] = await read<readonly [number, bigint]>(calendar, DEMO_ABI, 'forcedSession');
    if (mode === SESSION_OPEN && Number(expiry) - (await now()) > 600) return;
    await send(`session:${await now()}`, calendar, DEMO_ABI, 'forceSession', [SESSION_OPEN]);
  }
  async function ensurePrice(bps: bigint) {
    const [multiplier, expiry] = await read<readonly [bigint, bigint]>(priceSource, DEMO_ABI, 'activeOverride');
    const left = Number(expiry) - (await now());
    if (multiplier === bps && (bps === 10_000n || left > 600)) return;
    await send(`price:${bps}:${await now()}`, priceSource, DEMO_ABI, 'setPriceOverride', [bps]);
  }
  async function operator(token: Address, label: string) {
    if (await read<boolean>(token, WRAPPER_ABI, 'isOperator', [me, vault])) return;
    const until = (await now()) + 7 * 86_400;
    await send(`${label}:${until}`, token, WRAPPER_ABI, 'setOperator', [vault, until]);
  }

  /** One full tick, the keeper's own code, resumed wherever a failed run left it. */
  async function tick() {
    const key = current;
    const startRuns = BigInt(await sender.note(`${key}.runs`, async () => String(await view<bigint>('runCount'))));
    const chain = {
      async position(): Promise<Position> {
        return {
          phase: Number(await view<number>('phaseOf')),
          stale: await view<boolean>('planStale'),
          runs: await view<bigint>('runCount'),
        };
      },
      async tick(step: Step) {
        let n = 1;
        while (await sender.done(`${key}.${step}#${n}`)) n++;
        await send(`${step}#${n}`, vault, vaultAbi, step, [me]);
      },
    } as unknown as Chain;
    if ((await view<bigint>('runCount')) === startRuns) {
      const outcome = await tickPosition(chain, me, () => false);
      if (outcome !== 'completed') throw new Error(`The tick "${key}" ended as ${outcome}.`);
    }
  }

  const steps: StoryStep[] = [];
  async function step(
    id: string,
    title: string,
    run: () => Promise<{ expected: Record<string, unknown>; observed: Record<string, unknown>; pass: boolean }>,
  ) {
    const record = await sender.note<StoryStep>(`step.${id}`, async () => {
      current = id;
      const result = await run();
      const transactions = [];
      for (const key of await sender.keys(`${id}.`)) {
        const receipt = await sendOnce(key, async () => ({}));
        const hash = receipt.transactionHash;
        const call = key.slice(id.length + 1).split(/[:#]/)[0]!;
        transactions.push({ call, hash, url: `${EXPLORER}${hash}`, gasUsed: String(receipt.gasUsed) });
      }
      const text = (o: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
      return {
        id,
        title,
        transactions,
        expected: text(result.expected),
        observed: text(result.observed),
        pass: result.pass,
      };
    });
    log(`${record.pass ? 'ok  ' : 'FAIL'} ${title}`);
    steps.push(record);
  }

  // The price the amounts are sized from, read once with no override in force.
  const priceCents = BigInt(
    await sender.note('priceCents', async () => {
      await ensurePrice(10_000n);
      const quote = await read<readonly [bigint, boolean]>(priceSource, DEMO_ABI, 'peek');
      if (!quote[1]) throw new Error('The price source has no usable price.');
      return String(quote[0]);
    }),
  );
  const usd = (shares: bigint) => (shares * priceCents) / 100n; // micro-USD
  const borrowed = (usd(SHARES) * 40n) / 100n;

  await step('wrap', 'Wrap 10 TSLAB into confidential cTSLAB', async () => {
    const before = BigInt(await sender.note('wrap.before', async () => String(await balance(stockWrapper))));
    const amount = 10n * 10n ** 18n;
    await send('faucet', stockToken, TOKEN_ABI, 'faucet', [amount]);
    await send('approve', stockToken, TOKEN_ABI, 'approve', [stockWrapper, amount]);
    await send('wrap', stockWrapper, WRAPPER_ABI, 'wrap', [me, amount]);
    await operator(stockWrapper, 'operator');
    await operator(moneyWrapper, 'operatorMoney');
    const gained = (await balance(stockWrapper)) - before;
    return { expected: { cTSLAB: SHARES }, observed: { cTSLAB: gained }, pass: gained === SHARES };
  });

  await step('deposit', 'Open a vault with encrypted choices and deposit the 10 cTSLAB', async () => {
    await encrypted('open', 'openVault', 'uint8', CHOICES);
    await encrypted('deposit', 'deposit', 'uint64', [SHARES]);
    const p = await position();
    return { expected: { stock: SHARES }, observed: { stock: p.stock }, pass: p.stock === SHARES };
  });

  await step('borrow', 'Borrow 40% of the collateral value', async () => {
    await ensureSession();
    await ensurePrice(10_000n);
    await encrypted('borrow', 'borrow', 'uint64', [borrowed]);
    const got = await moved();
    return { expected: { received: borrowed }, observed: { received: got }, pass: got === borrowed };
  });

  await step('refused', 'A borrow over the limit is refused quietly: it is mined and moves nothing', async () => {
    await ensureSession();
    await encrypted('borrow', 'borrow', 'uint64', [borrowed / 4n]);
    const got = await moved();
    const { debt } = await position();
    return {
      expected: { received: 0, debt: borrowed },
      observed: { received: got, debt },
      // Interest of the seconds in between may be added.
      pass: got === 0n && debt >= borrowed && debt < borrowed + SHARE,
    };
  });

  await step('price-up', 'Demo price +15%: the guardian locks part of the gain as savings', async () => {
    await ensureSession();
    await ensurePrice(11_500n);
    await tick();
    const p = await position();
    return {
      expected: { action: 1 },
      observed: { action: p.action, stock: p.stock, savingsShares: p.savings },
      pass: p.action === 1n && p.savings > 0n && p.stock < SHARES,
    };
  });

  await step('price-down', 'Demo price -15%: the debt is paid down from savings, no stock sold', async () => {
    await ensureSession();
    await ensurePrice(8_500n);
    const before = await position();
    await tick();
    const p = await position();
    return {
      expected: { action: 2, stock: before.stock },
      observed: { action: p.action, stock: p.stock, debtBefore: before.debt, debt: p.debt },
      pass: p.action === 2n && p.stock === before.stock && p.debt < before.debt,
    };
  });

  await step('sale', 'Demo price -32%: at most 5% of the stock is sold to repay debt', async () => {
    await ensureSession();
    await ensurePrice(6_800n);
    const before = await position();
    await tick();
    const p = await position();
    const sold = before.stock - p.stock;
    return {
      expected: { action: 4, soldAtMost: (before.stock * 5n) / 100n },
      observed: { action: p.action, sold, debtBefore: before.debt, debt: p.debt },
      pass: p.action === 4n && sold > 0n && sold <= (before.stock * 5n) / 100n && p.debt < before.debt,
    };
  });

  await step(
    'emergency',
    'Borrow up to the limit at the real price, then demo price -50%: the emergency sale restores the target',
    async () => {
      await ensureSession();
      await ensurePrice(10_000n);
      const at = await position();
      // The limit of a "Balanced" position is stock value x 0.7 / 1.7; one dollar is left for interest.
      const extra = BigInt(
        await sender.note('emergency.extra', async () => String((usd(at.stock) * 7n) / 17n - at.debt - SHARE)),
      );
      await encrypted('borrow', 'borrow', 'uint64', [extra]);
      await ensurePrice(5_000n);
      const before = await position();
      await tick();
      const p = await position();
      const sold = before.stock - p.stock;
      await ensurePrice(10_000n);
      return {
        expected: { action: 5, moreThan: (before.stock * 5n) / 100n },
        observed: { action: p.action, sold, debtBefore: before.debt, debt: p.debt },
        pass: p.action === 5n && sold > (before.stock * 5n) / 100n && p.debt < before.debt,
      };
    },
  );

  await step('repay', 'Repay a quarter of the debt with the borrowed cUSDC', async () => {
    const before = BigInt(await sender.note('repay.before', async () => String((await position()).debt)));
    const amount = before / 4n;
    await operator(moneyWrapper, 'operator');
    await encrypted('repay', 'repay', 'uint64', [amount]);
    const got = await moved();
    const { debt } = await position();
    return {
      expected: { moved: amount, debtAtMost: before - amount + SHARE },
      observed: { moved: got, debtBefore: before, debt },
      // Interest of the seconds in between may be added.
      pass: got === amount && debt >= before - amount && debt < before - amount + SHARE,
    };
  });

  await step('withdraw-stock', 'Take 0.5 cTSLAB of collateral back, which the target health still allows', async () => {
    const amount = SHARE / 2n;
    const before = BigInt(await sender.note('withdrawStock.before', async () => String((await position()).stock)));
    await ensurePrice(10_000n);
    await encrypted('withdraw', 'withdrawStock', 'uint64', [amount]);
    const got = await moved();
    const { stock } = await position();
    return {
      expected: { moved: amount, stock: before - amount },
      observed: { moved: got, stock },
      pass: got === amount && stock === before - amount,
    };
  });

  await step('lend', 'Lend 1,000 cUSDC to the pool', async () => {
    const before = BigInt(await sender.note('lend.before', async () => String(await lent())));
    await send('mint', moneyToken, TOKEN_ABI, 'mint', [me, SUPPLY]);
    await send('approve', moneyToken, TOKEN_ABI, 'approve', [moneyWrapper, SUPPLY]);
    await send('wrap', moneyWrapper, WRAPPER_ABI, 'wrap', [me, SUPPLY]);
    await operator(moneyWrapper, 'operator');
    await encrypted('supply', 'supply', 'uint64', [SUPPLY]);
    const got = await moved();
    const gained = (await lent()) - before;
    return {
      expected: { moved: SUPPLY },
      observed: { moved: got, lenderBalanceRose: gained },
      pass: got === SUPPLY && gained >= SUPPLY,
    };
  });

  await step('withdraw', 'Withdraw 500 cUSDC of it', async () => {
    await encrypted('withdraw', 'withdrawSupply', 'uint64', [WITHDRAW]);
    const got = await moved();
    return { expected: { moved: WITHDRAW }, observed: { moved: got }, pass: got === WITHDRAW };
  });

  await step('stranger', 'A stranger cannot read the debt (no transaction: decryption is off chain)', async () => {
    const { debtHandle, debt } = await position();
    const allowed = await read<boolean>(context.acl, ACL_ABI, 'isAllowed', [debtHandle, context.stranger.address]);
    let answer = 'decrypted';
    try {
      await fhe.decrypt([debtHandle], vault, context.stranger);
    } catch (error) {
      answer = `refused: ${String((error as Error).message)
        .split('\n')[0]!
        .slice(0, 200)}`;
    }
    return {
      expected: { owner: 'can read', stranger: 'refused', strangerAllowedOnChain: false },
      observed: { owner: `read ${debt}`, stranger: answer, strangerAllowedOnChain: allowed },
      // The owner read the same value just above, so the refusal is not an outage.
      pass: !allowed && answer.startsWith('refused'),
    };
  });

  // D28: nobody can decrypt keeperFund, so this is arithmetic on public counts, and says so.
  const paidRuns = await view<bigint>('runCount');
  const paidRunsPerDay = 250n;
  const estimate = keeperFundEstimate(SEEDS.keeper, paidRuns, paidRunsPerDay, BigInt(await now()));
  const evidence = {
    ids: ['M-13'],
    generatedAt: new Date().toISOString(),
    script: 'scripts/evidence.ts',
    chainId,
    note: 'All tokens, the T-bill ledger and the buyer are mocks. Price changes and the open session are demo overrides. One wallet plays borrower, lender, keeper and demo operator. Amounts are its own test values, decrypted by it: cTSLAB in 1e-6 shares, cUSDC in micro units.',
    contracts: { vault, ...deployment.contracts },
    priceAtStartCents: Number(priceCents),
    hcu: HCU_NOTE,
    steps,
    keeperFundEstimate: {
      label: 'demo seed',
      isEstimate: true,
      seed: String(SEEDS.keeper),
      paidRuns: String(paidRuns),
      paidRunsPerDay: String(paidRunsPerDay),
      remaining: String(estimate.remaining),
      runOutAt: new Date(Number(estimate.runOutAt) * 1000).toISOString(),
      method:
        'Seed minus 0.02 cUSDC per completed run of this script; the 5% income is ignored, and runs of other vaults are not counted.',
    },
    passed: steps.every((s) => s.pass),
  };
  if (context.out) {
    mkdirSync(path.dirname(context.out), { recursive: true });
    writeFileSync(context.out, JSON.stringify(keepKeeperRun(context.out, evidence), null, 2) + '\n');
    log(`written ${context.out}`);
  }
  return evidence;
}
