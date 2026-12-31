// Nobody waits for ever: a wait before anything is sent ends with "nothing was sent" and a fresh start, and once
// a transaction is out those words never appear.
import { custom } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAIN_PROBLEMS } from "../src/content/copy.ts";
import { CHAIN } from "../src/lib/chain/chain.ts";
import { ChainVigilClient } from "../src/lib/chain/client.ts";
import type { Fhe } from "../src/lib/chain/fhe.ts";
import { guestWallets } from "../src/lib/guest/client.ts";

const never = () => new Promise<never>(() => {});
const HANDLE = `0x${"11".repeat(32)}` as const;
const VALUES: Record<string, unknown> = {
  demoMode: false, rate: 1n, isOperator: true, isOpen: true, inPreCloseWindow: false, strictTargetActive: false,
  peek: [40_000n, true, true, false], positionOf: { open: false }, lenderOf: `0x${"00".repeat(32)}`,
  balanceOf: 0n, phaseOf: 0, runCount: 0n, paused: false, lenderPaused: false, layer1Pending: false, lastMoved: HANDLE,
};

let sent: number;
let built: number;
let disposed: number;

function client(fhe: Partial<Fhe>, operator = true) {
  const publicClient = {
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "isOperator" ? operator : functionName in VALUES ? VALUES[functionName] : `0x${"22".repeat(20)}`,
    getBlock: async () => ({ timestamp: 0n }),
    getBalance: async () => 10n ** 18n,
    simulateContract: async () => ({}),
    waitForTransactionReceipt: async () => ({ status: "success", blockNumber: 1n }),
  };
  const transport = custom({
    async request({ method }: { method: string }) {
      if (method === "eth_chainId") return `0x${CHAIN.id.toString(16)}`;
      if (method === "eth_sendRawTransaction") return (sent++, HANDLE);
      if (method === "eth_getBlockByNumber") return { baseFeePerGas: "0x1", number: "0x1", timestamp: "0x1" };
      if (["eth_estimateGas", "eth_gasPrice", "eth_maxPriorityFeePerGas"].includes(method)) return "0x5208";
      if (method === "eth_getTransactionCount") return "0x0";
      throw new Error(`method ${method} does not exist`);
    },
  }, { retryCount: 0 });
  return new ChainVigilClient({
    vault: `0x${"33".repeat(20)}`, chain: CHAIN, rpcUrl: "http://unused", publicClient: publicClient as never, transport,
    limits: { hide: 40, sign: 80, read: 40 },
    fhe: async () => {
      built++;
      return {
        encrypt: async () => ({ handles: [HANDLE, HANDLE, HANDLE], proof: "0x00" }),
        permit: async () => {},
        decrypt: async (items) => items.map(() => 1n),
        dispose: () => void disposed++,
        ...fhe,
      };
    },
  });
}

const refused = (reason: string) => ({ status: "refused", reason });
const choices = { trigger: 1, share: 1, caution: 0 } as const;

beforeEach(() => {
  guestWallets.forgetAll();
  sent = built = disposed = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("a loan while the market is closed", () => {
  const closed = (lastSession: bigint) => ({ isOpen: false, previousSessionClose: 100n, lastClose: [39_000n, lastSession] });
  afterEach(() => {
    VALUES.isOpen = true;
  });

  it("is refused before anything is hidden when tonight's close was not recorded", async () => {
    Object.assign(VALUES, closed(99n));
    const vigil = client({});
    await vigil.tryAsGuest();
    expect(await vigil.borrow(1n)).toEqual(refused(CHAIN_PROBLEMS.noClosingPrice));
    expect([sent, built]).toEqual([0, 0]);
  });

  it("is sent when it was, and the close is what the screen counts with", async () => {
    Object.assign(VALUES, closed(100n));
    const vigil = client({});
    await vigil.tryAsGuest();
    expect(await vigil.borrow(1n)).toEqual({ status: "done" });
    expect(vigil.getState()!.market.closePriceCents).toBe(39_000n);
  });
});

describe("a wait with nothing sent", () => {
  it("ends, says nothing was sent, and the next press starts afresh", async () => {
    let stuck = true;
    const vigil = client({ encrypt: () => (stuck ? never() : Promise.resolve({ handles: [HANDLE, HANDLE, HANDLE], proof: "0x00" })) });
    await vigil.tryAsGuest();
    expect(await vigil.openVault(choices)).toEqual(refused(CHAIN_PROBLEMS.notPrepared));
    expect(CHAIN_PROBLEMS.notPrepared).toContain("nothing was sent");
    expect([sent, built, disposed]).toEqual([0, 1, 1]);
    expect(vigil.getState()!.working).toBeUndefined();
    stuck = false;
    expect(await vigil.openVault(choices)).toEqual({ status: "done" });
    expect([sent, built]).toEqual([1, 2]);
  });

  it("sends nothing even if the abandoned work finishes later", async () => {
    let finish!: () => void;
    const late = new Promise<{ handles: `0x${string}`[]; proof: `0x${string}` }>((resolve) => {
      finish = () => resolve({ handles: [HANDLE, HANDLE, HANDLE], proof: "0x00" });
    });
    const vigil = client({ encrypt: () => late });
    await vigil.tryAsGuest();
    await vigil.openVault(choices);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toBe(0);
  });

  it("says the same when hiding fails outright", async () => {
    const vigil = client({ encrypt: () => Promise.reject(new Error("worker died")) });
    await vigil.tryAsGuest();
    expect(await vigil.borrow(1n)).toEqual(refused(CHAIN_PROBLEMS.notPrepared));
    expect(sent).toBe(0);
  });

  it("ends a signature that never comes back", async () => {
    const vigil = client({ permit: never });
    await vigil.tryAsGuest();
    expect(await vigil.borrow(1n)).toEqual(refused(CHAIN_PROBLEMS.notPrepared));
  });

  it("ends showing the numbers too", async () => {
    const vigil = client({ permit: never });
    await vigil.tryAsGuest();
    await expect(vigil.reveal()).rejects.toThrow(CHAIN_PROBLEMS.relayer);
  });
});

describe("once a transaction is out", () => {
  it("never says nothing was sent when a later step gets stuck", async () => {
    const vigil = client({ encrypt: never }, false); // the permission for the vault is sent first
    await vigil.tryAsGuest();
    expect(await vigil.deposit(1n)).toEqual(refused(CHAIN_PROBLEMS.partSent));
    expect(CHAIN_PROBLEMS.partSent).not.toContain("nothing was sent");
    expect(sent).toBe(1);
  });

  it("ends the wait for the result and says it was sent", async () => {
    const vigil = client({ decrypt: never });
    await vigil.tryAsGuest();
    expect(await vigil.borrow(1n)).toEqual(refused(CHAIN_PROBLEMS.sentUnread));
    expect(sent).toBe(1);
  });
});
