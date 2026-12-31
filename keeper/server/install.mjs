// Puts the keeper and the price writer on the small server, as two systemd user services of the account
// `vigil` (docs/runbook.md). Run from the repository root:
//
//   node keeper/server/install.mjs check                         builds and tries the bundle; no server
//   node keeper/server/install.mjs vigil@<host> <port> <key>     checks, sends and starts both
//
// The addresses come from the deployment record (DEPLOYMENT below), the keys from .env. A key goes only to its
// own file on the server, through ssh's standard input: it is never printed or written here. A keeper key that
// is already on the server stays as it is, and must be the same wallet as the one here.
// What was there before is moved aside, not deleted.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createPublicClient, formatEther, getAddress, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

/** Both stop for good then: the end of judging. */
const RUN_UNTIL = '2027-01-23T12:00:00Z';
const root = path.resolve(import.meta.dirname, '..', '..');
const DEPLOYMENT = process.env.DEPLOYMENT || 'docs/evidence/testnet-deployment-d38.json';
/** Where the two programs look for it in the bundle. */
const BUNDLED = 'web/src/lib/chain/deployment.json';

const fail = (text) => {
  console.error(text);
  process.exit(1);
};
function run(command, args, options = {}) {
  const done = spawnSync(command, args, { maxBuffer: 1 << 28, ...options });
  if (done.error) fail(`${command}: ${done.error.message}`);
  return done;
}

/** What goes to ~/vigil/app, laid out as in the repository. */
function bundle() {
  const stage = mkdtempSync(path.join(tmpdir(), 'vigil-bundle-'));
  const copy = (from, to = from) => cpSync(path.join(root, from), path.join(stage, to), { recursive: true });
  const code = [
    'keeper/src',
    'keeper/package.json',
    'scripts/keeper-timed.mjs',
    'scripts/run-window.mjs',
    'deploy/vigil-keeper.service',
    'deploy/vigil-price-writer.service',
  ];
  const changed = run('git', ['status', '--porcelain', '--', ...code], { cwd: root }).stdout.toString();
  if (changed) fail(`not committed:\n${changed}`);
  for (const file of code) copy(file);
  if (existsSync(path.join(root, DEPLOYMENT))) copy(DEPLOYMENT, BUNDLED);

  // viem and what it needs, at the versions of the lockfile, from the installed packages.
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages;
  const wanted = new Set();
  const take = (name, from) => {
    let base = from;
    while (base && !lock[`${base}/node_modules/${name}`]) {
      base = base.includes('/node_modules/') ? base.slice(0, base.lastIndexOf('/node_modules/')) : '';
    }
    const key = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (!lock[key]) fail(`${name} is not in the lockfile`);
    if (wanted.has(key)) return;
    wanted.add(key);
    const { dependencies = {}, peerDependencies = {}, peerDependenciesMeta = {} } = lock[key];
    const peers = Object.keys(peerDependencies).filter((peer) => !peerDependenciesMeta[peer]?.optional);
    for (const dependency of [...Object.keys(dependencies), ...peers]) take(dependency, key);
  };
  take('viem', '');
  for (const key of wanted) copy(key);
  return stage;
}

/** Each program of the bundle, started without its key: it gets as far as asking for it, so all imports load. */
function tryBundle(stage) {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  for (const [program, asks] of [
    ['keeper/src/main.ts', 'Set KEEPER_PRIVATE_KEY'],
    ['keeper/src/price-writer.ts', 'Set PRICE_WRITER_PRIVATE_KEY'],
  ]) {
    const done = run(process.execPath, [program], { cwd: stage, env });
    if (!done.stderr.toString().includes(asks)) fail(`${program} did not start:\n${done.stderr}`);
    console.log(`${program}: loads from the bundle`);
  }
}

function keys() {
  const text = readFileSync(path.join(root, '.env'), 'utf8');
  const one = (name) => text.match(new RegExp(`^${name}=(0x[0-9a-fA-F]{64})\\s*$`, 'm'))?.[1] ?? fail(`no ${name}`);
  return { keeper: one('KEEPER_PRIVATE_KEY'), writer: one('PRICE_WRITER_PRIVATE_KEY') };
}

/** Reads the testnet only: that the deployment file is the new one and the writer's key is the board's. */
async function preflight(secret) {
  const file = JSON.parse(readFileSync(path.join(root, DEPLOYMENT), 'utf8'));
  for (const name of ['rpcUrl', 'vault', 'deployBlock', 'priceBoard', 'priceSource']) {
    if (!file[name]) fail(`${DEPLOYMENT} has no ${name}: it is not the deployment with the price board`);
  }
  const client = createPublicClient({ transport: http(file.rpcUrl) });
  if ((await client.getChainId()) !== 97) fail('not BSC testnet');
  const abi = parseAbi([
    'function writer() view returns (address)',
    'function priceSource() view returns (address)',
    'function oracle() view returns (address)',
  ]);
  const read = (address, functionName) => client.readContract({ address, abi, functionName });
  const writer = privateKeyToAccount(secret.writer).address;
  const keeper = privateKeyToAccount(secret.keeper).address;
  const same = (a, b, what) => getAddress(a) === getAddress(b) || fail(`${what}: ${a} is not ${b}`);
  same(await read(file.vault, 'priceSource'), file.priceSource, "the vault's price source");
  same(await read(file.priceSource, 'oracle'), file.priceBoard, "the price source's oracle");
  same(await read(file.priceBoard, 'writer'), writer, "the board's writer");
  console.log(`vault ${file.vault} from block ${file.deployBlock}, board ${file.priceBoard}`);
  for (const [who, address] of [
    ['keeper', keeper],
    ['writer', writer],
  ]) {
    const balance = await client.getBalance({ address });
    console.log(`${who} ${address}: ${formatEther(balance)} tBNB`);
    if (balance === 0n) fail(`the ${who} has no tBNB`);
  }
}

const [target, port, identity] = process.argv.slice(2);
if (target !== 'check' && !(target?.startsWith('vigil@') && /^\d+$/.test(port ?? '') && identity)) {
  fail('usage: node keeper/server/install.mjs check | vigil@<host> <port> <key file>');
}

const stage = bundle();
try {
  tryBundle(stage);
  if (target !== 'check') await install();
} finally {
  rmSync(stage, { recursive: true, force: true });
}

async function install() {
  const secret = keys();
  await preflight(secret);

  const ssh = (script, input) => {
    const done = run('ssh', ['-i', identity, '-o', 'IdentitiesOnly=yes', '-p', port, target, `set -eu; ${script}`], {
      input,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'inherit', 'inherit'],
    });
    if (done.status !== 0) fail(`the server step failed (${done.status})`);
  };
  const user = 'export XDG_RUNTIME_DIR=/run/user/$(id -u)';
  const units = 'vigil-price-writer vigil-keeper';

  ssh('test "$(id -un)" = vigil; node --version; rm -rf ~/vigil/app.new; mkdir -p ~/vigil/app.new');
  const archive = run('tar', ['-czf', '-', '.'], { cwd: stage });
  if (archive.status !== 0) fail('tar failed');
  ssh('tar -xzf - -C ~/vigil/app.new', archive.stdout);
  ssh(
    `${user}; systemctl --user stop ${units} 2>/dev/null || true; cd ~/vigil; old=$(date -u +%Y%m%dT%H%M%SZ); ` +
      'if [ -d app ]; then mv app app-$old; fi; if [ -d data ]; then mv data data-$old; fi; ' +
      'mv app.new app; mkdir -m 700 data',
  );

  // $HOME is not expanded in an environment file, so the paths are written out by the server.
  const settings = (name, keep, lines) =>
    ssh(
      `umask 077; cd ~/vigil; { ${keep}; sed "s|@DATA@|$HOME/vigil/data|"; } > ${name}.new; ` +
        `chmod 600 ${name}.new; mv ${name}.new ${name}`,
      lines.join('\n') + '\n',
    );
  const keeperKey = "grep '^KEEPER_PRIVATE_KEY=' keeper.env";
  let held = true;
  if (
    run('ssh', ['-i', identity, '-o', 'IdentitiesOnly=yes', '-p', port, target, `cd ~/vigil && ${keeperKey} -q`]).status
  )
    held = false;
  settings('keeper.env', held ? keeperKey : ':', [
    ...(held ? [] : [`KEEPER_PRIVATE_KEY=${secret.keeper}`]),
    `RUN_UNTIL=${RUN_UNTIL}`,
    'SCHEDULE=safe',
    'DAILY_CAP_TBNB=0.03',
    'LOG_FILE=@DATA@/keeper-log.jsonl',
    'STATUS_FILE=@DATA@/status.json',
    'STATE_FILE=@DATA@/keeper-state.json',
  ]);
  settings('price-writer.env', ':', [
    `PRICE_WRITER_PRIVATE_KEY=${secret.writer}`,
    `RUN_UNTIL=${RUN_UNTIL}`,
    'WRITER_DAILY_CAP_TBNB=0.003',
    'WRITER_STATUS_FILE=@DATA@/writer-status.json',
    'WRITER_STATE_FILE=@DATA@/writer-state.json',
  ]);
  // The wallet of the key on the server, by its address only: it must be the one that was checked and funded.
  const keeper = privateKeyToAccount(secret.keeper).address;
  ssh(
    'cd ~/vigil/app && set -a && . ../keeper.env && set +a && node --input-type=module -e ' +
      `"import {privateKeyToAccount as a} from 'viem/accounts'; ` +
      `if (a(process.env.KEEPER_PRIVATE_KEY).address !== '${keeper}') { console.error('the keeper key on the server ` +
      `is another wallet'); process.exit(1) } console.log('keeper key on the server: ${keeper}')"`,
  );
  ssh(
    `${user}; mkdir -p ~/.config/systemd/user; cp ~/vigil/app/deploy/vigil-*.service ~/.config/systemd/user/; ` +
      `systemctl --user daemon-reload; systemctl --user enable --now ${units}; sleep 90; ` +
      `journalctl --user -u vigil-price-writer -u vigil-keeper -n 20 --no-pager || true; ` +
      `cat ~/vigil/data/writer-status.json ~/vigil/data/status.json || true; systemctl --user is-active ${units}`,
  );
}
