// Runs the keeper until SIGINT or SIGTERM. Configuration: see README.md.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { addSpend, maySpend, mayTest } from './budget.ts';
import { type Deployment, readConfig } from './config.ts';
import { newState, runCycle, safeMessage } from './cycle.ts';
import { loadState, saveState } from './state.ts';
import { loop } from './loop.ts';
import { writeStatus } from './status.ts';
import { viemChain } from './viem-chain.ts';

const deploymentFile =
  process.env.DEPLOYMENT_FILE || new URL('../../web/src/lib/chain/deployment.json', import.meta.url);
const config = readConfig(
  process.env,
  existsSync(deploymentFile) ? (JSON.parse(readFileSync(deploymentFile, 'utf8')) as Deployment) : undefined,
);
const account = privateKeyToAccount(config.privateKey);
const transport = http(config.rpcUrl);
const id = await createPublicClient({ transport }).getChainId();
const network = defineChain({
  id,
  name: `chain ${id}`,
  nativeCurrency: { name: 'native', symbol: 'native', decimals: 18 },
  rpcUrls: { default: { http: [config.rpcUrl] } },
});
const client = createPublicClient({ chain: network, transport, pollingInterval: 1_000 });
const wallet = createWalletClient({ account, chain: network, transport });
/** One JSON line per event of this run: the evidence of a long run is made from it. */
function record(entry: Record<string, unknown>) {
  try {
    const line = JSON.stringify({ time: new Date().toISOString(), ...entry }, (_, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    appendFileSync(config.logFile, `${line}\n`);
  } catch (error) {
    console.error(`log file: ${safeMessage(error)}`);
  }
}
const balance = () => client.getBalance({ address: account.address }).catch(() => null);
const state = newState(config.fromBlock);
const seconds = () => Math.floor(Date.now() / 1000);
const chain = viemChain(client, wallet, config.vault, (sent) => {
  record({ type: 'sent', ...sent });
  state.spent = addSpend(state.spent, sent.gasUsed * sent.gasPrice, seconds(), state.charging);
});
const options = {
  ...config,
  safe: config.schedule === 'safe' ? { routine: config.routine, interval: config.intervalMs / 1000 } : undefined,
  maySpend: (urgent: boolean) => maySpend(state.spent, config.dailyCap, urgent, seconds()),
  mayTest: () => mayTest(state.spent, config.testCap, seconds()),
};
loadState(config.stateFile, config.vault, state);
for (const who of config.knownVaults) state.positions.add(who);
let toldHistory: bigint | null = null;

const stop = new AbortController();
const stopped = () => stop.signal.aborted;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // The first signal lets the transaction in flight finish; a second one ends at once.
    if (stopped()) process.exit(1);
    console.log(`${signal}: stopping after the current step`);
    stop.abort();
  });
}

const status = {
  keeper: account.address,
  chainId: id,
  vault: config.vault,
  startedAt: new Date().toISOString(),
  lastRunAt: null as string | null,
  lastRunFinishedAt: null as string | null,
  balanceTbnb: null as string | null,
  /** The wallet is below LOW_BALANCE_TBNB or cannot pay for a tick: top it up. */
  lowGas: false,
  spentTodayTbnb: '0',
  dailyCapTbnb: formatEther(config.dailyCap),
  /** Something was due and the daily cap held it back. */
  capReached: false,
  /** The same for test switches, which have a budget of their own: `testsPaused` when a check was held back. */
  testSpentTodayTbnb: '0',
  dailyTestCapTbnb: formatEther(config.testCap),
  testsPaused: false,
  /** Vaults that are due and were not checked, for the cap or for want of gas: **nobody is watching them.** */
  leftOut: [] as string[],
  positions: 0,
  lenders: 0,
  completed: 0,
  skipped: 0,
  lastError: null as string | null,
  lastErrorAt: null as string | null,
  stopped: false,
};

/** The status file must never end the keeper. */
function report() {
  try {
    writeStatus(config.statusFile, status);
  } catch (error) {
    console.error(`status file: ${safeMessage(error)}`);
  }
}

console.log(
  `keeper ${account.address} on chain ${id}: reads every ${config.intervalMs / 1000} s, schedule ${config.schedule}, ` +
    `daily cap ${formatEther(config.dailyCap)}`,
);
report();
record({
  type: 'start',
  // The same for every restart within one run (scripts/keeper-day.ps1).
  runId: process.env.RUN_ID || undefined,
  chainId: id,
  keeper: account.address,
  vault: config.vault,
  pollSeconds: config.intervalMs / 1000,
  schedule: config.schedule,
  routineSeconds: config.routine,
  heartbeatSeconds: config.heartbeat,
  followUps: config.followUps,
  longCloseFollowUps: config.longCloseFollowUps,
  dailyCapTbnb: formatEther(config.dailyCap),
  // Anything the reader of this run has to know, such as a setting that is not the default.
  note: process.env.RUN_NOTE || undefined,
  balance: await balance(),
});
let first = true;
let low = false;
let capped = false;
await loop(
  async () => {
    status.lastRunAt = new Date().toISOString();
    report();
    try {
      const result = await runCycle(chain, state, options, stopped);
      if (state.historyFrom !== null && state.historyFrom !== toldHistory) {
        toldHistory = state.historyFrom;
        console.warn(`the node has no logs before block ${toldHistory}: older vaults must be in KNOWN_VAULTS`);
        record({ type: 'history-pruned', from: toldHistory });
      }
      saveState(config.stateFile, config.vault, state);
      status.completed = result.completed;
      status.skipped = result.skipped;
      for (const error of result.errors) console.error(error);
      // With nothing due the flag says nothing about the wallet, so only a send brings it back.
      const stillLow = result.lowBalance || (low && result.reasons.length === 0);
      if (stillLow !== low) {
        low = stillLow;
        console.warn(
          low
            ? 'the wallet cannot pay for another tick: nothing is sent until it is topped up'
            : 'the wallet can pay again',
        );
        record({ type: low ? 'balance-low' : 'balance-ok', balance: await balance() });
      }
      // As with the wallet: a read with nothing due says nothing about the cap.
      const nowCapped = result.capReached || (capped && result.reasons.length === 0 && !options.maySpend(false));
      if (nowCapped !== capped) {
        capped = nowCapped;
        console.warn(capped ? 'the daily spending cap is reached' : 'below the daily spending cap again');
        record({ type: capped ? 'cap-reached' : 'cap-cleared', spentToday: state.spent.wei });
      }
      const held = await balance();
      status.balanceTbnb = held === null ? status.balanceTbnb : formatEther(held);
      status.lowGas = low || (held !== null && held < config.lowBalance);
      status.capReached = capped;
      const out = !mayTest(state.spent, config.testCap, seconds());
      // As with the other cap: a read with nothing held back says nothing, unless the budget is back.
      status.testsPaused = result.testsPaused || (status.testsPaused && (out || result.reasons.length === 0));
      status.testSpentTodayTbnb = formatEther(addSpend(state.spent, 0n, seconds()).test ?? 0n);
      status.leftOut = result.leftOut;
      status.spentTodayTbnb = formatEther(addSpend(state.spent, 0n, seconds()).wei);
      record({ type: 'poll', reasons: result.reasons, errors: result.errors.length, balance: held });
      if (first || result.reasons.length > 0) {
        first = false;
        const why = result.reasons.length > 0 ? ` (${[...new Set(result.reasons)].join(', ')})` : '';
        console.log(
          `run: ${result.completed} of ${state.positions.size} vaults ticked${why}, ${result.skipped} without a price`,
        );
      }
      if (result.errors.length > 0) {
        status.lastError = result.errors.at(-1)!;
        status.lastErrorAt = new Date().toISOString();
      }
    } catch (error) {
      status.lastError = safeMessage(error);
      status.lastErrorAt = new Date().toISOString();
      console.error(status.lastError);
    }
    status.lastRunFinishedAt = new Date().toISOString();
    status.positions = state.positions.size;
    status.lenders = state.lenders.size;
    report();
  },
  config.intervalMs,
  stop.signal,
);
status.stopped = true;
report();
record({ type: 'stop', balance: await balance() });
