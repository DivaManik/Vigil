// M-13: runs the whole story on the deployed contracts on BSC testnet and writes
// docs/evidence/testnet-run.json with a transaction link per step.
//
//   node deploy/testnet.ts     (first)
//   node scripts/evidence.ts   (do not run the keeper on the same vault meanwhile)
//
// Reads DEPLOYER_PRIVATE_KEY from the environment or .env; it is never printed.
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { loadCli } from '../deploy/lib/cli.ts';
import { runStory } from './story.ts';

/** Zama's ACL on chain 97 (@fhevm/solidity ZamaConfig). */
const ACL = '0x9Adac873Ae2f737AF011f0778305Cff0B220ac36';

const cli = await loadCli('DEPLOYER_PRIVATE_KEY');
console.log(`wallet ${cli.account.address}, ${cli.balance} tBNB`);

const evidence = await runStory({
  ...cli.context,
  journal: 'deploy/state/story.json',
  deployment: 'web/src/lib/chain/deployment.json',
  acl: ACL,
  stranger: privateKeyToAccount(generatePrivateKey()),
  out: 'docs/evidence/testnet-run.json',
  log: (line) => console.log(line),
});
if (!evidence.passed) process.exitCode = 1;

// The relayer SDK keeps the process alive after its work is done.
process.exit(process.exitCode ?? 0);
