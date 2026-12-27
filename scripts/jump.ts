// The price jump guard. The deployed price source reads the Venus testnet oracle, which we cannot move,
// so this deploys a second, throwaway Vigil whose price source reads a mock oracle, and moves that. The
// recorded deployment is not touched.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { encodeDeployData, encodeFunctionData, getAddress, parseAbi, type Address } from 'viem';

import { artifact } from '../deploy/lib/artifacts.ts';
import { createSender } from '../deploy/lib/send.ts';
import { deployVigil, EXTERNAL, PARAMS, TOKEN_ABI, WRAPPER_ABI } from '../deploy/testnet-core.ts';
import { refused } from './safety.ts';
import { createKit, DEMO_ABI, EXPLORER, type KitContext } from './story-kit.ts';

export interface JumpContext extends Omit<KitContext, 'journal'> {
  /** Journals and the throwaway deployment file go here (git-ignored). */
  stateDir: string;
  out?: string;
  chainId?: number;
  moneyToken?: Address;
  /** Waits until chain time has passed `timestamp`; a test on a fork moves the clock instead. */
  waitUntil?: (timestamp: number) => Promise<void>;
}

const UNIT = 1_000_000n;
const SHARES = 2n * UNIT;
const ORACLE_ABI = parseAbi([
  'function setPrice(uint256)',
  'function getPrice(address) view returns (uint256)',
  'function referencePrice() view returns (uint256)',
  'function jumpSince() view returns (uint256)',
]);

export async function runJump(context: JumpContext) {
  const { publicClient, account, log = () => {} } = context;
  const chainId = await publicClient.getChainId();
  if (chainId !== (context.chainId ?? 97)) throw new Error(`Chain 97 only; the RPC is chain ${chainId}.`);
  const me = account.address;
  const file = (name: string) => path.join(context.stateDir, name);

  const setup = createSender({ ...context, journal: file('jump-oracle.json') });
  const mock = artifact('test/plain/Mocks.sol', 'MockResilientOracle');
  const deployed = await setup.send('oracle', async () => ({
    data: encodeDeployData({ abi: mock.abi, bytecode: mock.bytecode }),
  }));
  const oracle = getAddress(deployed.contractAddress!);
  const real = BigInt(
    await setup.note('price', async () =>
      String(
        await publicClient.readContract({
          address: EXTERNAL.oracle,
          abi: ORACLE_ABI,
          functionName: 'getPrice',
          args: [EXTERNAL.tslab],
        }),
      ),
    ),
  );
  await setup.send('setPrice', async () => ({
    to: oracle,
    data: encodeFunctionData({ abi: ORACLE_ABI, functionName: 'setPrice', args: [real] }),
  }));

  const out = file('jump-deployment.json');
  const made = await deployVigil({
    ...context,
    journal: file('jump-deploy.json'),
    out,
    oracle,
    moneyToken: context.moneyToken,
  });
  if (made.checks.some((c) => !c.pass)) throw new Error('The throwaway deployment did not read back.');
  const deployment = JSON.parse(readFileSync(out, 'utf8'));
  const { priceSource, stockWrapper, moneyWrapper, stockToken } = deployment.contracts as Record<string, Address>;
  const kitContext = { ...context, journal: file('jump.json') };
  const kit = createKit(kitContext, deployment);
  const { sender, read, view, send, encrypted, position, moved, ensureSession, operator, tick, step, steps } = kit;

  const priceCents = real / 10n ** 16n;
  const value = (SHARES * priceCents) / 100n; // micro-USD
  const borrowed = (value * 40n) / 100n;
  const low = (real * 6n) / 10n;
  const peek = () => read<readonly [bigint, boolean, boolean, boolean]>(priceSource!, DEMO_ABI, 'peek');
  const jumpSince = () => read<bigint>(priceSource!, ORACLE_ABI, 'jumpSince');

  await step('jump-position', 'Throwaway vault: deposit 2 cTSLAB and borrow 40% of their value', async () => {
    const amount = 2n * 10n ** 18n;
    await send('faucet', stockToken!, TOKEN_ABI, 'faucet', [amount]);
    await send('approve', stockToken!, TOKEN_ABI, 'approve', [stockWrapper, amount]);
    await send('wrap', stockWrapper!, WRAPPER_ABI, 'wrap', [me, amount]);
    await operator(stockWrapper!, 'operator');
    await operator(moneyWrapper!, 'operatorMoney');
    await encrypted('open', 'openVault', 'uint8', [0n, 2n, 0n]);
    await encrypted('deposit', 'deposit', 'uint64', [SHARES]);
    await ensureSession();
    await encrypted('borrow', 'borrow', 'uint64', [borrowed]);
    const got = await moved();
    return { expected: { received: borrowed }, observed: { received: got }, pass: got === borrowed };
  });

  await step('jump', 'The mock oracle falls 40% at once: the price is not confirmed', async () => {
    await send('setPrice', oracle, ORACLE_ABI, 'setPrice', [low]);
    // A reverted call records nothing, so the wait is started by a read of its own.
    await send('read', priceSource!, DEMO_ABI, 'read', []);
    const [cents, valid, confirmed] = await peek();
    const since = await jumpSince();
    return {
      expected: { valid: true, confirmed: false },
      observed: { priceCents: cents, valid, confirmed, jumpSince: since },
      pass: valid && !confirmed && since > 0n,
    };
  });

  await step('jump-borrow', 'Until it is confirmed a borrow is refused', async () => {
    await ensureSession();
    const got = await refused(kit, kitContext, 'jump-borrow', 'borrow', UNIT);
    return {
      expected: { reason: 'PriceNotUsable' },
      observed: { ...got },
      pass: got.reason === 'PriceNotUsable' && got.reverted !== 'mined',
    };
  });

  await step('jump-withdraw', 'Until it is confirmed no collateral leaves a vault with debt', async () => {
    await encrypted('withdraw', 'withdrawStock', 'uint64', [UNIT / 10n]);
    const got = await moved();
    const { stock } = await position();
    return {
      expected: { moved: 0, stock: SHARES },
      observed: { moved: got, stock },
      pass: got === 0n && stock === SHARES,
    };
  });

  await step('jump-tick', 'Until it is confirmed a tick sells nothing', async () => {
    await ensureSession();
    await tick();
    const p = await position();
    const [, , confirmed] = await peek();
    return {
      expected: { stock: SHARES, confirmed: false },
      observed: { stock: p.stock, action: p.action, debt: p.debt, confirmed },
      pass: p.stock === SHARES && !confirmed,
    };
  });

  await step('jump-confirmed', 'Ten minutes later the same price is confirmed', async () => {
    const at = Number((await jumpSince()) + PARAMS.jumpConfirmDelay);
    const waitUntil =
      context.waitUntil ??
      (async (timestamp: number) => {
        while (Number((await publicClient.getBlock()).timestamp) <= timestamp) {
          await new Promise((resolve) => setTimeout(resolve, 10_000));
        }
      });
    if ((await read<bigint>(priceSource!, ORACLE_ABI, 'referencePrice')) !== low) {
      log(`waiting for the confirmation delay, until ${new Date(at * 1000).toISOString()}`);
      await waitUntil(at);
      await send('read', priceSource!, DEMO_ABI, 'read', []);
    }
    const [, valid, confirmed] = await peek();
    return { expected: { confirmed: true }, observed: { valid, confirmed }, pass: valid && confirmed };
  });

  await step('jump-sale', 'The next tick then sells stock to repay debt', async () => {
    await ensureSession();
    const before = BigInt(await sender.note('sale.debt', async () => String((await position()).debt)));
    await tick();
    const p = await position();
    return {
      expected: { stockBelow: SHARES, debtBelow: before },
      observed: { stock: p.stock, action: p.action, debtBefore: before, debt: p.debt },
      pass: p.stock < SHARES && p.debt < before && (p.action === 4n || p.action === 5n),
    };
  });

  const evidence = {
    ids: ['M-15'],
    generatedAt: new Date().toISOString(),
    script: 'scripts/safety-run.ts',
    chainId,
    note: 'A second, throwaway deployment made only for this check: its price source reads a mock oracle that we set. The guard code and its settings are those of the deployed contracts. All tokens are mocks. cTSLAB in 1e-6 shares, cUSDC in micro units.',
    contracts: { mockOracle: oracle, vault: kit.vault, priceSource },
    priceCents: Number(priceCents),
    runs: String(await view<bigint>('runCount')),
    deployment: `${EXPLORER.replace('/tx/', '/address/')}${kit.vault}`,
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
