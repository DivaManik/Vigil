// The list "Check first on testnet" of docs/gates.md, items 1 to 7, on throwaway prototype contracts
// (never VigilVault). The checks run in order of value and stop when the balance runs low. Each one is
// written to the evidence file as it ends; a later run repeats nothing that finished, and a transaction
// that was already sent is never sent again (deploy/lib/send.ts).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  encodeDeployData,
  encodeFunctionData,
  formatEther,
  getAddress,
  parseAbi,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from 'viem';

import { artifact } from '../deploy/lib/artifacts.ts';
import type { Fhe, FheType } from '../deploy/lib/fhe.ts';
import { createSender, type SenderOptions } from '../deploy/lib/send.ts';
import { EXTERNAL, PARAMS, TOKEN_ABI, WRAPPER_ABI } from '../deploy/testnet-core.ts';

/** What Zama's relayer does for the wallet. */
export interface Relayer extends Fhe {
  publicDecrypt(handle: Hex): Promise<{ value: bigint; proof: Hex }>;
}

export interface GatesContext extends Omit<SenderOptions, 'journal'> {
  journal: string;
  out: string;
  /** Left out where there is none (a fork as chain 97): what needs it is recorded as skipped. */
  relayer?: Relayer;
  /** The same through @zama-fhe/sdk, which the website uses. */
  websiteSdk?: Fhe;
  chainId?: number;
  moneyToken?: Address;
}

export interface GateRecord {
  item: number;
  title: string;
  status: 'pass' | 'fail' | 'error' | 'skipped' | 'deferred';
  reason?: string;
  observed?: Record<string, string>;
  transactions: { key: string; hash: Hex; status: string; gasUsed: string; tbnb: string }[];
}

/**
 * Gas each check is expected to use: measured on a fork as chain 97 (deploy/test/live-gates.test.ts prints
 * it), with about 1.5M added for the unwrap and finalize, which need the relayer. The balance must cover
 * twice this before a check starts.
 */
export const GAS: Record<string, number> = {
  'ticks-five': 21_000_000,
  'ticks-heaviest': 20_000_000,
  relayer: 1_000_000,
  'website-sdk': 1_000_000,
  'computed-transfer': 5_000_000,
  'official-cusdc': 600_000,
  'unwrap-tslab': 4_500_000,
  'unwrap-usdc': 4_500_000,
  'price-source': 1_800_000,
};

/** Zama's host contracts on chain 97, with the versions and limits of docs/gates.md. */
const HOSTS = {
  ACL: ['0x9Adac873Ae2f737AF011f0778305Cff0B220ac36', 'ACL v0.5.0'],
  FHEVMExecutor: ['0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08', 'FHEVMExecutor v0.6.0'],
  InputVerifier: ['0xDd378841F0125656b97818d9d371e1027Df4c424', 'InputVerifier v0.2.0'],
  KMSVerifier: ['0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB', 'KMSVerifier v0.4.0'],
  HCULimit: ['0x7bDfa66E82659de3e47C6bc69E97B82f7142441E', 'HCULimit v0.5.0'],
} as const;

const HOST_ABI = parseAbi([
  'function getVersion() view returns (string)',
  'function getMaxHCUPerTx() view returns (uint48)',
  'function getMaxHCUDepthPerTx() view returns (uint48)',
  'function getGlobalHCUCapPerBlock() view returns (uint48)',
  'function isAllowlistActivated() view returns (bool)',
]);
const ORACLE_ABI = parseAbi(['function getPrice(address) view returns (uint256)']);
const EXPLORER = 'https://testnet.bscscan.com/tx/';

class NoRelayer extends Error {}

export async function runGates(context: GatesContext) {
  const { publicClient, account, log = () => {} } = context;
  const chainId = await publicClient.getChainId();
  if (chainId !== (context.chainId ?? 97)) {
    throw new Error(`These checks run on chain 97 only; the RPC is chain ${chainId}.`);
  }
  const sender = createSender(context);
  const me = account.address;
  const money = context.moneyToken ?? EXTERNAL.cusdc;
  const gasPrice = await publicClient.getGasPrice();

  const records: Record<string, GateRecord> = existsSync(context.out)
    ? JSON.parse(readFileSync(context.out, 'utf8')).checks
    : {};
  const save = () => {
    mkdirSync(path.dirname(context.out), { recursive: true });
    const file = {
      // Keeps the sections added by hand (gas comparison and estimate) across a later run.
      ...(existsSync(context.out) ? JSON.parse(readFileSync(context.out, 'utf8')) : {}),
      generatedAt: new Date().toISOString(),
      script: 'scripts/live-gates.ts',
      chainId,
      wallet: me,
      explorer: EXPLORER,
      note: 'Throwaway prototype contracts and mock tokens. Nothing here is the Vigil vault or a product deployment.',
      checks: records,
    };
    writeFileSync(`${context.out}.tmp`, JSON.stringify(file, null, 2) + '\n');
    renameSync(`${context.out}.tmp`, context.out);
  };

  const read = <T>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
    publicClient.readContract({ address, abi, functionName, args }) as Promise<T>;
  const relayer = () => {
    if (!context.relayer) throw new NoRelayer('needs the relayer, which is not reachable from a fork');
    return context.relayer;
  };

  // ---- transactions of the check that is running

  let sent: GateRecord['transactions'] = [];
  const keep = (key: string, receipt: TransactionReceipt) => {
    if (sent.some((t) => t.key === key)) return;
    sent.push({
      key,
      hash: receipt.transactionHash,
      status: receipt.status,
      gasUsed: String(receipt.gasUsed),
      tbnb: formatEther(receipt.gasUsed * receipt.effectiveGasPrice),
    });
  };
  async function send(key: string, build: Parameters<typeof sender.send>[1]) {
    try {
      const receipt = await sender.send(key, build);
      keep(key, receipt);
      return receipt;
    } catch (error) {
      const { receipt } = error as { receipt?: TransactionReceipt };
      if (receipt) keep(key, receipt);
      throw error;
    }
  }
  const call = (key: string, to: Address, abi: Abi, functionName: string, args: unknown[]) =>
    send(key, async () => ({ to, data: encodeFunctionData({ abi, functionName, args }) }));
  async function deploy(key: string, source: string, name: string, args: unknown[] = []) {
    const of = artifact(source, name);
    const receipt = await send(key, async () => ({
      data: encodeDeployData({ abi: of.abi, bytecode: of.bytecode, args }),
    }));
    return { address: getAddress(receipt.contractAddress!), abi: of.abi };
  }
  const encrypted = async (
    key: string,
    to: Address,
    abi: Abi,
    functionName: string,
    type: FheType,
    value: bigint,
    rest: (handle: Hex, proof: Hex) => unknown[] = (handle, proof) => [handle, proof],
    sdk: () => Fhe = relayer,
  ) =>
    send(key, async () => {
      const { handles, proof } = await sdk().encrypt([{ type, value }], to, me);
      return { to, data: encodeFunctionData({ abi, functionName, args: rest(handles[0]!, proof) }) };
    });

  const decryptOwn = async (token: Address) => {
    const handle = await read<Hex>(token, WRAPPER_ABI, 'confidentialBalanceOf', [me]);
    const [value] = await relayer().decrypt([handle], token, account);
    return value!;
  };
  const underlyingOf = (token: Address) => read<bigint>(token, TOKEN_ABI, 'balanceOf', [me]);
  /** A value from before the first transaction of a check, the same on every run. */
  const before = async (key: string, make: () => Promise<bigint>) =>
    BigInt(await sender.note(key, async () => String(await make())));

  let stopped = false;
  async function check(
    id: string,
    item: number,
    title: string,
    run: () => Promise<{ pass: boolean; observed: Record<string, unknown>; reason?: string }>,
  ) {
    const done = records[id];
    if (done && (done.status === 'pass' || done.status === 'fail')) {
      log(`${done.status.padEnd(7)} ${title} (from an earlier run)`);
      return;
    }
    if (stopped) return;
    const need = BigInt(GAS[id] ?? 0) * gasPrice * 2n;
    const balance = await publicClient.getBalance({ address: me });
    if (balance < need) {
      log(`STOP: ${title} needs ${formatEther(need)} tBNB, the wallet has ${formatEther(balance)}.`);
      stopped = true;
      return;
    }
    sent = [];
    let record: GateRecord;
    try {
      const result = await run();
      const observed = Object.fromEntries(Object.entries(result.observed).map(([k, v]) => [k, String(v)]));
      record = {
        item,
        title,
        status: result.pass ? 'pass' : 'fail',
        reason: result.reason,
        observed,
        transactions: sent,
      };
    } catch (error) {
      const message = String((error as Error).message);
      const line = message.split('\n').filter(Boolean);
      const reverted = /revert|HCU/i.test(message);
      record = {
        item,
        title,
        // A revert is an answer. Anything else (RPC, relayer) is tried again next time.
        status: error instanceof NoRelayer ? 'skipped' : reverted ? 'fail' : 'error',
        reason: [line[0], line.find((l) => /reverted with|Details:/.test(l))].filter(Boolean).join(' ').slice(0, 400),
        transactions: sent,
      };
    }
    records[id] = record;
    save();
    log(`${record.status.padEnd(7)} ${title}${record.reason ? `: ${record.reason}` : ''}`);
  }

  // ---- 1 and the price: free reads

  await check('chain-facts', 1, 'Host contract versions, HCU limits and the allowlist switch', async () => {
    const observed: Record<string, unknown> = {};
    let pass = true;
    for (const [name, [address, version]] of Object.entries(HOSTS)) {
      observed[name] = await read(address, HOST_ABI, 'getVersion');
      pass &&= observed[name] === version;
    }
    const limit = HOSTS.HCULimit[0];
    observed.maxHCUPerTx = await read(limit, HOST_ABI, 'getMaxHCUPerTx');
    observed.maxHCUDepthPerTx = await read(limit, HOST_ABI, 'getMaxHCUDepthPerTx');
    observed.globalHCUCapPerBlock = await read(limit, HOST_ABI, 'getGlobalHCUCapPerBlock');
    observed.allowlistActivated = await read(limit, HOST_ABI, 'isAllowlistActivated');
    pass &&= Number(observed.maxHCUPerTx) === 20_000_000 && Number(observed.maxHCUDepthPerTx) === 5_000_000;
    return { pass: pass && observed.allowlistActivated === false, observed };
  });

  // ---- 3: the heaviest tick steps, on the TickD33 prototype. The seeded values are clear: no relayer.

  const TICK = 'contracts/prototypes/TickPrototype.sol';
  const MOCKS = 'contracts/prototypes/TickPhasesBuyer.sol';
  async function tickRig(prefix: string) {
    const price = 28_000n; // cents: far below the anchor, so that the tick repays from savings and sells
    const stock = await deploy(`${prefix}.stock`, TICK, 'ProtoToken', ['pTSLAB']);
    const cash = await deploy(`${prefix}.money`, MOCKS, 'ProtoMoney');
    const market = await deploy(`${prefix}.market`, TICK, 'ProtoMarket', [cash.address]);
    const oracle = await deploy(`${prefix}.price`, MOCKS, 'ProtoPrice');
    await call(`${prefix}.setPrice`, oracle.address, oracle.abi, 'set', [price]);
    const buyer = await deploy(`${prefix}.buyer`, 'contracts/DemoMarketMaker.sol', 'DemoMarketMaker', [
      stock.address,
      cash.address,
      oracle.address,
      PARAMS.spreadBps,
    ]);
    const tick = await deploy(`${prefix}.tick`, 'contracts/prototypes/TickD33.sol', 'TickD33', [
      stock.address,
      cash.address,
      market.address,
    ]);
    await call(`${prefix}.setVault`, buyer.address, buyer.abi, 'setVault', [tick.address]);
    await call(`${prefix}.setBuyer`, tick.address, tick.abi, 'setBuyer', [buyer.address]);
    await call(`${prefix}.mintStock`, stock.address, stock.abi, 'mint', [tick.address, 100_000_000n]);
    await call(`${prefix}.mintVault`, cash.address, cash.abi, 'mint', [tick.address, 1_000_000_000_000n]);
    await call(`${prefix}.mintBuyer`, cash.address, cash.abi, 'mint', [buyer.address, 1_000_000_000_000n]);
    const position = [100_000_000n, 20_000_000_000n, 1_000_000_000n, 40_000n];
    await call(`${prefix}.seed`, tick.address, tick.abi, 'seed', position);
    await call(`${prefix}.market-state`, tick.address, tick.abi, 'setMarket', [price, true, false, true, true]);
    return tick;
  }
  async function ticks(prefix: string, steps: string[]) {
    const tick = await tickRig(prefix);
    const observed: Record<string, unknown> = {};
    for (const step of steps) {
      observed[step] = `gas ${(await call(`${prefix}.${step}`, tick.address, tick.abi, step, [])).gasUsed}`;
    }
    return { pass: true, observed };
  }
  await check('ticks-five', 3, 'The five tick steps, as decided (D35), within the live HCU limits', () =>
    ticks('five', ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish']),
  );
  await check(
    'ticks-heaviest',
    3,
    'The two heaviest joined steps (mock: 17.8M and 17.7M of 20M HCU), to test the mock prices',
    () => ticks('heavy', ['tickAccrue', 'tickPlans', 'tickSettle']),
  );

  // ---- 2: encrypted input and user decryption

  async function counter(prefix: string, sdk: () => Fhe) {
    const gate = await deploy(`${prefix}.counter`, 'contracts/prototypes/GateCounter.sol', 'GateCounter');
    const input = (handle: Hex, proof: Hex) => [handle, proof];
    await encrypted(`${prefix}.increment`, gate.address, gate.abi, 'increment', 'uint32', 7n, input, sdk);
    const handle = await read<Hex>(gate.address, gate.abi, 'getCount');
    const [value] = await sdk().decrypt([handle], gate.address, account);
    return { pass: value === 7n, observed: { sent: 7, decrypted: value } };
  }
  await check('relayer', 2, 'Encrypted input through the relayer and user decryption (@fhevm/sdk)', () =>
    counter('g1', relayer),
  );
  await check('website-sdk', 2, 'The same through @zama-fhe/sdk, which the website uses', () =>
    counter('g1zama', () => {
      if (!context.websiteSdk)
        throw new NoRelayer('needs the relayer and the website SDK wrapper, which is not in this repository yet');
      return context.websiteSdk;
    }),
  );

  // ---- 4: a computed amount moves between our contracts, and the user reads their own balance

  const TEN_TSLAB = 10n * 10n ** 18n;
  const wrapperOf = (key: string, token: Address) =>
    deploy(key, 'contracts/prototypes/GateWrapper.sol', 'GateWrapper', [token]);

  await check('computed-transfer', 4, 'Transfers from a computed handle between two contracts', async () => {
    const token = await wrapperOf('transfer.wrapper', EXTERNAL.tslab);
    const HOLDER = 'contracts/prototypes/GateHolder.sol';
    const first = await deploy('transfer.first', HOLDER, 'GateHolder');
    const second = await deploy('transfer.second', HOLDER, 'GateHolder');
    await call('transfer.faucet', EXTERNAL.tslab, TOKEN_ABI, 'faucet', [TEN_TSLAB]);
    await call('transfer.approve', EXTERNAL.tslab, TOKEN_ABI, 'approve', [token.address, TEN_TSLAB]);
    await call('transfer.wrap', token.address, WRAPPER_ABI, 'wrap', [first.address, TEN_TSLAB]);
    await call('transfer.first-second', first.address, first.abi, 'pass', [token.address, second.address]);
    await call('transfer.second-user', second.address, second.abi, 'pass', [token.address, me]);
    const got = await decryptOwn(token.address);
    // 10e6 units wrapped, halved twice.
    return { pass: got === 2_500_000n, observed: { expected: 2_500_000, decrypted: got } };
  });

  // ---- 6: the official confidential USDC mock

  await check('official-cusdc', 6, 'Wrap into the official cUSDCMock and decrypt the balance', async () => {
    const amount = 1_000n * 1_000_000n;
    const start = await before('cusdc.before', async () => (context.relayer ? decryptOwn(money) : 0n));
    await call('cusdc.mint', EXTERNAL.usdc, TOKEN_ABI, 'mint', [me, amount]);
    await call('cusdc.approve', EXTERNAL.usdc, TOKEN_ABI, 'approve', [money, amount]);
    await call('cusdc.wrap', money, WRAPPER_ABI, 'wrap', [me, amount]);
    const gained = (await decryptOwn(money)) - start;
    return { pass: gained === amount, observed: { wrapped: amount, decrypted: gained } };
  });

  // ---- 5: faucet, mint, wrap and unwrap with public decryption

  async function unwrap(prefix: string, underlying: Address, amount: bigint, get: () => Promise<unknown>) {
    const token = await wrapperOf(`${prefix}.wrapper`, underlying);
    const rate = await read<bigint>(token.address, WRAPPER_ABI, 'rate');
    await get();
    const start = await before(`${prefix}.before`, () => underlyingOf(underlying));
    await call(`${prefix}.approve`, underlying, TOKEN_ABI, 'approve', [token.address, amount]);
    await call(`${prefix}.wrap`, token.address, WRAPPER_ABI, 'wrap', [me, amount]);
    const half = amount / rate / 2n;
    const receipt = await encrypted(
      `${prefix}.unwrap`,
      token.address,
      token.abi,
      'unwrap',
      'uint64',
      half,
      (handle, proof) => [me, me, handle, proof],
    );
    const [event] = parseEventLogs({ abi: token.abi, eventName: 'UnwrapRequested', logs: receipt.logs });
    const request = (event as unknown as { args: { unwrapRequestId: Hex } }).args.unwrapRequestId;
    await send(`${prefix}.finalize`, async () => {
      const { value, proof } = await relayer().publicDecrypt(request);
      const args = [request, value, proof];
      return { to: token.address, data: encodeFunctionData({ abi: token.abi, functionName: 'finalizeUnwrap', args }) };
    });
    const spent = start - (await underlyingOf(underlying));
    return { pass: spent === amount - half * rate, observed: { wrapped: amount, returned: half * rate, spent } };
  }
  await check('unwrap-tslab', 5, 'TSLAB faucet, wrap, unwrap with public decryption', () =>
    unwrap('tslab', EXTERNAL.tslab, TEN_TSLAB, () =>
      call('tslab.faucet', EXTERNAL.tslab, TOKEN_ABI, 'faucet', [TEN_TSLAB]),
    ),
  );
  await check('unwrap-usdc', 5, 'USDCMock mint, wrap, unwrap with public decryption', () =>
    unwrap('usdc', EXTERNAL.usdc, 1_000n * 1_000_000n, () =>
      call('usdc.mint', EXTERNAL.usdc, TOKEN_ABI, 'mint', [me, 1_000n * 1_000_000n]),
    ),
  );

  // ---- 7: the Venus price through our price source

  await check('price-source', 7, 'Venus getPrice(TSLAB) answers and VenusPriceSource behaves as tested', async () => {
    const venus = await read<bigint>(EXTERNAL.oracle, ORACLE_ABI, 'getPrice', [EXTERNAL.tslab]);
    const calendar = await deploy('price.calendar', 'contracts/UsEquityCalendar.sol', 'UsEquityCalendar', [
      PARAMS.dailyWindowH,
      PARAMS.longCloseWindowH,
      true,
    ]);
    const source = await deploy('price.source', 'contracts/VenusPriceSource.sol', 'VenusPriceSource', [
      EXTERNAL.oracle,
      EXTERNAL.tslab,
      calendar.address,
      PARAMS.maxJumpBps,
      PARAMS.jumpConfirmDelay,
      PARAMS.maxUnchangedOpenSeconds,
      true,
    ]);
    // `blockNumber`: a public RPC can answer `latest` from a node that is still a block behind.
    const peek = (blockNumber?: bigint) =>
      publicClient.readContract({
        address: source.address,
        abi: source.abi,
        functionName: 'peek',
        blockNumber,
      }) as Promise<readonly [bigint, boolean, boolean, boolean]>;
    // The override is read right after it is set; a later run finds the recorded answer.
    const plain = await sender.note('price.plain', async () => {
      const [cents, valid, confirmed, stale] = await peek();
      return { cents: String(cents), valid, confirmed, stale };
    });
    const set = await call('price.override', source.address, source.abi, 'setPriceOverride', [12_000n]);
    const raised = await sender.note('price.raised', async () => String((await peek(set.blockNumber))[0]));
    await call('price.end', source.address, source.abi, 'endScenario', []);
    const cents = venus / 10n ** 16n;
    return {
      pass:
        BigInt(plain.cents) === cents &&
        plain.valid &&
        plain.confirmed &&
        !plain.stale &&
        BigInt(raised) === (cents * 12n) / 10n,
      observed: { venusPrice: venus, peekCents: plain.cents, valid: plain.valid, overrideCents: raised },
    };
  });

  if (!records['guest-grant']) {
    records['guest-grant'] = {
      item: 8,
      title: 'One guest faucet grant from the deployed website',
      status: 'deferred',
      reason: 'No website is hosted yet.',
      transactions: [],
    };
    save();
  }
  return { records, stopped };
}

/** Gas price times what the checks still to run are expected to use. */
export function estimateWei(gasPrice: bigint, records: Record<string, GateRecord> = {}): bigint {
  const left = Object.entries(GAS).filter(([id]) => !['pass', 'fail'].includes(records[id]?.status ?? ''));
  return left.reduce((sum, [, gas]) => sum + BigInt(gas) * gasPrice, 0n);
}
