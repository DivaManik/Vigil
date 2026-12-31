// Deploys Vigil to BSC testnet (chain 97, and no other).
//
//   npx hardhat build --build-profile production --no-tests
//   node deploy/testnet.ts
//
// Reads DEPLOYER_PRIVATE_KEY from the environment or from .env (git-ignored). The key is never printed.
// Running it again after a failure continues where it stopped (deploy/state/testnet-d38.json).
//
// The price source follows one of two oracles, chosen with PRICE_ORACLE:
//   board (default)  a new PriceBoard, written by the address in PRICE_WRITER_ADDRESS (an address, no key);
//                    BOARD_PRICE_USD sets its first price, else the Venus testnet price is posted
//   venus            the Venus testnet oracle, with no board
//
// DEPLOYMENT_OUT is where the deployment file goes (default: the website's web/src/lib/chain/deployment.json).
// The record of the transactions and checks is docs/evidence/testnet-deploy-d38.json; the record of the
// deployment before the price board, testnet-deploy.json, is left as it is.
import { mkdirSync, writeFileSync } from 'node:fs';

import { getAddress, parseUnits } from 'viem';

import { loadCli } from './lib/cli.ts';
import { sentRecord } from './lib/record.ts';
import { deployVigil, EXTERNAL } from './testnet-core.ts';

const JOURNAL = 'deploy/state/testnet-d38.json';
const EVIDENCE = 'docs/evidence/testnet-deploy-d38.json';

const cli = await loadCli('DEPLOYER_PRIVATE_KEY');
const choice = process.env.PRICE_ORACLE?.trim() || 'board';
if (choice !== 'board' && choice !== 'venus') throw new Error('PRICE_ORACLE is board or venus.');
const writer = process.env.PRICE_WRITER_ADDRESS?.trim();
if (choice === 'board' && !writer) throw new Error('Set PRICE_WRITER_ADDRESS, or PRICE_ORACLE=venus.');
const first = process.env.BOARD_PRICE_USD?.trim();
const board =
  choice === 'board' ? { writer: getAddress(writer!), ...(first ? { price: parseUnits(first, 18) } : {}) } : undefined;
console.log(`deployer ${cli.account.address}, ${cli.balance} tBNB`);
console.log(`money token: the official cUSDCMock ${EXTERNAL.cusdc}`);

const result = await deployVigil({
  ...cli.context,
  journal: JOURNAL,
  ...(board ? { board } : {}),
  out: process.env.DEPLOYMENT_OUT?.trim() || 'web/src/lib/chain/deployment.json',
  log: (line) => console.log(line),
});

const failed = result.checks.filter((c) => !c.pass);
console.log(`vault ${result.addresses.vault} (block ${result.deployBlock})`);
console.log(`${result.checks.length - failed.length}/${result.checks.length} settings read back as expected`);
for (const f of failed) console.log(`FAIL ${f.check}: expected ${f.expected}, got ${f.actual}`);
if (failed.length > 0) process.exitCode = 1;

const record = await sentRecord({ ...cli.context, journal: JOURNAL });
const evidence = {
  generatedAt: new Date().toISOString(),
  script: 'deploy/testnet.ts',
  chainId: result.chainId,
  deployer: cli.account.address,
  compiler: { version: '0.8.27', buildProfile: 'production', evmVersion: 'cancun', optimizerRuns: 200 },
  note: 'All tokens, the T-bill ledger and the buyer are mocks. No source has been published to an explorer.',
  hcu: 'Every transaction succeeded under the live HCU limits; the chain does not report the HCU used.',
  addresses: result.addresses,
  deployBlock: result.deployBlock,
  checks: result.checks,
  ...record,
};
mkdirSync('docs/evidence', { recursive: true });
writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 2) + '\n');
console.log(`written ${EVIDENCE}: ${record.tbnbSpent} tBNB over ${record.transactions.length} transactions`);

// The relayer SDK keeps the process alive after its work is done.
process.exit(process.exitCode ?? 0);
