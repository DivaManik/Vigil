// Runs the keeper until SIGINT or SIGTERM. Configuration: see README.md.
import { existsSync, readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { type Deployment, readConfig } from './config.ts';
import { newState, runCycle, safeMessage } from './cycle.ts';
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
const chain = viemChain(client, wallet, config.vault);
const state = newState(config.fromBlock);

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

console.log(`keeper ${account.address} on chain ${id}, every ${config.intervalMs / 1000} s`);
report();
await loop(
  async () => {
    status.lastRunAt = new Date().toISOString();
    report();
    try {
      const result = await runCycle(chain, state, config, stopped);
      status.completed = result.completed;
      status.skipped = result.skipped;
      for (const error of result.errors) console.error(error);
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
    console.log(`run: ${status.completed} of ${status.positions} vaults ticked, ${status.skipped} without a price`);
  },
  config.intervalMs,
  stop.signal,
);
status.stopped = true;
report();
