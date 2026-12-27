// Deploys Vigil to BSC testnet (chain 97, and no other).
//
//   npx hardhat build --build-profile production --no-tests
//   node deploy/testnet.ts
//
// Reads DEPLOYER_PRIVATE_KEY from the environment or from .env (git-ignored). The key is never printed.
// Running it again after a failure continues where it stopped (deploy/state/testnet.json).
import { mkdirSync, writeFileSync } from 'node:fs';

import { loadCli } from './lib/cli.ts';
import { sentRecord } from './lib/record.ts';
import { deployVigil, EXTERNAL } from './testnet-core.ts';

const cli = await loadCli('DEPLOYER_PRIVATE_KEY');
console.log(`deployer ${cli.account.address}, ${cli.balance} tBNB`);
console.log(`money token: the official cUSDCMock ${EXTERNAL.cusdc}`);

const result = await deployVigil({
  ...cli.context,
  journal: 'deploy/state/testnet.json',
  out: 'web/src/lib/chain/deployment.json',
  log: (line) => console.log(line),
});

const failed = result.checks.filter((c) => !c.pass);
console.log(`vault ${result.addresses.vault} (block ${result.deployBlock})`);
console.log(`${result.checks.length - failed.length}/${result.checks.length} settings read back as expected`);
for (const f of failed) console.log(`FAIL ${f.check}: expected ${f.expected}, got ${f.actual}`);
if (failed.length > 0) process.exitCode = 1;

const record = await sentRecord({ ...cli.context, journal: 'deploy/state/testnet.json' });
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
writeFileSync('docs/evidence/testnet-deploy.json', JSON.stringify(evidence, null, 2) + '\n');
console.log(
  `written docs/evidence/testnet-deploy.json: ${record.tbnbSpent} tBNB over ${record.transactions.length} transactions`,
);

// The relayer SDK keeps the process alive after its work is done.
process.exit(process.exitCode ?? 0);
