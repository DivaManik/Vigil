// What a wallet answered, in words a person can act on. Kept apart from React so it can be tested on its own.
import { toHex, type Chain } from "viem";
import { CHAIN_SWITCH_PROBLEMS, WALLET_PROBLEMS } from "../content/copy.ts";

export interface Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

/** Wallet libraries wrap the wallet's own error, so the code can sit one or more levels down. */
export function errorCode(error: unknown): number | undefined {
  let e = error as { code?: unknown; cause?: unknown; data?: { originalError?: { code?: unknown } } } | undefined;
  for (let depth = 0; e && depth < 6; depth++) {
    if (e.data?.originalError?.code === 4902) return 4902;
    if (typeof e.code === "number") return e.code;
    e = e.cause as typeof e;
  }
  return undefined;
}

/** A person cannot read a wallet's window and press Cancel this fast: a quicker "no" came from the wallet itself. */
export const AT_ONCE_MS = 500;

/** Why no account came back. `tookMs` is how long the wallet took to answer. */
export function connectProblem(error: unknown, wallet: string, tookMs: number): string {
  const code = errorCode(error);
  if (code === 4001) return tookMs < AT_ONCE_MS ? WALLET_PROBLEMS.turnedDown(wallet) : WALLET_PROBLEMS.refused;
  if (code === -32002) return WALLET_PROBLEMS.pending(wallet);
  if (code === 4100) return WALLET_PROBLEMS.locked(wallet);
  return WALLET_PROBLEMS.failed(wallet);
}

/**
 * Put the wallet on the site's network, adding it first if the wallet does not know it.
 * Returns what to tell the person, or null when the wallet is on the right network.
 */
export async function moveToChain(provider: Provider, chain: Chain, wallet: string, network: string): Promise<string | null> {
  const chainId = toHex(chain.id);
  const there = async () => Number(await provider.request({ method: "eth_chainId" })) === chain.id;
  const swap = () => provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  let added = false;
  try {
    if (await there()) return null;
    try {
      await swap();
    } catch (e) {
      if (errorCode(e) !== 4902) throw e;
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId,
            chainName: chain.name,
            nativeCurrency: chain.nativeCurrency,
            rpcUrls: chain.rpcUrls.default.http,
            blockExplorerUrls: chain.blockExplorers ? [chain.blockExplorers.default.url] : undefined,
          },
        ],
      });
      added = true;
      // Some wallets add a network without moving to it.
      if (!(await there())) await swap();
    }
    if (!(await there())) return CHAIN_SWITCH_PROBLEMS.failed(wallet, network);
  } catch (e) {
    const code = errorCode(e);
    if (code === 4001) return CHAIN_SWITCH_PROBLEMS.refused(network);
    if (code === -32002) return WALLET_PROBLEMS.pending(wallet);
    return CHAIN_SWITCH_PROBLEMS.failed(wallet, network);
  }
  return added ? allowAgain(provider, wallet) : null;
}

/**
 * MetaMask (13.61) refuses every signature and transaction (error 4100) on a network the site has just added,
 * until the site is allowed again. So ask once more; MetaMask shows its connect window a second time.
 */
async function allowAgain(provider: Provider, wallet: string): Promise<string | null> {
  try {
    await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
    return null;
  } catch (e) {
    // A wallet without this request has nothing to renew.
    return errorCode(e) === -32601 ? null : CHAIN_SWITCH_PROBLEMS.unconfirmed(wallet);
  }
}
