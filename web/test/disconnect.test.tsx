// @vitest-environment jsdom
// "Disconnect" in the wallet menu, for both kinds of wallet: it holds after a reload, keeps the guest's key,
// leaves no opened number or page state behind, and waits for an action under way.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { createPublicClient, custom } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Borrow } from "../src/components/borrow.tsx";
import { Header, Page } from "../src/components/frame.tsx";
import { OwnWallet } from "../src/components/own-wallet.tsx";
import { DISCONNECT } from "../src/content/copy.ts";
import { CHAIN } from "../src/lib/chain/chain.ts";
import { ChainVigilClient } from "../src/lib/chain/client.ts";
import { fundGuest, guestStore, guestWallets, lastUsed } from "../src/lib/guest/client.ts";
import { useReveal, VigilProvider } from "../src/lib/vigil/context.tsx";
import { PreviewVigilClient } from "../src/lib/vigil/preview.ts";
import { WalletProvider } from "../src/lib/wallet.tsx";

vi.mock("next/navigation", () => ({ usePathname: () => "/app", useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/sky.js", () => ({ sky: () => {}, startSky: async () => {} }));

const HANDLE = `0x${"11".repeat(32)}` as const;
const VALUES: Record<string, unknown> = {
  demoMode: false, rate: 1n, isOperator: true, isOpen: true, inPreCloseWindow: false, strictTargetActive: false,
  peek: [40_000n, true, true, false], positionOf: { open: false }, lenderOf: `0x${"00".repeat(32)}`,
  balanceOf: 0n, phaseOf: 0, runCount: 0n, paused: false, lenderPaused: false,
};

let asked: number;
const faucet = (async () => (asked++, Response.json({ ok: true, gasHash: HANDLE, stock: "sent" }))) as typeof fetch;

/** Holds the next transaction at its simulation until the test lets it fail. */
let hold: Promise<never> | null = null;
const load = () => {
  const publicClient = {
    readContract: async ({ functionName }: { functionName: string }) => (functionName in VALUES ? VALUES[functionName] : `0x${"22".repeat(20)}`),
    getBlock: async () => ({ timestamp: 0n }),
    getBalance: async () => 10n ** 16n,
    simulateContract: () => hold ?? Promise.reject(new Error("unused")),
  } as unknown as ReturnType<typeof createPublicClient>;
  return new ChainVigilClient({
    vault: `0x${"33".repeat(20)}`, chain: CHAIN, rpcUrl: "http://unused", publicClient: publicClient as never,
    transport: custom({ request: async () => "0x61" }),
    fhe: async () => ({ encrypt: async () => ({ handles: [HANDLE], proof: "0x00" }), permit: async () => {}, decrypt: async (items) => items.map(() => 7_000_000n) }),
  });
};

const ADDRESS = "0x1111111111111111111111111111111111111111";
const mask = {
  allowed: false,
  async request({ method }: { method: string }): Promise<unknown> {
    if (method === "eth_chainId") return "0x61";
    if (method === "eth_accounts") return mask.allowed ? [ADDRESS] : [];
    if (method === "eth_requestAccounts") return ((mask.allowed = true), [ADDRESS]);
    if (method === "wallet_revokePermissions") return ((mask.allowed = false), null);
    if (method === "wallet_requestPermissions" || method === "wallet_switchEthereumChain") return null;
    throw Object.assign(new Error("unknown"), { code: -32601 });
  },
  on() {},
  removeListener() {},
};

let client: ChainVigilClient;
/** Stands for anything a page keeps of its own (the Test page keeps a copy of opened numbers), and for "Show". */
function Probe() {
  const reveal = useReveal();
  const [kept, setKept] = useState("nothing");
  return (
    <>
      <output data-testid="opened">{reveal.values ? String(reveal.values.balances.dollars) : "sealed"}</output>
      <button type="button" onClick={() => (reveal.reveal(), setKept("something"))}>Look</button>
      <output data-testid="kept">{kept}</output>
    </>
  );
}
const mount = () =>
  render(
    <WalletProvider>
      <VigilProvider client={client}>
        <OwnWallet />
        <Header />
        <Page>
          <Borrow />
          <Probe />
        </Page>
      </VigilProvider>
    </WalletProvider>,
  );
const reload = async () => {
  cleanup();
  client = load();
  mount();
  await waitFor(() => expect(client.getState()).toBeTruthy());
  await act(() => new Promise((r) => setTimeout(r, 100)));
};
const account = () => client.getState()?.account?.id ?? null;
const said = (id: string) => screen.getByTestId(id).textContent;
const disconnectKey = () => document.querySelector<HTMLButtonElement>(".wallet-menu .leave")!;
const disconnect = async () => {
  await act(async () => fireEvent.click(disconnectKey()));
  await waitFor(() => expect(account()).toBeNull());
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const asGuest = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Start borrowing" }));
  press("Try as guest");
  await waitFor(() => expect(account()).toBe("guest"));
};
const asOwn = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Start borrowing" }));
  await act(async () => press("Connect wallet"));
  await waitFor(() => expect(account()).toBe("own"));
};
const look = async () => {
  press("Look");
  await waitFor(() => expect(said("opened")).toBe("7000000"));
};

beforeEach(() => {
  guestWallets.forgetAll();
  localStorage.clear();
  mask.allowed = false;
  asked = 0;
  hold = null;
  client = load();
  vi.stubGlobal("fetch", faucet);
  vi.stubGlobal("scrollTo", () => {});
  (window as { ethereum?: unknown }).ethereum = mask;
});
afterEach(async () => {
  // The wallet library keeps its connection between tests.
  if (account() === "own") await disconnect();
  cleanup();
  vi.unstubAllGlobals();
});

describe("Disconnect", () => {
  it("guest: shows not connected, keeps the key, and holds after a reload; the same wallet comes back with no second grant", async () => {
    mount();
    await asGuest();
    await act(() => fundGuest({ request: faucet }));
    const address = guestWallets.address(0);
    await look();
    expect(screen.getByText(DISCONNECT.guest)).toBeTruthy();
    await disconnect();
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    expect(document.querySelector(".wallet-menu")).toBeNull();
    expect(screen.queryByRole("region", { name: "Guest wallet" })?.textContent ?? "").toBe("");
    expect([said("opened"), said("kept")]).toEqual(["sealed", "nothing"]);
    expect([guestWallets.count(), guestWallets.address(0), lastUsed()]).toEqual([1, address, "none"]);

    await reload();
    expect(account()).toBeNull();

    const before = asked;
    await asGuest();
    await act(() => fundGuest({ request: faucet }));
    expect([guestWallets.count(), guestWallets.address(0), asked]).toEqual([1, address, before]);
    expect(guestStore.get().state).toBe("idle");
    expect(said("opened")).toBe("sealed");
  });

  it("own: disconnects the site and does not reconnect after a reload", async () => {
    mount();
    await asOwn();
    expect(screen.getByText(DISCONNECT.own)).toBeTruthy();
    // One key only in the menu.
    expect(screen.getAllByRole("button", { name: DISCONNECT.key })).toHaveLength(1);
    await look();
    await disconnect();
    expect([said("opened"), said("kept")]).toEqual(["sealed", "nothing"]);
    await waitFor(() => expect(mask.allowed).toBe(false));
    await waitFor(() => expect(JSON.parse(localStorage.getItem("wagmi.store")!).state.current).toBeNull());
    await reload();
    expect(account()).toBeNull();
    await asOwn();
    expect(said("opened")).toBe("sealed");
  });

  it("switches kinds through not connected, with nothing of the other wallet left", async () => {
    mount();
    await asGuest();
    const address = guestWallets.address(0);
    await look();
    await disconnect();
    await asOwn();
    expect([said("opened"), said("kept")]).toEqual(["sealed", "nothing"]);
    await look();
    await disconnect();
    await asGuest();
    expect([said("opened"), said("kept"), guestWallets.address(0)]).toEqual(["sealed", "nothing", address]);
  });

  it("waits for an action under way, which is still reported", async () => {
    mount();
    await asGuest();
    let fail!: (e: Error) => void;
    hold = new Promise<never>((_, no) => (fail = no));
    let result!: ReturnType<ChainVigilClient["takeTestShares"]>;
    act(() => void (result = client.takeTestShares()));
    await waitFor(() => expect(disconnectKey().disabled).toBe(true));
    expect(screen.getByText(DISCONNECT.wait)).toBeTruthy();
    expect(client.disconnect()).toEqual({ status: "refused", reason: DISCONNECT.wait });
    expect(account()).toBe("guest");
    await act(async () => (fail(new Error("boom")), void (await result)));
    expect((await result).status).toBe("refused");
    await waitFor(() => expect(disconnectKey().disabled).toBe(false));
    await disconnect();
  });

  it("the practice preview does the same for its guest", async () => {
    const preview = new PreviewVigilClient();
    await preview.tryAsGuest();
    preview.refresh();
    preview.disconnect();
    expect(preview.getState()!.account).toBeNull();
    const again = new PreviewVigilClient();
    again.refresh();
    expect(again.getState()!.account).toBeNull();
  });
});
