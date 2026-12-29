// The live checks of docs/gates.md, "Check first on testnet", items 1 to 7. Throwaway prototypes only.
//
//   npx hardhat build --no-tests
//   node scripts/live-gates.ts
//
// Reads DEPLOYER_PRIVATE_KEY from .env (git-ignored) and never prints it. Chain 97 only. It prints the
// tBNB it expects to need first. Run it again after a failure or a top-up: finished checks are kept in
// docs/evidence/live-gates.json and sent transactions in deploy/state/live-gates.json.
import { existsSync, readFileSync } from 'node:fs';

import { formatEther } from 'viem';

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
const { records, stopped } = await runGates({
  publicClient,
  account,
  journal: 'deploy/state/live-gates.json',
  out: OUT,
  relayer,
  log: (line) => console.log(line),
});
const bad = Object.values(records).filter((r) => r.status === 'fail' || r.status === 'error');
console.log(`${OUT}: ${bad.length} not passing${stopped ? ', stopped for lack of tBNB' : ''}`);
if (bad.length > 0 || stopped) process.exitCode = 1;

// The SDKs' worker threads keep Node alive after the last check.
process.exit(process.exitCode ?? 0);
