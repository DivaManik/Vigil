// @vitest-environment jsdom
// After a reload the guest wallet this browser already has is connected again by itself: no press, no faucet
// request, private values sealed. Not so for someone whose own wallet was used last. A "reload" is a new adapter
// over the same storage.
import { act, cleanup, render, screen } from "@testing-library/react";
import { createWalletClient, custom } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Borrow } from "../src/components/borrow.tsx";
import { Demo } from "../src/components/demo.tsx";
import { History } from "../src/components/history.tsx";
import { Privacy } from "../src/components/privacy.tsx";
import { CHAIN } from "../src/lib/chain/chain.ts";
import { ChainVigilClient } from "../src/lib/chain/client.ts";
import { fundGuest, guestStore, guestWallets } from "../src/lib/guest/client.ts";
import { VigilProvider } from "../src/lib/vigil/context.tsx";
import { PreviewVigilClient } from "../src/lib/vigil/preview.ts";
import { WalletProvider } from "../src/lib/wallet.tsx";

vi.mock("next/navigation", () => ({ usePathname: () => "/demo", useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/sky.js", () => ({ sky: () => {}, startSky: async () => {} }));

const HANDLE = `0x${"11".repeat(32)}`;
const VALUES: Record<string, unknown> = {
  demoMode: false, rate: 1n, isOperator: true, isOpen: true, inPreCloseWindow: false, strictTargetActive: false,
  peek: [40_000n, true, true, false], positionOf: { open: true }, lenderOf: `0x${"00".repeat(32)}`,
  balanceOf: 0n, phaseOf: 0, runCount: 0n, paused: false, lenderPaused: false,
};

let balance: bigint;
let decrypted: number;
let asked: string[];

/** The site as a page load finds it: nothing in memory, only what the browser stored. */
function load({ down = false } = {}) {
  const publicClient = {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (down) throw new Error("the network is down");
      return functionName in VALUES ? VALUES[functionName] : `0x${"22".repeat(20)}`;
    },
    getBlock: async () => ({ timestamp: 0n }),
    getBalance: async () => balance,
  };
  return new ChainVigilClient({
    vault: `0x${"33".repeat(20)}`, chain: CHAIN, rpcUrl: "http://unused", publicClient: publicClient as never,
    transport: custom({ request: async () => null }),
    fhe: async () => ({
      encrypt: async () => ({ handles: [HANDLE as `0x${string}`], proof: "0x00" }),
      permit: async () => {},
      decrypt: async (items) => (decrypted++, items.map(() => 1n)),
    }),
  });
}
async function opened(client = load()) {
  await client.sync();
  return client;
}

const faucet = (async (_: unknown, init?: RequestInit) => {
  asked.push(JSON.parse(String(init!.body)).address);
  return Response.json({ ok: true, gasHash: HANDLE, stock: "sent" });
}) as typeof fetch;

const own = createWalletClient({ account: privateKeyToAccount(generatePrivateKey()), chain: CHAIN, transport: custom({ request: async () => null }) });
const current = (client: ChainVigilClient) => client.getState()!.account?.id ?? null;

/** A visitor who pressed "Try as guest" and got the grant. */
async function funded() {
  const client = load();
  await client.tryAsGuest();
  await fundGuest({ request: faucet });
  return client;
}

beforeEach(() => {
  guestWallets.forgetAll();
  balance = 0n;
  decrypted = 0;
  asked = [];
  vi.stubGlobal("fetch", faucet);
  vi.stubGlobal("scrollTo", () => {});
});
afterEach(cleanup);

describe("after a reload", () => {
  it("with no guest wallet, connects nothing and makes none", async () => {
    const client = await opened();
    expect(current(client)).toBeNull();
    expect(guestWallets.count()).toBe(0);
    expect(asked).toEqual([]);
  });

  it("brings the guest back, without a faucet request, a message or a decryption", async () => {
    await funded();
    expect(asked).toHaveLength(1);
    const client = await opened();
    expect(current(client)).toBe("guest");
    expect(client.getState()!.hasVault).toBe(true);
    expect(asked).toHaveLength(1);
    expect(decrypted).toBe(0);
    expect(guestStore.get()).toEqual({ state: "idle", address: guestWallets.address(0) });
  });

  it("brings back all of them with the selected one", async () => {
    const before = await funded();
    await before.newGuestWallet();
    await fundGuest({ request: faucet });
    await before.newGuestWallet();
    before.switchAccount("guest-2");
    const client = await opened();
    expect(client.getState()!.accounts).toHaveLength(3);
    expect(current(client)).toBe("guest-2");
  });

  it("leaves a wallet that never got its grant to Try as guest, unless it holds coins", async () => {
    await load().tryAsGuest();
    expect(current(await opened())).toBeNull();
    balance = 1n;
    expect(current(await opened())).toBe("guest");
    expect(asked).toEqual([]);
  });

  it("does not switch to the guest after the own wallet was disconnected", async () => {
    const before = await funded();
    before.setOwnWallet(own);
    before.setOwnWallet(null);
    expect(current(await opened())).toBeNull();
  });

  it("with the own wallet used last, waits for it and takes it when it comes back", async () => {
    const before = await funded();
    before.setOwnWallet(own);
    const client = await opened();
    expect(current(client)).toBeNull();
    client.setOwnWallet(own, { restored: true });
    await client.sync();
    expect(current(client)).toBe("own");
  });

  it("keeps a guest chosen after the own wallet, until the person asks for their own again", async () => {
    const before = await funded();
    before.setOwnWallet(own);
    before.switchAccount("own");
    await before.tryAsGuest();
    const client = await opened();
    client.setOwnWallet(own, { restored: true });
    await client.sync();
    expect(current(client)).toBe("guest");
    expect(client.getState()!.accounts.map((a) => a.id)).toEqual(["guest", "own"]);
    client.setOwnWallet(null);
    client.setOwnWallet(own);
    await client.sync();
    expect(current(client)).toBe("own");
  });

  it("keeps the guest connected when the network cannot be read", async () => {
    await funded();
    const client = await opened(load({ down: true }));
    expect(current(client)).toBe("guest");
    expect(client.getState()!.problem).toBeTruthy();
  });

  it("does the same in the preview", async () => {
    await new PreviewVigilClient({ delayMs: 0 }).tryAsGuest();
    const client = new PreviewVigilClient({ delayMs: 0 });
    client.refresh();
    expect(client.getState()!.account!.id).toBe("guest");
  });
});

describe("the pages while a guest is brought back", () => {
  const mount = (client: ChainVigilClient) =>
    render(
      <WalletProvider>
        <VigilProvider client={client}>
          <Borrow />
          <Demo />
          <History />
          <Privacy />
        </VigilProvider>
      </WalletProvider>,
    );

  it("never ask someone with a loan to set one up, and keep the numbers sealed", async () => {
    await funded();
    const client = load();
    const seen: string[] = [];
    client.subscribe(() => seen.push(client.getState()?.account?.id ?? "none"));
    mount(client);
    // Before the first read has come back.
    expect(document.body.textContent).toContain("Reading the network…");
    expect(document.body.textContent).not.toMatch(/Set up a loan on the|Open a vault on the/);
    expect((await screen.findAllByRole("button", { name: "Show my numbers" })).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/Set up a loan on the|Open a vault on the|Try as guest/);
    expect(seen).not.toContain("none");
    expect(decrypted).toBe(0);
  });

  it("do not ask it either while the network cannot be read", async () => {
    await funded();
    await act(async () => void mount(load({ down: true })));
    expect(document.body.textContent).not.toContain("Set up a loan on the");
  });
});
