// The server side of the guest wallet (F-19, G6, T-26). It receives an address, never a key.
import { createHmac } from "node:crypto";
import { type Account, type Chain, type PublicClient, type Transport, type WalletClient, getAddress, isAddress, parseEther } from "viem";
import type { Limit, LimitStore } from "./limits.ts";
import { GAS_GRANT, type GuestProblem, type GuestResponse, STOCK_GRANT, TSLAB, TSLAB_ABI } from "./shared.ts";

/** Grants per UTC day. The IP limit leaves room for a tester who needs several guest wallets, or a shared address. */
export const DEFAULT_LIMITS = { perAddress: 1, perIp: 10, total: 50 };
export type DailyLimits = typeof DEFAULT_LIMITS;

/** GUEST_LIMIT_PER_ADDRESS, _PER_IP and _TOTAL. Anything but a whole number keeps the default; 0 stops grants. */
export function dailyLimitsFromEnv(env: Record<string, string | undefined>): DailyLimits {
  const read = (name: string, fallback: number) => (/^\d{1,6}$/.test(env[name]?.trim() ?? "") ? Number(env[name]) : fallback);
  return {
    perAddress: read("GUEST_LIMIT_PER_ADDRESS", DEFAULT_LIMITS.perAddress),
    perIp: read("GUEST_LIMIT_PER_IP", DEFAULT_LIMITS.perIp),
    total: read("GUEST_LIMIT_TOTAL", DEFAULT_LIMITS.total),
  };
}
/** What the faucet account keeps above a grant, to pay for its own three transactions. */
const GAS_MARGIN = parseEther("0.001");

export interface GuestFaucetDeps {
  publicClient: PublicClient<Transport, Chain>;
  walletClient: WalletClient<Transport, Chain, Account>;
  store: LimitStore;
  /** Secret used to hash IP addresses; raw addresses are never stored. */
  ipSalt: string;
  dailyLimits?: DailyLimits;
  now?: () => number;
}

export function answer(body: GuestResponse): Response {
  const status = body.ok ? 200 : { empty: 503, limit: 429, rpc: 502, "not-set-up": 503, "bad-request": 400 }[body.reason];
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
const refuse = (reason: GuestProblem) => answer({ ok: false, reason });

/**
 * The caller's address as the hosting proxy reports it: x-real-ip, else the last x-forwarded-for entry
 * (the one the nearest proxy added). IPv6 is cut to its /64, since one user holds a whole /64.
 */
export function clientIp(headers: Headers): string {
  const ip = (headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",").at(-1) ?? "").trim().toLowerCase();
  if (!ip.includes(":") || ip.includes(".")) return ip || "unknown";
  const [head = "", tail] = ip.split("::");
  const groups = head.split(":").filter(Boolean);
  if (tail !== undefined) {
    const end = tail.split(":").filter(Boolean);
    groups.push(...Array<string>(Math.max(0, 8 - groups.length - end.length)).fill("0"), ...end);
  }
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

/** For the operator's log. The first line of the node's message; it holds no key. */
const report = (what: string, error: unknown) => console.error(`guest faucet: ${what}: ${String((error as Error).message ?? error).split("\n")[0]}`);

/** A send that the node rejected for its nonce, because another instance used it, is safe to repeat. */
async function sendWithRetry<T>(send: () => Promise<T>, tries = 3): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (tries > 1 && /nonce too low|underpriced|nonce provided .* lower|txpool is full/i.test(String(error))) {
      if (/txpool is full/i.test(String(error))) await new Promise((resolve) => setTimeout(resolve, 2_000));
      return sendWithRetry(send, tries - 1);
    }
    throw error;
  }
}

export function createGuestFaucet({ publicClient, walletClient, store, ipSalt, dailyLimits = DEFAULT_LIMITS, now = Date.now }: GuestFaucetDeps) {
  // One grant at a time per instance, so that its own nonces do not collide.
  let queue: Promise<unknown> = Promise.resolve();
  const account = walletClient.account;

  async function confirmed(hash: `0x${string}`) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 30_000 });
    if (receipt.status !== "success") throw new Error("transaction reverted");
  }

  async function grant(guest: `0x${string}`, limits: Limit[]): Promise<Response> {
    let gasHash: `0x${string}`;
    try {
      // A wrong RPC URL must never make the server spend on another chain.
      if ((await publicClient.getChainId()) !== 97) {
        await store.release(limits);
        return refuse("not-set-up");
      }
      if ((await publicClient.getBalance({ address: account.address })) < GAS_GRANT + GAS_MARGIN) {
        await store.release(limits);
        return refuse("empty");
      }
      gasHash = await sendWithRetry(() => walletClient.sendTransaction({ to: guest, value: GAS_GRANT }));
    } catch (error) {
      report("grant not sent", error);
      await store.release(limits); // nothing was sent
      return refuse("rpc");
    }
    // From here on tBNB has left the faucet, so the limits stay used whatever happens.
    try {
      await confirmed(gasHash);
    } catch (error) {
      report("grant not confirmed", error);
      return refuse("rpc");
    }
    try {
      // The Venus faucet mints to its caller, so the server mints and forwards. Simulate first.
      const call = { address: TSLAB, abi: TSLAB_ABI, account } as const;
      await publicClient.simulateContract({ ...call, functionName: "faucet", args: [STOCK_GRANT] });
      await confirmed(await sendWithRetry(() => walletClient.writeContract({ address: TSLAB, abi: TSLAB_ABI, functionName: "faucet", args: [STOCK_GRANT] })));
      await confirmed(await sendWithRetry(() => walletClient.writeContract({ address: TSLAB, abi: TSLAB_ABI, functionName: "transfer", args: [guest, STOCK_GRANT] })));
      return answer({ ok: true, gasHash, stock: "sent" });
    } catch {
      return answer({ ok: true, gasHash, stock: "self" });
    }
  }

  return async function POST(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
    const address = body?.address;
    if (typeof address !== "string" || !isAddress(address)) return refuse("bad-request");

    const day = Math.floor(now() / 86_400_000);
    const ip = createHmac("sha256", ipSalt).update(`${day}:${clientIp(request.headers)}`).digest("hex").slice(0, 32);
    const limits: Limit[] = [
      { key: `guest:${day}:to:${address.toLowerCase()}`, max: dailyLimits.perAddress },
      { key: `guest:${day}:ip:${ip}`, max: dailyLimits.perIp },
      { key: `guest:${day}:total`, max: dailyLimits.total },
    ];
    try {
      if (!(await store.reserve(limits, 2 * 86_400))) return refuse("limit");
    } catch {
      return refuse("rpc"); // without the counters nothing is sent
    }
    const run = queue.then(() => grant(getAddress(address), limits));
    queue = run.catch(() => {});
    return run.catch(() => refuse("rpc"));
  };
}
