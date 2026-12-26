// Runs Slither over every product contract (everything in contracts/ except prototypes/).
// Fails on any High or Medium finding beyond those triaged in slither-accepted.json (reasons there and
// in docs/slither.md). Extra arguments are passed to Slither.
//
// Needs slither-analyzer and solc 0.8.27 from solc-select, installed once per machine:
//   python3 -m venv .cache/slither-venv
//   .cache/slither-venv/bin/pip install -r scripts/quality/slither-requirements.txt
//   VIRTUAL_ENV="$PWD/.cache/slither-venv" .cache/slither-venv/bin/solc-select install 0.8.27
// Without that directory, `slither` and solc-select are taken from PATH (as in CI).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const sources = readdirSync('contracts', { recursive: true })
  .map((file) => String(file).replaceAll('\\', '/'))
  .filter((file) => file.endsWith('.sol') && !file.startsWith('prototypes/'))
  .sort();

// One entry file that imports them all, so Slither sees the whole product in one compilation.
mkdirSync('.cache/slither', { recursive: true });
writeFileSync(
  '.cache/slither/All.sol',
  ['pragma solidity ^0.8.27;', ...sources.map((file) => `import "../../contracts/${file}";`), ''].join('\n'),
);

const venv = path.resolve('.cache/slither-venv');
const local = existsSync(path.join(venv, 'bin/slither'));
const env = { ...process.env, SOLC_VERSION: '0.8.27' };
if (local) {
  env.VIRTUAL_ENV = venv;
  env.PATH = `${path.join(venv, 'bin')}${path.delimiter}${env.PATH}`;
}

const remaps = ['@fhevm/', '@openzeppelin/', 'encrypted-types/'].map((name) => `${name}=node_modules/${name}`);
const report = '.cache/slither/report.json';
rmSync(report, { force: true });
const result = spawnSync(
  'slither',
  [
    '.cache/slither/All.sol',
    '--solc-remaps',
    remaps.join(' '),
    '--solc-args',
    '--optimize --evm-version cancun --allow-paths .',
    '--filter-paths',
    'node_modules,contracts/prototypes',
    '--json',
    report,
    '--fail-none',
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit', env },
);
if (result.error || result.status !== 0 || !existsSync(report)) {
  console.error(`Slither did not run: ${result.error?.message ?? `exit code ${result.status}`}`);
  process.exit(1);
}

// "detector Contract.function" -> findings of High or Medium impact.
const found = new Map();
for (const finding of JSON.parse(readFileSync(report, 'utf8')).results.detectors ?? []) {
  if (finding.impact !== 'High' && finding.impact !== 'Medium') continue;
  // FHE.allow, allowThis and allowTransient only return the handle they were given.
  if (finding.check === 'unused-return' && / ignores return value by FHE\.(allow|allowThis|allowTransient)\(/.test(finding.description))
    continue;
  const element = finding.elements.find((item) => item.type === 'function') ?? finding.elements[0];
  const contract = element.type_specific_fields?.parent?.name ?? '';
  const key = `${finding.check} ${contract}.${element.name}`;
  found.set(key, [...(found.get(key) ?? []), finding]);
}

const accepted = JSON.parse(readFileSync('scripts/quality/slither-accepted.json', 'utf8'));
let failed = false;
let total = 0;
for (const [key, findings] of found) {
  total += findings.length;
  const allowed = accepted[key]?.count ?? 0;
  if (findings.length > allowed) {
    failed = true;
    console.error(`\nNOT TRIAGED: ${key} (${findings.length} found, ${allowed} accepted)`);
    for (const finding of findings) console.error(finding.description);
  }
}
for (const [key, entry] of Object.entries(accepted)) {
  if ((found.get(key)?.length ?? 0) < entry.count) console.log(`Note: fewer findings than accepted for ${key}.`);
}
console.log(`\nHigh and Medium findings: ${total}; ${failed ? 'some are NOT triaged' : 'all triaged'}.`);
process.exit(failed ? 1 : 0);
