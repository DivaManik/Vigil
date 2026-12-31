// The website's chain adapter tests: builds the harness in web/chain, starts its local mock chain, runs
// `npm run test:chain` in web/, and stops the chain again. Local only.
// Port 8545 must be free: the SDK's local preset, which the website encrypts with, has that address built in.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const harness = path.join(root, 'web', 'chain');
const hardhat = path.join(root, 'node_modules', 'hardhat', 'dist', 'src', 'cli.js');
const env = { ...process.env, HARDHAT_DISABLE_TELEMETRY_PROMPT: 'true' };
const RPC = 'http://127.0.0.1:8545';

function run(args, cwd) {
  const { status } = spawnSync(process.execPath, args, { cwd, env, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}

const answers = () =>
  fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
  }).then(
    (response) => response.ok,
    () => false,
  );

if (await answers()) {
  console.error(`Something already answers on ${RPC}; stop it first.`);
  process.exit(1);
}
run(['prepare.mjs'], harness);
run([hardhat, 'build'], harness);

const chain = spawn(process.execPath, [hardhat, 'node'], { cwd: harness, env, stdio: ['ignore', 'ignore', 'inherit'] });
let status;
try {
  // The first start takes minutes on a Windows drive seen from WSL, seconds on a Linux disk.
  for (let i = 0; !(await answers()); i++) {
    if (i === 600 || chain.exitCode !== null) throw new Error('the local chain did not start');
    await sleep(1000);
  }
  const vitest = path.join(root, 'web', 'node_modules', 'vitest', 'vitest.mjs');
  status = spawnSync(process.execPath, [vitest, 'run', '-c', 'vitest.chain.config.ts'], {
    cwd: path.join(root, 'web'),
    env,
    stdio: 'inherit',
  }).status;
} finally {
  chain.kill();
}
process.exit(status ?? 1);
