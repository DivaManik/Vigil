// Everything comes from the environment. The key is never written or repeated anywhere.
import type { Address } from "./chain.ts";

export interface Config {
  privateKey: `0x${string}`;
  rpcUrl: string;
  vault: Address;
  /** Block the vault was deployed in: events are read from here. */
  fromBlock: bigint;
  intervalMs: number;
  logRange: bigint;
  lendersPerCycle: number;
  statusFile: string;
}

export function readConfig(env: Record<string, string | undefined>): Config {
  const need = (name: string, shape: RegExp) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Set ${name}.`);
    if (!shape.test(value)) throw new Error(`${name} is not in the expected form.`);
    return value;
  };
  const whole = (name: string, fallback: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number.`);
    return value;
  };
  return {
    privateKey: need("KEEPER_PRIVATE_KEY", /^0x[0-9a-fA-F]{64}$/) as `0x${string}`,
    rpcUrl: need("RPC_URL", /^https?:\/\/\S+$/),
    vault: need("VAULT_ADDRESS", /^0x[0-9a-fA-F]{40}$/) as Address,
    fromBlock: BigInt(need("FROM_BLOCK", /^\d+$/)),
    intervalMs: whole("INTERVAL_SECONDS", 300) * 1000,
    logRange: BigInt(whole("LOG_RANGE", 5000)),
    lendersPerCycle: whole("LENDERS_PER_CYCLE", 5),
    statusFile: env.STATUS_FILE || "status.json",
  };
}
