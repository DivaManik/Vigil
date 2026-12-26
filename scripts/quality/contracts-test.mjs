// Runs the Solidity tests, the node:test contract tests and the offline deployment tests, leaving out the fork
// tests (*.fork.test.ts), which need a public RPC. `--coverage` adds Hardhat's coverage report.
// The plaintext Solidity fork test skips itself unless VIGIL_FORK=1.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// deploy/test's fork suites skip themselves unless VIGIL_FORK=1, so only its offline tests run here.
const files = ['test', 'deploy/test']
  .flatMap((dir) =>
    readdirSync(dir, { recursive: true }).map((file) => path.posix.join(dir, String(file).replaceAll('\\', '/'))),
  )
  .filter((file) => file.endsWith('.t.sol') || (file.endsWith('.test.ts') && !/(^|[./])fork\.test\.ts$/.test(file)))
  .sort();

const manifest = createRequire(path.resolve('package.json')).resolve('hardhat/package.json');
const cli = path.join(path.dirname(manifest), 'dist/src/cli.js');
const env = { ...process.env };
delete env.VIGIL_FORK;
const result = spawnSync(process.execPath, [cli, 'test', ...process.argv.slice(2), ...files], {
  stdio: 'inherit',
  env,
});
process.exit(result.status ?? 1);
