// Runs keeper/src/main.ts for a set number of seconds and then stops it as Ctrl+C would.
//
//   node scripts/keeper-timed.mjs [label] <seconds>
//
// The label does nothing here: it lets keeper-day.ps1 find the keepers it started.
//
// Takes KEEPER_PRIVATE_KEY, and only that, from .env if the environment has none; it is never printed.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const seconds = Number(process.argv.at(-1));
if (!(seconds > 0)) throw new Error('Usage: node scripts/keeper-timed.mjs [label] <seconds>');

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
process.exit(process.exitCode ?? 0);
