// Deploys Vigil to BSC testnet (chain 97, and no other).
//
//   npx hardhat build --build-profile production --no-tests
//   node deploy/testnet.ts
//
// Reads DEPLOYER_PRIVATE_KEY from the environment or from .env (git-ignored). The key is never printed.
// Running it again after a failure continues where it stopped (deploy/state/testnet.json).
import { loadCli } from './lib/cli.ts';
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
