// The live checks of docs/gates.md, "Check first on testnet", items 1 to 7. Throwaway prototypes only.
//
//   npx hardhat build --no-tests
//   node scripts/live-gates.ts
//
// Reads DEPLOYER_PRIVATE_KEY from .env (git-ignored) and never prints it. Chain 97 only. It prints the
// tBNB it expects to need first. Run it again after a failure or a top-up: finished checks are kept in
// docs/evidence/live-gates.json and sent transactions in deploy/state/live-gates.json.
import { existsSync, readFileSync } from 'node:fs';

import { createWalletClient, formatEther, http, type Hex } from 'viem';
import { bscTestnet } from 'viem/chains';

import { loadCli } from '../deploy/lib/cli.ts';
import { estimateWei, runGates, type Relayer } from './live-gates-core.ts';
import { relayerWithPublic } from './relayer.ts';

/** The one wallet the owner funds for this; any other key is refused. */
const WALLET = '0x9b5208D4c5AEdd02698B2E29d1d6F09764a91ac8';
const OUT = 'docs/evidence/live-gates.json';

const cli = await loadCli('DEPLOYER_PRIVATE_KEY');
const { account, balance } = cli;
const { publicClient } = cli.context;
if (account.address !== WALLET) throw new Error(`The key in .env is not that of ${WALLET}.`);

const earlier = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')).checks : {};
const gasPrice = await publicClient.getGasPrice();
const estimate = estimateWei(gasPrice, earlier);
console.log(`wallet ${account.address}: ${balance} tBNB`);
console.log(`expected for the checks left: ${formatEther(estimate)} tBNB at ${gasPrice} wei a gas`);

const relayer: Relayer = await relayerWithPublic(publicClient);
// The website's own wrapper of @zama-fhe/sdk, with the packages installed in web/. Imported by URL so that
// the root type check does not follow it into the website's copy of viem.
interface WebsiteFhe {
  encrypt(type: string, values: bigint[], contract: Hex, user: Hex): Promise<{ handles: Hex[]; proof: Hex }>;
  permit(contracts: Hex[]): Promise<void>;
  decrypt(items: { handle: Hex; contract: Hex }[]): Promise<bigint[]>;
}
const { sdkFactory } = (await import(new URL('../web/src/lib/chain/fhe.ts', import.meta.url).href)) as {
  sdkFactory(setup: unknown): (wallet: unknown, options: { remember: boolean }) => Promise<WebsiteFhe>;
};
const walletClient = createWalletClient({
  account,
  chain: bscTestnet,
  transport: http(process.env.RPC_URL || undefined),
});
const website = await sdkFactory({ publicClient })(walletClient, { remember: false });

const { records, stopped } = await runGates({
  publicClient,
  account,
  journal: 'deploy/state/live-gates.json',
  out: OUT,
  relayer,
  websiteSdk: {
    encrypt: (values, contract, user) =>
      // The website's SDK names the types euint8, euint64 and so on.
      website.encrypt(
        `e${values[0]!.type}` as 'euint64',
        values.map((v) => v.value),
        contract,
        user,
      ),
    async decrypt(handles: Hex[], contract) {
      await website.permit([contract]);
      return website.decrypt(handles.map((handle) => ({ handle, contract })));
    },
  },
  log: (line) => console.log(line),
});
const bad = Object.values(records).filter((r) => r.status === 'fail' || r.status === 'error');
console.log(`${OUT}: ${bad.length} not passing${stopped ? ', stopped for lack of tBNB' : ''}`);
if (bad.length > 0 || stopped) process.exitCode = 1;

// The SDKs' worker threads keep Node alive after the last check.
process.exit(process.exitCode ?? 0);
