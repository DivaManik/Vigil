// The browser's side: it makes the guest wallet, keeps the key here, and sends the server the address only.
import { type Chain, createPublicClient, createWalletClient, http, type Transport } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { GUEST_ROUTE, type GuestProblem, type GuestResponse, STOCK_GRANT, TSLAB, TSLAB_ABI } from "./shared.ts";

export const WALLETS_STORAGE = "vigil.guest.wallets";
export const ACTIVE_STORAGE = "vigil.guest.active";
/** The single key kept before the browser could hold several. */
const OLD_KEY_STORAGE = "vigil.guest.key";

interface Saved {
  key: `0x${string}`;
  funded?: boolean;
}
interface Wallets {
  list: Saved[];
  active: number;
}

/** Used when storage is blocked: the wallets then last as long as the tab. */
let memory: Wallets = { list: [], active: 0 };

/** Which kind of wallet was chosen last, so that a reload brings back that one and no other. */
const KIND_STORAGE = "vigil.wallet.kind";
/** "none": disconnected on purpose, so a reload brings back no wallet. */
export type WalletKind = "guest" | "own" | "none";
let kind: WalletKind | null = null;
export function lastUsed(): WalletKind | null {
  try {
    return localStorage.getItem(KIND_STORAGE) as WalletKind | null;
  } catch {
    return kind;
  }
}
export function used(next: WalletKind) {
  kind = next;
  try {
    localStorage.setItem(KIND_STORAGE, next);
  } catch {
    // blocked: memory holds it
  }
}

function load(): Wallets {
  try {
    const old = localStorage.getItem(OLD_KEY_STORAGE);
    const list = JSON.parse(localStorage.getItem(WALLETS_STORAGE) ?? "null") as Saved[] | null;
    const active = Number(localStorage.getItem(ACTIVE_STORAGE));
    if (!list && old) {
      const taken: Wallets = { list: [{ key: old as `0x${string}` }], active: 0 };
      save(taken);
      return taken;
    }
    return { list: list ?? [], active: list?.[active] ? active : 0 };
  } catch {
    return memory;
  }
}
function save(next: Wallets) {
  memory = next;
  try {
    localStorage.setItem(WALLETS_STORAGE, JSON.stringify(next.list));
    localStorage.setItem(ACTIVE_STORAGE, String(next.active));
    localStorage.removeItem(OLD_KEY_STORAGE);
  } catch {
    // blocked: memory holds them
  }
}

export type GuestState =
  | { state: "idle" | "asking" | "funded" }
  | { state: "problem"; reason: GuestProblem | "stock" };
export type GuestStatus = GuestState & { address: `0x${string}` | null };

const NONE: GuestStatus = { state: "idle", address: null };
const states = new Map<string, GuestState>();
const listeners = new Set<() => void>();
let snapshot: GuestStatus = NONE;

/** Re-reads which wallet is selected and tells the listeners. */
function publish() {
  const { list, active } = load();
  const saved = list[active];
  if (!saved) snapshot = NONE;
  else {
    const address = privateKeyToAccount(saved.key).address;
    snapshot = { ...(states.get(address) ?? { state: saved.funded ? "funded" : "idle" }), address };
  }
  listeners.forEach((l) => l());
}
function setState(address: string, next: GuestState) {
  states.set(address, next);
  publish();
}

/** The status of the selected guest wallet. */
export const guestStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  get: () => snapshot,
  /** Disconnected: what was said about a wallet goes. One still being funded is left to finish. */
  leave() {
    for (const [address, said] of states) if (said.state !== "asking") states.set(address, { state: "idle" });
    const { list, active } = load();
    const wallet = list[active];
    const address = wallet && privateKeyToAccount(wallet.key).address;
    if (address && !states.has(address)) states.set(address, { state: "idle" });
    publish();
  },
  /** A wallet brought back after a reload: its address is known again, with no message and no request. */
  restored() {
    const saved = load();
    const wallet = saved.list[saved.active];
    if (wallet) setState(privateKeyToAccount(wallet.key).address, { state: "idle" });
  },
};

/** The test-only wallets this browser keeps. Their keys are never put in a request. */
export const guestWallets = {
  count: () => load().list.length,
  active: () => load().active,
  funded: (index: number) => !!load().list[index]?.funded,
  account: (index: number) => privateKeyToAccount(load().list[index]!.key),
  address: (index: number) => privateKeyToAccount(load().list[index]!.key).address,
  /** Makes a wallet and selects it. */
  create() {
    const { list } = load();
    save({ list: [...list, { key: generatePrivateKey() }], active: list.length });
    publish();
  },
  select(index: number) {
    const { list } = load();
    if (!list[index]) return;
    save({ list, active: index });
    publish();
  },
  /** Drops every wallet. For tests: the site has no button for it. */
  forgetAll() {
    memory = { list: [], active: 0 };
    states.clear();
    kind = null;
    try {
      [WALLETS_STORAGE, ACTIVE_STORAGE, OLD_KEY_STORAGE, KIND_STORAGE].forEach((k) => localStorage.removeItem(k));
    } catch {
      // blocked: nothing stored
    }
    publish();
  },
};

/** The selected wallet, made first if this browser has none. */
export function guestAccount() {
  if (!load().list.length) guestWallets.create();
  const { list, active } = load();
  return privateKeyToAccount(list[active]!.key);
}

export interface GuestDeps {
  request?: typeof fetch;
  transport?: Transport;
  chain?: Chain;
}

/**
 * Asks for test gas and shares for the selected wallet; where the server sent gas only, the wallet calls the
 * faucet itself. A wallet that was funded before is not asked for again.
 */
export async function fundGuest({ request = fetch, transport = http("https://bsc-testnet-rpc.publicnode.com"), chain = bscTestnet }: GuestDeps = {}) {
  const account = guestAccount();
  const { address } = account;
  const { list, active } = load();
  // Funded on an earlier visit: nothing is asked for, and nothing says that something has just arrived.
  if (list[active]!.funded && !states.has(address)) return setState(address, { state: "idle" });
  if (list[active]!.funded || states.get(address)?.state === "asking") return publish();
  const problem = (reason: GuestProblem | "stock") => setState(address, { state: "problem", reason });
  setState(address, { state: "asking" });
  let reply: GuestResponse;
  try {
    const response = await request(GUEST_ROUTE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address }),
      // The server waits for up to three transactions; past this, something is stuck.
      signal: AbortSignal.timeout(180_000),
    });
    reply = (await response.json()) as GuestResponse;
  } catch {
    return problem("rpc");
  }
  if (!reply.ok) return problem(reply.reason);
  if (reply.stock === "self") {
    try {
      const reader = createPublicClient({ chain, transport });
      await reader.waitForTransactionReceipt({ hash: reply.gasHash });
      const wallet = createWalletClient({ account, chain, transport });
      const hash = await wallet.writeContract({ address: TSLAB, abi: TSLAB_ABI, functionName: "faucet", args: [STOCK_GRANT] });
      if ((await reader.waitForTransactionReceipt({ hash })).status !== "success") throw new Error("reverted");
    } catch {
      return problem("stock");
    }
  }
  const now = load(); // the selection may have changed while waiting
  save({ ...now, list: now.list.map((w) => (privateKeyToAccount(w.key).address === address ? { ...w, funded: true } : w)) });
  setState(address, { state: "funded" });
}
