// Turns what a wallet, an RPC node, a contract or Zama's relayer throws into a sentence for the screen.
import { CHAIN_PROBLEMS as SAY } from "../../content/copy.ts";

interface Thrown {
  name?: string;
  code?: unknown;
  message?: string;
  details?: string;
  cause?: unknown;
  data?: { errorName?: string };
}

/** The error and everything it wraps. */
function chainOf(error: unknown) {
  const all: Thrown[] = [];
  for (let e = error as Thrown | undefined; e && all.length < 12; e = e.cause as Thrown | undefined) all.push(e);
  return all;
}

const CONTRACT: Record<string, string> = {
  PriceNotUsable: SAY.priceNotUsable,
  NoClosingPrice: SAY.noClosingPrice,
  ActionPaused: SAY.paused,
  VaultAlreadyOpen: SAY.vaultOpen,
  VaultNotOpen: SAY.noVault,
  DemoOnly: SAY.demoOnly,
  DemoDisabled: SAY.demoOnly,
  TickOutOfOrder: SAY.stalePlan,
  PlanExpired: SAY.stalePlan,
  PlanStillFresh: SAY.stalePlan,
};

/** A wait that ran out of time. */
export class NoAnswer extends Error {
  override name = "NoAnswer";
}

/** The work's result, or NoAnswer. Whatever the work does later is ignored, so nothing may hang on it. */
export function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new NoAnswer(`no answer in ${ms} ms`)), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** The node refused to take the transaction into its pool: it was not sent, so sending it again is safe. */
export function isBusy(error: unknown) {
  return chainOf(error).some((e) => /txpool is full/i.test(`${e.message ?? ""} ${e.details ?? ""}`));
}

export async function retryWhenBusy<T>(send: () => Promise<T>, waitMs = 3_000, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await send();
    } catch (error) {
      if (i >= tries || !isBusy(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/** A sentence for any failure: what happened and what to do next. A library's own words never reach the screen. */
export function sentence(error: unknown): string {
  const known = explain(error);
  if (known) return known;
  const all = chainOf(error);
  if (all.some((e) => e.name === "WaitForTransactionReceiptTimeoutError")) return SAY.slow;
  if (all.some((e) => e.name === "ContractFunctionRevertedError" || /revert/i.test(`${e.message ?? ""} ${e.details ?? ""}`))) return SAY.reverted;
  return SAY.unknown;
}

/** null when this is not a failure the site knows how to explain. */
export function explain(error: unknown): string | null {
  const all = chainOf(error);
  const any = (test: (e: Thrown) => boolean) => all.some(test);
  const text = all.map((e) => `${e.message ?? ""} ${e.details ?? ""}`).join(" ");
  if (any((e) => e.code === 4001 || e.code === "SIGNING_REJECTED" || e.name === "UserRejectedRequestError")) return SAY.rejected;
  // EIP-1193 "unauthorized": the wallet will not sign for this site until it is connected again.
  if (any((e) => e.code === 4100)) return SAY.notAllowed;
  const custom = all.find((e) => e.data?.errorName && CONTRACT[e.data.errorName]);
  if (custom) return CONTRACT[custom.data!.errorName!]!;
  if (any((e) => e.name === "InsufficientFundsError") || /insufficient funds|enough funds|exceeds the balance of the account/i.test(text)) return SAY.noGas;
  if (any((e) => e.name === "ChainMismatchError")) return SAY.wrongNetwork;
  if (any((e) => ["RELAYER_REQUEST_FAILED", "ENCRYPTION_FAILED", "DECRYPTION_FAILED"].includes(e.code as string) || e.name === "NoAnswer")) {
    return SAY.relayer;
  }
  if (isBusy(error)) return SAY.busy;
  if (any((e) => e.name === "HttpRequestError" || e.name === "TimeoutError")) return SAY.rpc;
  return null;
}
