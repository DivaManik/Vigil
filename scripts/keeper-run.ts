// Records the continuous keeper run in docs/evidence/testnet-run.json, and saves its log beside it.
//
//   node scripts/keeper-run.ts [log file, default keeper/keeper-log.jsonl]
//
// It only reads the log: nothing is sent and no key is read. It writes nothing unless the last run in the log
// is on chain 97, at least 24 hours long and without a hole.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { lastRun, summariseRun, writeRun } from './keeper-run-core.ts';

const lines = readFileSync(process.argv[2] ?? 'keeper/keeper-log.jsonl', 'utf8')
  .trim()
  .split('\n');
const run = summariseRun(lines);
console.log(
  `chain ${run.chainId}, ${run.hours} h, longest gap ${run.longestGapSeconds} s, ${run.ticks} ticks, ${run.tbnbUsed} tBNB`,
);
if (run.passed) {
  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync('docs/evidence/keeper-run.jsonl', `${lastRun(lines).join('\n')}\n`);
  writeRun('docs/evidence/testnet-run.json', run);
  console.log('written docs/evidence/testnet-run.json and keeper-run.jsonl');
} else {
  console.log('not written: needs chain 97, 24 hours and no hole');
  process.exitCode = 1;
}
