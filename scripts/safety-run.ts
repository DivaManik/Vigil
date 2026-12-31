// M-14 and M-15 on BSC testnet: pause and savings on the deployed vault, then the price jump guard on a
// throwaway deployment with a mock oracle. Resumable; run it again after a failure.
//
//   node scripts/safety-run.ts   (after deploy/testnet.ts and scripts/evidence.ts, keeper stopped)
//
// Reads DEPLOYER_PRIVATE_KEY from the environment or .env; it is never printed.
import { loadCli } from '../deploy/lib/cli.ts';
import { runJump } from './jump.ts';
import { runSafety } from './safety.ts';

const cli = await loadCli('DEPLOYER_PRIVATE_KEY');
console.log(`wallet ${cli.account.address}, ${cli.balance} tBNB`);
const log = (line: string) => console.log(line);

const safety = await runSafety({
  ...cli.context,
  journal: 'deploy/state/safety.json',
  deployment: 'web/src/lib/chain/deployment.json',
  out: 'docs/evidence/testnet-safety.json',
  log,
});
const jump = await runJump({
  ...cli.context,
  stateDir: 'deploy/state',
  out: 'docs/evidence/testnet-jump-guard.json',
  log,
});
if (!safety.passed || !jump.passed) process.exitCode = 1;

// The relayer SDK keeps the process alive after its work is done.
process.exit(process.exitCode ?? 0);
