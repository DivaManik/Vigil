// The safety behaviour the M-13 story does not reach, on a deployed Vigil: what a pause stops and what it
// leaves open, and taking savings back. It uses the vault position the story left behind.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { BaseError, ContractFunctionRevertedError, encodeFunctionData, type Address } from 'viem';

import { createKit, DEMO_ABI, EXPLORER, type KitContext } from './story-kit.ts';

export interface SafetyContext extends KitContext {
  /** The deployment file of deploy/testnet.ts. */
  deployment: string;
  out?: string;
  chainId?: number;
}

const UNIT = 1_000_000n; // one cTSLAB share, or one cUSDC
/** Above every anchor the story can have left, so that the next tick locks profit. */
const LOCK_BPS = 15_000n;

export type Kit = ReturnType<typeof createKit>;

export interface Refusal {
  reason: string;
  reverted: string;
  gasUsed: string;
}

/**
 * Sends a call that must be refused and records why: the reason comes from simulating the same call,
 * the proof from the reverted transaction. The gas limit is explicit, or the estimate would stop it.
 */
export async function refused(
  kit: Kit,
  context: KitContext,
  key: string,
  functionName: 'borrow' | 'supply',
  amount: bigint,
): Promise<Refusal> {
  const { publicClient, account, fhe } = context;
  return kit.sender.note<Refusal>(`refused.${key}`, async () => {
    const input = await fhe.encrypt([{ type: 'uint64', value: amount }], kit.vault, account.address);
    const args = [input.handles[0]!, input.proof] as const;
    let reason = 'not refused';
    try {
      await publicClient.simulateContract({ address: kit.vault, abi: kit.vaultAbi, functionName, args, account });
    } catch (error) {
      const cause =
        error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : undefined;
      reason = (cause as ContractFunctionRevertedError | undefined)?.data?.errorName ?? 'unknown revert';
    }
    const gas = 2_000_000n;
    try {
      const data = encodeFunctionData({ abi: kit.vaultAbi, functionName, args });
      await kit.sendOnce(`${key}.${functionName}`, async () => ({ to: kit.vault, data, gas }));
    } catch (error) {
      const receipt = (error as { receipt?: { transactionHash: string; gasUsed: bigint } }).receipt;
      if (!receipt) throw error;
      // All the gas used up would be running out, not a refusal.
      if (receipt.gasUsed >= gas) throw new Error(`"${key}" ran out of gas.`, { cause: error });
      return { reason, reverted: `${EXPLORER}${receipt.transactionHash}`, gasUsed: String(receipt.gasUsed) };
    }
    return { reason, reverted: 'mined', gasUsed: '' };
  });
}

export async function runSafety(context: SafetyContext) {
  const { publicClient, log = () => {} } = context;
  const chainId = await publicClient.getChainId();
  if (chainId !== (context.chainId ?? 97)) throw new Error(`Chain 97 only; the RPC is chain ${chainId}.`);
  const deployment = JSON.parse(readFileSync(context.deployment, 'utf8'));
  if (deployment.chainId !== chainId) throw new Error('No deployment for this chain: run deploy/testnet.ts.');
  const { priceSource, calendar, moneyWrapper } = deployment.contracts as Record<string, Address>;
  const kit = createKit(context, deployment);
  const { sender, read, view, send, encrypted, position, moved, lent, ensureSession, ensurePrice, operator } = kit;
  const { tick, step, steps } = kit;
  const paused = () => view<boolean>('paused', []);
  const noted = async (key: string, value: () => Promise<bigint>) =>
    BigInt(await sender.note(key, async () => String(await value())));

  await step('pause', 'The owner pauses the vault', async () => {
    await ensureSession();
    await ensurePrice(10_000n);
    await operator(moneyWrapper!, 'operator');
    await send('pause', kit.vault, kit.vaultAbi, 'pause', []);
    const is = await paused();
    return { expected: { paused: true }, observed: { paused: is }, pass: is };
  });

  for (const [id, title, functionName] of [
    ['paused-borrow', 'While paused a borrow is refused', 'borrow'],
    ['paused-supply', 'While paused a supply is refused', 'supply'],
  ] as const) {
    await step(id, title, async () => {
      await ensureSession();
      const got = await refused(kit, context, id, functionName, UNIT);
      return {
        expected: { reason: 'ActionPaused' },
        observed: { ...got },
        pass: got.reason === 'ActionPaused' && got.reverted !== 'mined' && (await paused()),
      };
    });
  }

  await step(
    'paused-lock',
    'While paused the guardian still works: demo price +50%, a tick locks savings',
    async () => {
      await ensureSession();
      await ensurePrice(LOCK_BPS);
      const before = await noted('lock.savings', async () => (await position()).savings);
      await tick();
      const p = await position();
      return {
        expected: { action: 1 },
        observed: { action: p.action, savingsSharesBefore: before, savingsShares: p.savings },
        pass: p.action === 1n && p.savings > before,
      };
    },
  );

  await step('paused-repay', 'While paused half of the debt can be repaid', async () => {
    await ensurePrice(10_000n);
    const before = await noted('repay.debt', async () => (await position()).debt);
    const amount = before / 2n;
    await encrypted('repay', 'repay', 'uint64', [amount]);
    const got = await moved();
    const { debt } = await position();
    return {
      expected: { moved: amount },
      observed: { moved: got, debtBefore: before, debt },
      pass: got === amount && debt < before,
    };
  });

  await step('paused-withdraw-stock', 'While paused collateral can be taken back', async () => {
    const amount = UNIT / 10n;
    await ensurePrice(10_000n);
    const before = await noted('stock.before', async () => (await position()).stock);
    await encrypted('withdraw', 'withdrawStock', 'uint64', [amount]);
    const got = await moved();
    const { stock } = await position();
    return {
      expected: { moved: amount, stock: before - amount },
      observed: { moved: got, stock },
      pass: got === amount && stock === before - amount,
    };
  });

  await step('paused-withdraw-supply', 'While paused a lender can withdraw', async () => {
    const amount = 10n * UNIT;
    const before = await noted('supply.before', lent);
    await encrypted('withdraw', 'withdrawSupply', 'uint64', [amount]);
    const got = await moved();
    const after = await lent();
    return {
      expected: { moved: amount },
      observed: { moved: got, lenderBalanceBefore: before, lenderBalance: after },
      pass: got === amount && after < before,
    };
  });

  await step('paused-withdraw-savings', 'While paused savings can be taken back: 1 cUSDC of them', async () => {
    await ensurePrice(10_000n);
    const before = await noted('savings.before', async () => (await position()).savings);
    await encrypted('withdraw', 'withdrawSavings', 'uint64', [UNIT]);
    const got = await moved();
    const { savings } = await position();
    return {
      expected: { moved: UNIT },
      observed: { moved: got, savingsSharesBefore: before, savingsShares: savings },
      pass: got === UNIT && savings < before,
    };
  });

  await step('unpause', 'The owner unpauses, and borrowing works again', async () => {
    await send('unpause', kit.vault, kit.vaultAbi, 'unpause', []);
    await ensureSession();
    await ensurePrice(10_000n);
    await encrypted('borrow', 'borrow', 'uint64', [UNIT]);
    const got = await moved();
    const is = await paused();
    return {
      expected: { paused: false, received: UNIT },
      observed: { paused: is, received: got },
      pass: !is && got === UNIT,
    };
  });

  await step('withdraw-savings', 'Asking for more than the savings returns exactly all of them', async () => {
    await ensurePrice(10_000n);
    await encrypted('withdraw', 'withdrawSavings', 'uint64', [1_000_000n * UNIT]);
    const got = await moved();
    const { savings } = await position();
    return {
      expected: { movedMoreThan: 0, savingsShares: 0 },
      observed: { moved: got, savingsShares: savings },
      pass: got > 0n && savings === 0n,
    };
  });

  await step('demo-off', 'The demo price and the forced session are switched off', async () => {
    await send('price', priceSource!, DEMO_ABI, 'endScenario', []);
    await send('session', calendar!, DEMO_ABI, 'endScenario', []);
    const [multiplier] = await read<readonly [bigint, bigint]>(priceSource!, DEMO_ABI, 'activeOverride');
    const [mode] = await read<readonly [number, bigint]>(calendar!, DEMO_ABI, 'forcedSession');
    const is = await paused();
    return {
      expected: { multiplierBps: 10_000, forcedSession: 0, paused: false },
      observed: { multiplierBps: multiplier, forcedSession: mode, paused: is },
      pass: multiplier === 10_000n && Number(mode) === 0 && !is,
    };
  });

  const evidence = {
    ids: ['M-14'],
    generatedAt: new Date().toISOString(),
    script: 'scripts/safety-run.ts',
    chainId,
    note: 'All tokens, the T-bill ledger and the buyer are mocks. Price changes and the open session are demo overrides. One wallet is owner, borrower, lender and keeper. cTSLAB in 1e-6 shares, cUSDC in micro units.',
    contracts: { vault: kit.vault },
    steps,
    passed: steps.every((s) => s.pass),
  };
  if (context.out) {
    mkdirSync(path.dirname(context.out), { recursive: true });
    writeFileSync(context.out, JSON.stringify(evidence, null, 2) + '\n');
    log(`written ${context.out}`);
  }
  return evidence;
}
