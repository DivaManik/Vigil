// Deploys and connects Vigil, fills it with mock tokens, and reads every setting back. Resumable: each
// step is journalled (lib/send.ts), so running it again continues where it stopped and sends nothing twice.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  parseAbi,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
} from 'viem';

import { artifact, linkedBytecode, type Artifact } from './lib/artifacts.ts';
import type { Fhe } from './lib/fhe.ts';
import { fundingFor, SEEDS } from './lib/seeds.ts';
import { createSender } from './lib/send.ts';

/** BSC testnet contracts that are not ours (docs/gates.md). All tokens are mocks. */
export const EXTERNAL = {
  tslab: '0x10d63B1203E5A0719AbbE927C8BFc87135b2F129',
  usdc: '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC',
  cusdc: '0xbD875FBC6048461f703691793049Da082CeF9e78',
  oracle: '0x3cD69251D04A28d887Ac14cbe2E14c52F3D57823',
} as const;

/** Written into the deployment file, which the website ships to browsers: never an address with a key. */
export const PUBLIC_RPC = 'https://bsc-testnet-rpc.publicnode.com';

export const PARAMS = {
  dailyWindowH: 1n,
  longCloseWindowH: 4n,
  maxJumpBps: 1500n,
  jumpConfirmDelay: 600n,
  /** D3: the testnet oracle keeps no time, so the unchanged-price heuristic is off. */
  maxUnchangedOpenSeconds: 0n,
  spreadBps: 50,
  demoMode: true,
  /** The PriceBoard gives no price older than this (seconds). The writer posts at least hourly. */
  boardMaxAge: 5_400n,
  /** The least time between two posts (seconds), the jump guard's delay. */
  boardMinInterval: 600n,
  /** The furthest one post may be from the one before; the jump guard's `maxJumpBps`. */
  boardMaxStepBps: 1500n,
};

export const LIBRARIES = ['PositionLib', 'LendingLib', 'TickPlanLib', 'TickSettleLib'] as const;

export const SOURCES = {
  calendar: 'contracts/UsEquityCalendar.sol',
  priceSource: 'contracts/VenusPriceSource.sol',
  /** Only deployed when the price source is to follow a PriceBoard. */
  priceBoard: 'contracts/PriceBoard.sol',
  stockWrapper: 'contracts/ConfidentialTSLAB.sol',
  ledger: 'contracts/TBillLedger.sol',
  marketMaker: 'contracts/DemoMarketMaker.sol',
  vault: 'contracts/VigilVault.sol',
};
export const librarySource = (name: string) => `contracts/vault/${name}.sol`;

/** The only source of constructor arguments: scripts/verify.ts must hand the explorer the same ones. */
export function constructorArgs(
  a: Pick<
    Addresses,
    'calendar' | 'priceBoard' | 'priceSource' | 'stockWrapper' | 'moneyWrapper' | 'ledger' | 'marketMaker'
  >,
  admin: Address,
  oracle: Address = EXTERNAL.oracle,
) {
  return {
    calendar: [PARAMS.dailyWindowH, PARAMS.longCloseWindowH, PARAMS.demoMode],
    // The deployer is the first writer, so that the board holds a price before the source is built on it.
    priceBoard: [EXTERNAL.tslab, admin, admin, PARAMS.boardMaxAge, PARAMS.boardMinInterval, PARAMS.boardMaxStepBps],
    priceSource: [
      a.priceBoard ?? oracle,
      EXTERNAL.tslab,
      a.calendar,
      PARAMS.maxJumpBps,
      PARAMS.jumpConfirmDelay,
      PARAMS.maxUnchangedOpenSeconds,
      PARAMS.demoMode,
    ],
    stockWrapper: [EXTERNAL.tslab],
    ledger: [a.moneyWrapper, SEEDS.capShares],
    marketMaker: [a.stockWrapper, a.moneyWrapper, a.priceSource, PARAMS.spreadBps],
    vault: [a.stockWrapper, a.moneyWrapper, a.priceSource, a.calendar, a.ledger, a.marketMaker, PARAMS.demoMode, admin],
  };
}

export interface Context {
  publicClient: PublicClient;
  account: LocalAccount;
  fhe: Fhe;
  journal: string;
  /** The deployment file; written only when every check passes. */
  out?: string;
  /** For tests on a local fork. Left out, only chain 97 is accepted. */
  chainId?: number;
  moneyToken?: Address;
  /** A mock oracle, for the throwaway deployment of scripts/jump.ts. */
  oracle?: Address;
  /**
   * Deploy a PriceBoard, post a first price and hand it to `writer`; the price source then follows the board
   * instead of the Venus oracle. `price` has 18 decimals; left out, it is the Venus testnet price.
   */
  board?: { writer: Address; price?: bigint };
  broadcast?: (raw: Hex, key: string) => Promise<unknown>;
  log?: (line: string) => void;
}

export interface Check {
  check: string;
  expected: string;
  actual: string;
  pass: boolean;
}

export interface Addresses {
  calendar: Address;
  priceBoard?: Address;
  priceSource: Address;
  stockWrapper: Address;
  moneyWrapper: Address;
  ledger: Address;
  marketMaker: Address;
  vault: Address;
  stockToken: Address;
  moneyToken: Address;
  libraries: Record<string, Address>;
}

export interface Deployed {
  chainId: number;
  addresses: Addresses;
  deployBlock: number;
  checks: Check[];
  transactions: number;
}

export const TOKEN_ABI = parseAbi([
  'function mint(address,uint256)',
  'function faucet(uint256)',
  'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
const ORACLE_ABI = parseAbi(['function getPrice(address) view returns (uint256)']);
export const WRAPPER_ABI = parseAbi([
  'function wrap(address to, uint256 amount) returns (bytes32)',
  'function underlying() view returns (address)',
  'function decimals() view returns (uint8)',
  'function rate() view returns (uint256)',
  'function confidentialBalanceOf(address) view returns (bytes32)',
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address spender) view returns (bool)',
]);

export async function deployVigil(context: Context): Promise<Deployed> {
  const { publicClient, account, fhe, log = () => {} } = context;
  const chainId = await publicClient.getChainId();
  if (chainId !== (context.chainId ?? 97)) {
    throw new Error(`This deploys to chain 97 only; the RPC is chain ${chainId}.`);
  }
  const sender = createSender(context);
  const me = account.address;
  const money = context.moneyToken ?? EXTERNAL.cusdc;

  async function deploy(key: string, of: Artifact, args: unknown[], libraries: Record<string, Address> = {}) {
    const receipt = await sender.send(key, async () => ({
      data: encodeDeployData({ abi: of.abi, bytecode: linkedBytecode(of, libraries), args }),
    }));
    return getAddress(receipt.contractAddress!);
  }
  const call = (key: string, to: Address, abi: Abi, functionName: string, args: unknown[]) =>
    sender.send(key, async () => ({ to, data: encodeFunctionData({ abi, functionName, args }) }));
  const read = <T>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
    publicClient.readContract({ address, abi, functionName, args }) as Promise<T>;
  const now = async () => Number((await publicClient.getBlock()).timestamp);

  // 1. Contracts, each with what it needs already deployed.
  const sources = Object.fromEntries(Object.entries(SOURCES).map(([key, source]) => [key, artifact(source)])) as Record<
    keyof typeof SOURCES,
    Artifact
  >;
  const known = { moneyWrapper: money } as Parameters<typeof constructorArgs>[0];
  const args = (key: keyof ReturnType<typeof constructorArgs>) =>
    constructorArgs(known, me, context.oracle)[key] as unknown[];
  known.calendar = await deploy('calendar', sources.calendar, args('calendar'));
  if (context.board) {
    const at = await deploy('priceBoard', sources.priceBoard, args('priceBoard'));
    known.priceBoard = at;
    const price =
      context.board.price ?? (await read<bigint>(EXTERNAL.oracle, ORACLE_ABI, 'getPrice', [EXTERNAL.tslab]));
    await call('priceBoard.post', at, sources.priceBoard.abi, 'post', [price]);
  }
  for (const key of ['priceSource', 'stockWrapper', 'ledger', 'marketMaker'] as const) {
    // A run resumed hours later finds the board's price expired: post again, so that the source starts with one.
    if (key === 'priceSource' && known.priceBoard && !(await sender.done('priceSource'))) {
      const board = sources.priceBoard.abi;
      const [posted, at] = await Promise.all([
        read<bigint>(known.priceBoard, board, 'price'),
        read<bigint>(known.priceBoard, board, 'updatedAt'),
      ]);
      const time = await now();
      if (time - Number(at) > Number(PARAMS.boardMaxAge) / 2) {
        await call(`priceBoard.post:${time}`, known.priceBoard, board, 'post', [posted]);
      }
    }
    known[key] = await deploy(key, sources[key], args(key));
  }
  const { calendar, priceBoard, priceSource, stockWrapper, ledger, marketMaker } = known;
  if (priceBoard && context.board && context.board.writer.toLowerCase() !== me.toLowerCase()) {
    await call('priceBoard.setWriter', priceBoard, sources.priceBoard.abi, 'setWriter', [context.board.writer]);
  }
  const libraries: Record<string, Address> = {};
  for (const name of LIBRARIES) libraries[name] = await deploy(name, artifact(librarySource(name)), [], libraries);
  // The constructor opens the vault's two token balances with zero wraps and lets the buyer take stock.
  const vault = await deploy('vault', sources.vault, args('vault'), libraries);
  const deployBlock = Number((await sender.send('vault', async () => ({}))).blockNumber);

  // 2. The addresses that can be set once.
  await call('ledger.setVault', ledger, sources.ledger.abi, 'setVault', [vault]);
  await call('marketMaker.setVault', marketMaker, sources.marketMaker.abi, 'setVault', [vault]);

  // 3. Mock money: the ledger's yield, the buyer's cash, then the pool and the keeper seed.
  const usdc = await read<Address>(money, WRAPPER_ABI, 'underlying');
  const funding = fundingFor(SEEDS.capShares, SEEDS.ceilingRise);
  await call('ledger.mint', usdc, TOKEN_ABI, 'mint', [me, funding]);
  await call('ledger.approve', usdc, TOKEN_ABI, 'approve', [ledger, funding]);
  await call('ledger.fund', ledger, sources.ledger.abi, 'fund', [funding]);

  await call('market.mint', usdc, TOKEN_ABI, 'mint', [me, SEEDS.market]);
  await call('market.approve', usdc, TOKEN_ABI, 'approve', [money, SEEDS.market]);
  const marketWrap = await call('market.wrap', money, WRAPPER_ABI, 'wrap', [marketMaker, SEEDS.market]);

  const balanceOf = async (who: Address) => {
    const handle = await read<Hex>(money, WRAPPER_ABI, 'confidentialBalanceOf', [who]);
    const [value] = await fhe.decrypt([handle], money, account);
    return value!;
  };
  const before = BigInt(await sender.note('deployerCash', async () => String(await balanceOf(me))));
  const own = SEEDS.pool + SEEDS.keeper;
  await call('pool.mint', usdc, TOKEN_ABI, 'mint', [me, own]);
  await call('pool.approve', usdc, TOKEN_ABI, 'approve', [money, own]);
  await call('pool.wrap', money, WRAPPER_ABI, 'wrap', [me, own]);

  const seeded = (await sender.done('pool.supply')) && (await sender.done('keeper.seed'));
  // An expired permission would not fail the transfers below: they would silently move nothing.
  if (!seeded && !(await read<boolean>(money, WRAPPER_ABI, 'isOperator', [me, vault]))) {
    const until = (await now()) + 7 * 86_400;
    await call(`pool.operator:${until}`, money, WRAPPER_ABI, 'setOperator', [vault, until]);
  }
  const encrypted = (key: string, functionName: 'supply' | 'seedKeeperFund', amount: bigint) =>
    sender.send(key, async () => {
      const { handles, proof } = await fhe.encrypt([{ type: 'uint64', value: amount }], vault, me);
      const args = [handles[0]!, proof];
      return { to: vault, data: encodeFunctionData({ abi: sources.vault.abi, functionName, args }) };
    });
  await encrypted('pool.supply', 'supply', SEEDS.pool);
  await encrypted('keeper.seed', 'seedKeeperFund', SEEDS.keeper);
  if (await read<boolean>(money, WRAPPER_ABI, 'isOperator', [me, vault])) {
    await call(`pool.revoke:${await now()}`, money, WRAPPER_ABI, 'setOperator', [vault, 0]);
  }

  // 4. Read every setting back.
  const checks: Check[] = [];
  const check = (name: string, expected: unknown, actual: unknown) => {
    const e = String(expected);
    const a = String(actual);
    checks.push({ check: name, expected: e, actual: a, pass: e.toLowerCase() === a.toLowerCase() });
  };
  const expect = async (name: string, on: Address, abi: Abi, fn: string, expected: unknown, args: unknown[] = []) =>
    check(name, expected, await read(on, abi, fn, args));

  await expect('calendar daily window', calendar, sources.calendar.abi, 'dailyWindowH', PARAMS.dailyWindowH);
  await expect('calendar long window', calendar, sources.calendar.abi, 'longCloseWindowH', PARAMS.longCloseWindowH);
  await expect('calendar demo mode', calendar, sources.calendar.abi, 'demoMode', true);

  const price = sources.priceSource.abi;
  await expect('price oracle', priceSource, price, 'oracle', priceBoard ?? context.oracle ?? EXTERNAL.oracle);
  if (priceBoard && context.board) {
    const board = sources.priceBoard.abi;
    await expect('board asset', priceBoard, board, 'asset', EXTERNAL.tslab);
    await expect('board owner', priceBoard, board, 'owner', me);
    await expect('board writer', priceBoard, board, 'writer', context.board.writer);
    await expect('board max age', priceBoard, board, 'maxAge', PARAMS.boardMaxAge);
    await expect('board min interval', priceBoard, board, 'minInterval', PARAMS.boardMinInterval);
    await expect('board max step', priceBoard, board, 'maxStepBps', PARAMS.boardMaxStepBps);
    const age = (await now()) - Number(await read<bigint>(priceBoard, board, 'updatedAt'));
    check('board price is fresh', true, age >= 0 && age <= Number(PARAMS.boardMaxAge));
  }
  // Without this, no loan could ever be made while closed.
  const closed = await read<bigint>(calendar, sources.calendar.abi, 'previousSessionClose');
  check('calendar knows the last session close', true, closed > 0n);
  await expect('price asset', priceSource, price, 'asset', EXTERNAL.tslab);
  await expect('price calendar', priceSource, price, 'calendar', calendar);
  await expect('price max jump', priceSource, price, 'maxJumpBps', PARAMS.maxJumpBps);
  await expect('price confirm delay', priceSource, price, 'jumpConfirmDelay', PARAMS.jumpConfirmDelay);
  await expect('price max unchanged', priceSource, price, 'maxUnchangedOpenSeconds', PARAMS.maxUnchangedOpenSeconds);
  await expect('price demo mode', priceSource, price, 'demoMode', true);
  const quote = await read<readonly [bigint, boolean, boolean, boolean]>(priceSource, price, 'peek');
  check('price is usable', true, quote[1]);

  await expect('stock wrapper underlying', stockWrapper, WRAPPER_ABI, 'underlying', EXTERNAL.tslab);
  await expect('stock wrapper decimals', stockWrapper, WRAPPER_ABI, 'decimals', 6);
  await expect('stock wrapper rate', stockWrapper, WRAPPER_ABI, 'rate', 10n ** 12n);
  await expect('money wrapper decimals', money, WRAPPER_ABI, 'decimals', 6);

  const ledgerAbi = sources.ledger.abi;
  await expect('ledger deployer', ledger, ledgerAbi, 'deployer', me);
  await expect('ledger money', ledger, ledgerAbi, 'money', money);
  await expect('ledger share cap', ledger, ledgerAbi, 'capShares', SEEDS.capShares);
  await expect('ledger vault', ledger, ledgerAbi, 'vault', vault);
  await expect('ledger ceiling', ledger, ledgerAbi, 'indexCeiling', 1_000_000_000n + SEEDS.ceilingRise);
  await expect('ledger is accruing', ledger, ledgerAbi, 'accruing', true);

  const market = sources.marketMaker.abi;
  await expect('market stock', marketMaker, market, 'stock', stockWrapper);
  await expect('market money', marketMaker, market, 'money', money);
  await expect('market price source', marketMaker, market, 'priceSource', priceSource);
  await expect('market spread', marketMaker, market, 'spreadBps', PARAMS.spreadBps);
  await expect('market vault', marketMaker, market, 'vault', vault);
  const paid = parseEventLogs({ abi: TOKEN_ABI, eventName: 'Transfer', logs: marketWrap.logs }).find(
    (l) => getAddress(l.address) === getAddress(usdc) && getAddress(l.args.from) === me,
  );
  check('market cash wrapped', SEEDS.market, paid?.args.value);

  const abi = sources.vault.abi;
  await expect('vault stock token', vault, abi, 'stockToken', stockWrapper);
  await expect('vault money token', vault, abi, 'moneyToken', money);
  await expect('vault price source', vault, abi, 'priceSource', priceSource);
  await expect('vault calendar', vault, abi, 'calendar', calendar);
  await expect('vault ledger', vault, abi, 'ledger', ledger);
  await expect('vault market maker', vault, abi, 'marketMaker', marketMaker);
  await expect('vault demo mode', vault, abi, 'demoMode', true);
  await expect('vault owner', vault, abi, 'owner', me);
  await expect('vault not paused', vault, abi, 'paused', false);
  for (const [name, token] of [
    ['stock', stockWrapper],
    ['money', money],
  ] as const) {
    const handle = await read<Hex>(token, WRAPPER_ABI, 'confidentialBalanceOf', [vault]);
    check(`vault ${name} balance is open`, true, BigInt(handle) !== 0n);
  }
  await expect('market may take vault stock', stockWrapper, WRAPPER_ABI, 'isOperator', true, [vault, marketMaker]);
  await expect('deployer permission revoked', money, WRAPPER_ABI, 'isOperator', false, [me, vault]);

  const lent = await read<Hex>(vault, abi, 'lenderOf', [me]);
  const [lender] = await fhe.decrypt([lent], vault, account);
  check('lender balance of the pool seed', SEEDS.pool, lender);
  // Nobody can read keeperFund. Both transfers moved in full if the cash is back where it started.
  check('seeds taken in full', before, await balanceOf(me));

  const addresses: Addresses = {
    calendar,
    ...(priceBoard ? { priceBoard } : {}),
    priceSource,
    stockWrapper,
    moneyWrapper: getAddress(money),
    ledger,
    marketMaker,
    vault,
    stockToken: EXTERNAL.tslab,
    moneyToken: getAddress(usdc),
    libraries,
  };
  if (context.out && checks.every((c) => c.pass)) {
    const { vault: at, libraries: linked, ...contracts } = addresses;
    // The board and the source are repeated at the top, where the price writer (keeper/) looks for them.
    const writer = priceBoard ? { priceBoard, priceSource } : {};
    const file = { chainId, rpcUrl: PUBLIC_RPC, vault: at, deployBlock, ...writer, contracts, libraries: linked };
    mkdirSync(path.dirname(context.out), { recursive: true });
    writeFileSync(context.out, JSON.stringify(file, null, 2) + '\n');
    log(`written ${context.out}`);
  }
  return { chainId, addresses, deployBlock, checks, transactions: await sender.count() };
}
