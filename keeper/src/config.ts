// Settings come from the environment; vault, block and RPC may come from the deployment file instead.
// The key only ever comes from the environment, and is never written or repeated anywhere.
import { getAddress, parseEther } from 'viem';
import type { Address } from './chain.ts';

export interface Config {
  privateKey: `0x${string}`;
  rpcUrl: string;
  vault: Address;
  /** Block the vault was deployed in: events are read from here. */
  fromBlock: bigint;
  /** How often public data is read. */
  intervalMs: number;
  /** `safe`: the safe price per vault (safe.ts). `every`: a tick on every public change (schedule.ts). */
  schedule: 'safe' | 'every';
  /** Seconds between two routine checks under `safe`. */
  routine: number;
  /** Seconds. */
  heartbeat: number;
  followUps: number;
  longCloseFollowUps: number;
  /** Most the keeper spends on gas in one UTC day, in wei. */
  dailyCap: bigint;
  /** Below this balance, in wei, the status file says the keeper is low on gas. */
  lowBalance: bigint;
  /** The most spent in a UTC day on checks a test switch asked for, apart from `dailyCap`. */
  testCap: bigint;
  /** A test switch's check is sent only while the wallet holds this much beside its own cost. */
  keepForReal: bigint;
  logFile: string;
  logRange: bigint;
  lendersPerCycle: number;
  statusFile: string;
  /** Where the vaults and lenders found so far are kept. */
  stateFile: string;
  /** Owners to tick even if the node no longer has the logs of their opening. */
  knownVaults: Address[];
}

/** What deploy/testnet.ts writes (web/src/lib/chain/deployment.json). */
export interface Deployment {
  chainId: number;
  rpcUrl: string;
  vault: string;
  deployBlock?: number;
}

export function readConfig(env: Record<string, string | undefined>, deployment?: Deployment): Config {
  const file: Record<string, string> = {};
  if (deployment) file.RPC_URL = deployment.rpcUrl;
  if (deployment?.vault) {
    file.VAULT_ADDRESS = deployment.vault;
    // The block belongs to that vault only.
    const same = (env.VAULT_ADDRESS?.trim() || deployment.vault).toLowerCase() === deployment.vault.toLowerCase();
    if (same && deployment.deployBlock) file.FROM_BLOCK = String(deployment.deployBlock);
  }
  const need = (name: string, shape: RegExp) => {
    const value = env[name]?.trim() || file[name];
    if (!value) throw new Error(`Set ${name}.`);
    if (!shape.test(value)) throw new Error(`${name} is not in the expected form.`);
    return value;
  };
  const whole = (name: string, fallback: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number.`);
    return value;
  };
  const coin = (name: string, fallback: string) => {
    const value = env[name]?.trim() || fallback;
    if (!/^\d+(\.\d{1,18})?$/.test(value) || parseEther(value) === 0n)
      throw new Error(`${name} must be an amount above 0.`);
    return parseEther(value);
  };
  const followUps = whole('FOLLOW_UPS', 15);
  const knownVaults = (env.KNOWN_VAULTS ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (knownVaults.some((v) => !/^0x[0-9a-fA-F]{40}$/.test(v))) {
    throw new Error('KNOWN_VAULTS must be addresses separated by commas.');
  }
  const schedule = env.SCHEDULE?.trim() || 'safe';
  if (schedule !== 'safe' && schedule !== 'every') throw new Error('SCHEDULE must be safe or every.');
  return {
    schedule,
    routine: whole('ROUTINE_SECONDS', 259_200),
    privateKey: need('KEEPER_PRIVATE_KEY', /^0x[0-9a-fA-F]{64}$/) as `0x${string}`,
    rpcUrl: need('RPC_URL', /^https?:\/\/\S+$/),
    vault: need('VAULT_ADDRESS', /^0x[0-9a-fA-F]{40}$/) as Address,
    fromBlock: BigInt(need('FROM_BLOCK', /^\d+$/)),
    intervalMs: whole('INTERVAL_SECONDS', 60) * 1000,
    heartbeat: whole('HEARTBEAT_SECONDS', 21_600),
    followUps,
    longCloseFollowUps: whole('FOLLOW_UPS_LONG_CLOSE', followUps),
    dailyCap: coin('DAILY_CAP_TBNB', '0.03'),
    testCap: coin('DAILY_TEST_CAP_TBNB', '0.02'),
    keepForReal: coin('TEST_KEEPS_TBNB', '0.03'),
    lowBalance: coin('LOW_BALANCE_TBNB', '0.01'),
    logFile: env.LOG_FILE || 'keeper-log.jsonl',
    logRange: BigInt(whole('LOG_RANGE', 5000)),
    lendersPerCycle: whole('LENDERS_PER_CYCLE', 5),
    statusFile: env.STATUS_FILE || 'status.json',
    stateFile: env.STATE_FILE || 'keeper-state.json',
    // As the events spell them, or a vault named by hand would be counted twice.
    knownVaults: knownVaults.map((v) => getAddress(v.toLowerCase())),
  };
}
