// Runs keeper/src/main.ts for a set number of seconds and then stops it as Ctrl+C would.
//
//   node scripts/keeper-timed.mjs [label] <seconds>
//   RUN_UNTIL=2027-01-05T00:00:00Z node scripts/keeper-timed.mjs
//
// With RUN_UNTIL (deploy/vigil-keeper.service) the end stays put across restarts, and a stop before it exits
// with 1.
//
// The label does nothing here: it lets keeper-day.ps1 find the keepers it started.
//
// Takes KEEPER_PRIVATE_KEY, and only that, from .env if the environment has none; it is never printed.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { endedEarly, runWindow } from './run-window.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { seconds, end } = runWindow(process.env, process.argv.at(-1), Date.now());
if (seconds === 0) {
  console.log(`the run is over (${process.env.RUN_UNTIL})`);
  process.exit(0);
}
if (end !== null) process.env.RUN_ID ||= process.env.RUN_UNTIL;

const env = path.join(root, '.env');
if (!process.env.KEEPER_PRIVATE_KEY && existsSync(env)) {
  const key = readFileSync(env, 'utf8').match(/^KEEPER_PRIVATE_KEY=(\S+)/m)?.[1];
  if (key) process.env.KEEPER_PRIVATE_KEY = key;
}

// The keeper writes its log and status files where it runs.
process.chdir(path.join(root, 'keeper'));
console.log(`pid ${process.pid}, stops at ${new Date(Date.now() + seconds * 1000).toISOString()}`);
setTimeout(() => process.emit('SIGINT', 'SIGINT'), seconds * 1000).unref();
// keeper-day.ps1 holds the request that keeps the laptop awake. Without it this keeper stops, so that the
// task ends and starts both again.
const wrapper = Number(process.env.WRAPPER_PID);
if (wrapper) {
  setInterval(() => {
    try {
      process.kill(wrapper, 0);
    } catch {
      console.log(`the wrapper ${wrapper} is gone`);
      process.emit('SIGINT', 'SIGINT');
    }
  }, 10_000).unref();
}
await import('../keeper/src/main.ts');
process.exit(endedEarly(end, Date.now()) ? 1 : (process.exitCode ?? 0));
