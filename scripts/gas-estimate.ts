// How much tBNB the testnet needs, from gas measured on local forks of BSC testnet. Sends nothing.
//
//   VIGIL_FORK=1 npx hardhat run scripts/gas-estimate.ts     (about half an hour: every read is remote)
//
// Writes docs/evidence/gas-estimate.json. Ticks are measured on the local FHEVM mock (chain 31337); the
// deployment is also measured as chain 97, where FHE calls run Zama's real contracts, to compare.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { encodeFunctionData, formatEther, createPublicClient, http, parseEther, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { artifact } from '../deploy/lib/artifacts.ts';
import { createSender } from '../deploy/lib/send.ts';
import { deployVigil, EXTERNAL, TOKEN_ABI, WRAPPER_ABI } from '../deploy/testnet-core.ts';
import { forkBlock, forkSetup, RPC } from '../deploy/test/fork.ts';
import { fork97Setup, NO_RELAYER } from '../deploy/test/fork97.ts';
import { runStory } from './story.ts';

const OUT = 'docs/evidence/gas-estimate.json';
const KEEPER_DAYS = 20;
const CYCLES_PER_DAY = 288; // one every 300 s
/** web/src/lib/guest/shared.ts and limits: what one guest is sent, and the default grants a day. */
const GAS_GRANT = parseEther('0.004');
const GUESTS_PER_DAY = 50;
/** Testnet gas is cheap and has moved before; the recommendation is for this many times today's price. */
const PRICE_MARGIN = 3n;

const gasOfJournal = (file: string): Record<string, number> => {
  const { steps } = JSON.parse(readFileSync(file, 'utf8')) as { steps: Record<string, { done?: Hex }> };
  return Object.fromEntries(Object.entries(steps).flatMap(([key, s]) => (s.done ? [[key, s.done]] : []))) as never;
};

const gasPrice = await createPublicClient({ transport: http(RPC) }).getGasPrice();

async function receipts(
  client: { getTransactionReceipt(a: { hash: Hex }): Promise<{ gasUsed: bigint }> },
  file: string,
) {
  const out: Record<string, number> = {};
  for (const [key, hash] of Object.entries(gasOfJournal(file) as unknown as Record<string, Hex>)) {
    out[key.replace(/:\d+$/, '')] = Number((await client.getTransactionReceipt({ hash })).gasUsed);
  }
  return out;
}
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

console.log('deploying as chain 97, up to the first encrypted step');
const real = await fork97Setup();
await deployVigil(real.context).catch((error: Error) => {
  if (!error.message.includes(NO_RELAYER)) throw error;
});
const real97 = await receipts(real.publicClient, real.context.journal);

console.log('deploying on the mock');
const env = await forkSetup();
const deployed = await deployVigil(env.context());
const deployment = await receipts(env.publicClient, env.context().journal);

console.log('running the story');
const config = await env.fhevm.getCoprocessorConfig(env.account.address);
const journal = path.join(env.dir, 'story.json');
const evidence = await runStory({
  publicClient: env.publicClient,
  account: env.account,
  fhe: env.fhe,
  journal,
  deployment: env.out,
  acl: config.ACLAddress as Hex,
  stranger: privateKeyToAccount(generatePrivateKey()),
  chainId: 31337,
});
if (!evidence.passed) throw new Error('The story did not pass on the fork; its gas is not used.');
const story = await receipts(env.publicClient, journal);

console.log('one guest, then one keeper cycle over their vault');
const vault = deployed.addresses.vault;
const vaultAbi = artifact('contracts/VigilVault.sol').abi;
const guest = privateKeyToAccount(generatePrivateKey());
await env.provider.request({
  method: 'hardhat_setBalance',
  params: [guest.address, `0x${parseEther('1').toString(16)}`],
});
const sender = createSender({ publicClient: env.publicClient, account: guest, journal: path.join(env.dir, 'g.json') });
const call = (
  key: string,
  to: Hex,
  abi: typeof TOKEN_ABI | typeof WRAPPER_ABI,
  functionName: string,
  args: unknown[],
) => sender.send(key, async () => ({ to, data: encodeFunctionData({ abi, functionName, args } as never) }));
const encrypted = (functionName: string, type: 'uint8' | 'uint64', values: bigint[]) =>
  sender.send(functionName, async () => {
    const input = await env.fhe.encrypt(
      values.map((value) => ({ type, value })),
      vault,
      guest.address,
    );
    return {
      to: vault,
      data: encodeFunctionData({ abi: vaultAbi, functionName, args: [...input.handles, input.proof] }),
    };
  });
const amount = 10n * 10n ** 18n;
const stock = deployed.addresses.stockWrapper;
const until = Number((await env.publicClient.getBlock()).timestamp) + 86_400;
await call('faucet', EXTERNAL.tslab, TOKEN_ABI, 'faucet', [amount]);
await call('approve', EXTERNAL.tslab, TOKEN_ABI, 'approve', [stock, amount]);
await call('wrap', stock, WRAPPER_ABI, 'wrap', [guest.address, amount]);
await call('setOperator', stock, WRAPPER_ABI, 'setOperator', [vault, until]);
await encrypted('openVault', 'uint8', [0n, 0n, 0n]);
await encrypted('deposit', 'uint64', [10_000_000n]);
const calendarAbi = artifact('contracts/UsEquityCalendar.sol').abi;
const keeper = createSender({
  publicClient: env.publicClient,
  account: env.account,
  journal: path.join(env.dir, 'k.json'),
});
const asKeeper = (key: string, to: Hex, abi: typeof vaultAbi, functionName: string, args: unknown[]) =>
  keeper.send(key, async () => ({ to, data: encodeFunctionData({ abi, functionName, args }) }));
await asKeeper('session', deployed.addresses.calendar, calendarAbi, 'forceSession', [1]);
await encrypted('borrow', 'uint64', [1_000_000_000n]);
const guestGas = await receipts(env.publicClient, path.join(env.dir, 'g.json'));
for (const step of ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish']) {
  await asKeeper(step, vault, vaultAbi, step, [guest.address]);
}
await asKeeper('accrueLedger', deployed.addresses.ledger, artifact('contracts/TBillLedger.sol').abi, 'accrue', []);
await asKeeper('accrueLender', vault, vaultAbi, 'accrueLender', [env.account.address]);
const keeperGas = await receipts(env.publicClient, path.join(env.dir, 'k.json'));
delete keeperGas.session;

const tick = sum(keeperGas) - keeperGas.accrueLedger! - keeperGas.accrueLender!;
const perCycle = keeperGas.accrueLedger! + keeperGas.accrueLender!; // once per cycle, one lender
const wei = (gas: number) => BigInt(Math.round(gas)) * gasPrice;
const eth = (value: bigint) => Number(formatEther(value));
const keeperFor = (vaults: number) => wei(KEEPER_DAYS * CYCLES_PER_DAY * (vaults * tick + perCycle));
const grantTotal = GAS_GRANT * BigInt(GUESTS_PER_DAY * KEEPER_DAYS);
const deployGas = sum(deployment);
const storyGas = sum(story);
const total = (vaults: number, guests: bigint) => wei(deployGas + storyGas) + keeperFor(vaults) + guests;

const compared = Object.keys(real97).filter((k) => deployment[k] !== undefined);
const estimate = {
  generatedAt: new Date().toISOString(),
  script: 'scripts/gas-estimate.ts',
  forkBlock: await forkBlock(),
  gasPriceWei: String(gasPrice),
  gas: {
    deploymentAndSeeds: deployGas,
    evidenceRun: storyGas,
    oneTickFiveTransactions: tick,
    perKeeperCycleBesidesTicks: perCycle,
    guestJourney: sum(guestGas),
    byStep: { deployment, evidenceRun: story, guest: guestGas, keeper: keeperGas },
    asChain97: Object.fromEntries(compared.map((k) => [k, { chain97: real97[k], mock: deployment[k] }])),
  },
  tbnb: {
    deploymentAndSeeds: eth(wei(deployGas)),
    evidenceRun: eth(wei(storyGas)),
    keeper20Days: Object.fromEntries([1, 5, 20].map((n) => [`${n} open vaults`, eth(keeperFor(n))])),
    guestGrants20DaysAtTheDailyLimit: eth(grantTotal),
    perGuestGrant: eth(GAS_GRANT),
    guestJourneyCost: eth(wei(sum(guestGas))),
  },
  totalTbnb: {
    'today price, 5 open vaults, 100 guests': eth(total(5, GAS_GRANT * 100n)),
    'recommended: 3x price for our own transactions, 5 open vaults, 100 guests': eth(
      total(5, 0n) * PRICE_MARGIN + GAS_GRANT * 100n,
    ),
    'worst case: 3x price, 20 open vaults, the guest limit used every day': eth(
      total(20, 0n) * PRICE_MARGIN + grantTotal,
    ),
  },
  confidence: [
    'Gas was measured on forks, not on testnet: deployment as chain 97 against the real FHE host contracts and on the mock; ticks and the guest only on the mock, which also does cleartext bookkeeping.',
    'Gas price is what testnet asked at the time of this run; it is the largest uncertainty.',
    'The keeper grows with every open vault it ticks every 5 minutes, idle or not, so the number of guests who open a vault decides the total.',
  ],
};
mkdirSync('docs/evidence', { recursive: true });
writeFileSync(OUT, JSON.stringify(estimate, null, 2) + '\n');
console.log(JSON.stringify({ tbnb: estimate.tbnb, total: estimate.totalTbnb }, null, 2));
console.log(`written ${OUT}`);
