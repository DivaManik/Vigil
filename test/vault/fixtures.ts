// Shared setup for the vault tests: the real token, ledger and market maker contracts, with a price and a
// calendar the test sets. Local FHEVM cleartext mock only.
import assert from 'node:assert/strict';

import { network } from 'hardhat';
import { parseAbi } from 'viem';

export const SHARE = 1_000_000n; // cTSLAB units per share
export const USD = 1_000_000n; // micro-USD per dollar
export const PRICE = 40_000n; // $400 in cents
export const CAP_SHARES = 10_000_000_000_000n; // $10M of savings shares

export type Hex = `0x${string}`;
export type Choices = { trigger?: number; share?: number; caution?: number };

export const LIBRARIES = ['PositionLib', 'LendingLib', 'TickPlanLib', 'TickSettleLib'] as const;

/** `measure` lifts the gas cap of the default hardfork, for measurements above the real HCU limits. */
export async function connect(measure = false) {
  // A fixed gas limit, so that no estimate is made. An estimate runs at the wall clock, and a wall clock
  // that steps back (WSL corrects its own by a second or two) puts it before the last checkpoint: the call
  // then panics, which no real chain can do, since its block times never fall.
  return network.create({ override: { gas: 16_000_000n, ...(measure ? { hardfork: 'prague' as const } : {}) } });
}

export const HCU_LIMIT = { total: 20_000_000, depth: 5_000_000 };

const hcuAbi = parseAbi([
  'function owner() view returns (address)',
  'function getHCULimitAddress() view returns (address)',
  'function setMaxHCUPerTx(uint48)',
  'function setMaxHCUDepthPerTx(uint48)',
]);

/** Raises the mock HCULimit, so that a transaction over the real limits can still be measured. */
export async function raiseLimits(net: Net, vault: Hex) {
  const { fhevm, viem, provider, networkHelpers } = net;
  const client = await viem.getPublicClient();
  const config = await fhevm.getCoprocessorConfig(vault);
  const limit = await client.readContract({
    address: config.CoprocessorAddress,
    abi: hcuAbi,
    functionName: 'getHCULimitAddress',
  });
  const owner = await client.readContract({ address: config.ACLAddress, abi: hcuAbi, functionName: 'owner' });
  await provider.request({ method: 'hardhat_impersonateAccount', params: [owner] });
  await networkHelpers.setBalance(owner, 10n ** 20n);
  const asOwner = await viem.getWalletClient(owner);
  await asOwner.writeContract({ address: limit, abi: hcuAbi, functionName: 'setMaxHCUPerTx', args: [200_000_000] });
  await asOwner.writeContract({ address: limit, abi: hcuAbi, functionName: 'setMaxHCUDepthPerTx', args: [50_000_000] });
}

export type Net = Awaited<ReturnType<typeof connect>>;

export async function setup(
  net: Net,
  options: {
    demoMode?: boolean;
    cap?: bigint;
    yieldFunding?: bigint;
    priceContract?: string;
    priceAt?: Hex;
    calendarAt?: Hex;
  } = {},
) {
  const { fhevm, viem, networkHelpers } = net;
  const publicClient = await viem.getPublicClient();
  const wallets = await viem.getWalletClients();
  const [admin, alice, bob, carol, dave, keeper, keeper2, stranger] = wallets as [
    (typeof wallets)[number],
    (typeof wallets)[number],
    (typeof wallets)[number],
    (typeof wallets)[number],
    (typeof wallets)[number],
    (typeof wallets)[number],
    (typeof wallets)[number],
    (typeof wallets)[number],
  ];
  type Wallet = typeof admin;

  const usdc = await viem.deployContract('TestERC20', ['USDC', 6]);
  const tslab = await viem.deployContract('TestERC20', ['TSLAB', 18]);
  const money = await viem.deployContract('TestWrapper', [usdc.address]);
  const stock = await viem.deployContract('ConfidentialTSLAB', [tslab.address]);
  const price = await viem.deployContract('MockPrice');
  const calendar = await viem.deployContract('MockCalendar');
  const priceAddress = options.priceContract
    ? (await viem.deployContract(options.priceContract as 'ReentrantPrice')).address
    : (options.priceAt ?? price.address);
  const ledger = await viem.deployContract('TBillLedger', [money.address, options.cap ?? CAP_SHARES]);
  const market = await viem.deployContract('DemoMarketMaker', [stock.address, money.address, priceAddress, 50]);

  const libraries: Record<string, Hex> = {};
  for (const name of LIBRARIES) libraries[name] = (await viem.deployContract(name)).address;
  const vault = await viem.deployContract(
    'VigilVault',
    [
      stock.address,
      money.address,
      priceAddress,
      options.calendarAt ?? calendar.address,
      ledger.address,
      market.address,
      options.demoMode ?? false,
      admin.account.address,
    ],
    { libraries },
  );
  await ledger.write.setVault([vault.address]);
  await market.write.setVault([vault.address]);

  await usdc.write.mint([admin.account.address, 10n ** 18n]);
  await usdc.write.approve([money.address, 2n ** 255n]);
  await usdc.write.approve([ledger.address, 2n ** 255n]);
  await tslab.write.mint([admin.account.address, 10n ** 30n]);
  await tslab.write.approve([stock.address, 2n ** 255n]);
  // The yield the ledger pays, and the cUSDC the market maker buys with.
  const funding = options.yieldFunding ?? (options.cap ?? CAP_SHARES) / 2n;
  if (funding > 0n) await ledger.write.fund([funding]);
  await money.write.wrap([market.address, 50_000_000n * USD]);

  const UNTIL = 2 ** 48 - 1;
  const read = (handle: Hex) => (BigInt(handle) === 0n ? 0n : fhevm.cleartextDb.readUint64({ euint64: handle }));
  const read8 = async (handle: Hex) => Number(await fhevm.cleartextDb.readUint8({ euint8: handle }));

  /** Gives a wallet cTSLAB and cUSDC and makes the vault its operator on both. */
  async function fund(wallet: Wallet, amounts: { shares?: bigint; money?: bigint } = {}) {
    const who = wallet.account.address;
    await stock.write.wrap([who, (amounts.shares ?? 100n) * 10n ** 18n]);
    await money.write.wrap([who, amounts.money ?? 1_000_000n * USD]);
    await stock.write.setOperator([vault.address, UNTIL], { account: wallet.account });
    await money.write.setOperator([vault.address, UNTIL], { account: wallet.account });
  }

  const enc64 = (wallet: Wallet, value: bigint) =>
    fhevm.helpers.encryptUint64({ value, contractAddress: vault.address, userAddress: wallet.account.address });

  type AmountCall =
    | 'deposit'
    | 'borrow'
    | 'repay'
    | 'withdrawStock'
    | 'withdrawSavings'
    | 'supply'
    | 'withdrawSupply'
    | 'seedKeeperFund';
  async function call(wallet: Wallet, name: AmountCall, value: bigint) {
    const input = await enc64(wallet, value);
    return vault.write[name]([input.externalEuint64, input.inputProof], { account: wallet.account });
  }

  async function choices(wallet: Wallet, c: Choices) {
    const input = await fhevm.client.encryptValues({
      values: [
        { type: 'uint8', value: c.trigger ?? 1 },
        { type: 'uint8', value: c.share ?? 1 },
        { type: 'uint8', value: c.caution ?? 0 },
      ],
      contractAddress: vault.address,
      userAddress: wallet.account.address,
    });
    const [t, s, k] = input.encryptedValues as unknown as readonly [Hex, Hex, Hex];
    return [t, s, k, input.inputProof as Hex] as const;
  }

  async function open(wallet: Wallet, c: Choices = {}) {
    return vault.write.openVault(await choices(wallet, c), { account: wallet.account });
  }

  /** Opens a funded vault with `shares` deposited and, optionally, `debt` dollars borrowed. */
  async function position(wallet: Wallet, o: Choices & { shares?: bigint; debt?: bigint } = {}) {
    await fund(wallet, { shares: (o.shares ?? 10n) + 100n });
    await open(wallet, o);
    await call(wallet, 'deposit', (o.shares ?? 10n) * SHARE);
    if (o.debt) await call(wallet, 'borrow', o.debt * USD);
  }

  async function lender(wallet: Wallet, amount = 100_000n * USD) {
    await fund(wallet, { money: amount * 2n });
    await call(wallet, 'supply', amount);
  }

  async function view(wallet: Wallet) {
    const p = await vault.read.positionOf([wallet.account.address]);
    return {
      open: p.open,
      stock: await read(p.stock),
      debt: await read(p.debt),
      savings: await read(p.savingsShares),
      anchor: await read(p.anchorPrice),
      lastSellAt: await read(p.lastSellAt),
      action: await read8(p.lastAction),
    };
  }

  const moved = async (wallet: Wallet) => read(await vault.read.lastMoved([wallet.account.address]));
  const moneyOf = async (who: Hex) => read((await money.read.confidentialBalanceOf([who])) as Hex);
  const stockOf = async (who: Hex) => read(await stock.read.confidentialBalanceOf([who]));

  type Step = 'tickAccrue' | 'tickDefend' | 'tickLockPlan' | 'tickSell' | 'tickFinish' | 'accrueLender';
  const step = (name: Step, user: Wallet, by: Wallet = keeper) =>
    vault.write[name]([user.account.address], { account: by.account });

  const STEPS = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish'] as const;
  async function tick(user: Wallet, by: Wallet = keeper) {
    const hashes: Hex[] = [];
    for (const name of STEPS) hashes.push(await step(name, user, by));
    return hashes;
  }

  async function reverts(promise: Promise<unknown>, error: string) {
    await assert.rejects(promise, (e: Error) => {
      assert.ok(e.message.includes(error), `expected ${error}, got ${e.message.slice(0, 300)}`);
      return true;
    });
  }

  return {
    fhevm,
    viem,
    networkHelpers,
    publicClient,
    admin,
    alice,
    bob,
    carol,
    dave,
    keeper,
    keeper2,
    stranger,
    usdc,
    money,
    stock,
    price,
    calendar,
    ledger,
    market,
    vault,
    libraries,
    read,
    read8,
    fund,
    enc64,
    call,
    choices,
    open,
    position,
    lender,
    view,
    moved,
    moneyOf,
    stockOf,
    step,
    tick,
    reverts,
    STEPS,
  };
}

export type Env = Awaited<ReturnType<typeof setup>>;
