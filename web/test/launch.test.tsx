// @vitest-environment jsdom
// "Launch the app" and the menu behind it: opening it starts nothing; each choice enters that way; and what a
// visitor with their own wallet meets when it is missing, refuses, or sits on another network.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createPublicClient, custom } from "viem";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Borrow } from "../src/components/borrow.tsx";
import { Header, Page } from "../src/components/frame.tsx";
import { Landing } from "../src/components/landing.tsx";
import { OwnWallet } from "../src/components/own-wallet.tsx";
import { LAUNCH, METAMASK_URL, NO_TEST_BNB, TBNB_FAUCET_URL, WALLET_PROBLEMS, CHAIN_SWITCH_PROBLEMS } from "../src/content/copy.ts";
import { CHAIN } from "../src/lib/chain/chain.ts";
import { ChainVigilClient } from "../src/lib/chain/client.ts";
import { fundGuest, guestWallets } from "../src/lib/guest/client.ts";
import { VigilProvider } from "../src/lib/vigil/context.tsx";
import { WalletProvider } from "../src/lib/wallet.tsx";

vi.mock("next/navigation", () => ({ usePathname: () => "/app", useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/sky.js", () => ({ sky: () => {}, startSky: async () => {} }));
vi.mock("../src/components/world/main.js", () => ({ startWorld: async () => {} }));

const HANDLE = `0x${"11".repeat(32)}` as const;
const VALUES: Record<string, unknown> = {
  demoMode: false, rate: 1n, isOperator: false, isOpen: false, inPreCloseWindow: false, strictTargetActive: false,
  peek: [40_000n, true, true, false], positionOf: { open: false }, lenderOf: `0x${"00".repeat(32)}`,
  balanceOf: 0n, phaseOf: 0, runCount: 0n, paused: false, lenderPaused: false,
};

let asked: number;
const faucet = (async () => (asked++, Response.json({ ok: true, gasHash: HANDLE, stock: "sent" }))) as typeof fetch;

function chainClient() {
  const publicClient = {
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName in VALUES ? VALUES[functionName] : `0x${"22".repeat(20)}`,
    getBlock: async () => ({ timestamp: 0n }),
    getBalance: async () => 0n,
  } as unknown as ReturnType<typeof createPublicClient>;
  return new ChainVigilClient({
    vault: `0x${"33".repeat(20)}`, chain: CHAIN, rpcUrl: "http://unused", publicClient: publicClient as never,
    transport: custom({ request: async () => null }),
    fhe: async () => ({ encrypt: async () => ({ handles: [HANDLE], proof: "0x00" }), permit: async () => {}, decrypt: async (items) => items.map(() => 1n) }),
  });
}

/** An installed wallet on chain 1. `errors` maps a method to the code it answers with. */
const ADDRESS = "0x1111111111111111111111111111111111111111";
const mask = {
  errors: {} as Record<string, number>,
  asked: [] as string[],
  chain: "0x1",
  allowed: false,
  async request({ method, params }: { method: string; params?: unknown[] }): Promise<unknown> {
    mask.asked.push(method);
    if (mask.errors[method]) throw Object.assign(new Error("wallet error"), { code: mask.errors[method] });
    if (method === "eth_chainId") return mask.chain;
    if (method === "eth_accounts") return mask.allowed ? [ADDRESS] : [];
    if (method === "eth_requestAccounts") return ((mask.allowed = true), [ADDRESS]);
    if (method === "wallet_switchEthereumChain") {
      mask.chain = (params![0] as { chainId: string }).chainId;
      mask.listeners.chainChanged?.(mask.chain);
      return null;
    }
    if (method === "wallet_requestPermissions" || method === "wallet_revokePermissions") return null;
    throw Object.assign(new Error("unknown"), { code: -32601 });
  },
  listeners: {} as Record<string, (value: unknown) => void>,
  on(event: string, listener: (value: unknown) => void) {
    mask.listeners[event] = listener;
  },
  removeListener() {},
};

let client: ChainVigilClient;
const mount = () =>
  render(
    <WalletProvider>
      <VigilProvider client={client}>
        <OwnWallet />
        <Header />
        <Page>
          <Borrow />
        </Page>
      </VigilProvider>
    </WalletProvider>,
  );
const press = (name: string, within_: HTMLElement = document.body) => fireEvent.click(within(within_).getByRole("button", { name }));
/** Presses the page's own key and answers with the menu it opened. */
const openMenu = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Start borrowing" }));
  return screen.getByRole("dialog", { name: LAUNCH.title });
};
const account = () => client.getState()?.account?.id ?? null;

beforeEach(() => {
  client = chainClient();
  asked = 0;
  mask.asked.length = 0;
  mask.errors = {};
  sessionStorage.clear();
  vi.stubGlobal("fetch", faucet);
  vi.stubGlobal("scrollTo", () => {});
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the front page", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("location", { assign: vi.fn() });
  });

  it('"Launch the app" opens the menu and starts nothing until a choice is made', () => {
    render(<Landing />);
    const keys = screen.getAllByRole("button", { name: "Launch the app" });
    expect(keys).toHaveLength(3);
    for (const key of keys) {
      fireEvent.click(key);
      const menu = screen.getByRole("dialog", { name: LAUNCH.title });
      expect(menu.textContent).toContain(LAUNCH.guest);
      expect(menu.textContent).toContain(LAUNCH.own);
      press(LAUNCH.close, menu);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(location.assign).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("vigil.start")).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(asked).toBe(0);
  });

  it("Try as guest in the menu enters the app that way", () => {
    render(<Landing />);
    fireEvent.click(screen.getAllByRole("button", { name: "Launch the app" })[0]!);
    press("Try as guest", screen.getByRole("dialog"));
    expect(sessionStorage.getItem("vigil.start")).toBe("guest");
    expect(location.assign).toHaveBeenCalledWith("/app");
  });

  it("has no wallet key of its own beside Launch the app", () => {
    render(<Landing />);
    expect(screen.queryByRole("button", { name: "Connect wallet" })).toBeNull();
  });

  it.each([
    ["a funded guest", { "vigil.wallet.kind": "guest", "vigil.guest.wallets": JSON.stringify([{ key: `0x${"11".repeat(32)}`, funded: true }]), "vigil.guest.active": "0" }],
    ["a connected own wallet", { "vigil.wallet.kind": "own", "wagmi.store": JSON.stringify({ state: { current: "abc" } }) }],
  ])("shows the menu to someone coming back with %s, and waits for the choice", (_, stored) => {
    for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
    render(<Landing />);
    fireEvent.click(screen.getAllByRole("button", { name: "Launch the app" })[0]!);
    expect(screen.getByRole("dialog", { name: LAUNCH.title })).toBeTruthy();
    expect(location.assign).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("vigil.start")).toBeNull();
  });
});

// The wallet library keeps its connection between tests, so these run in this order.
describe("in the app", () => {
  beforeAll(() => localStorage.clear());
  beforeEach(() => guestWallets.forgetAll());

  it("the menu opens from the page and from the header, and starts nothing", async () => {
    mount();
    const menu = await openMenu();
    press(LAUNCH.close, menu);
    expect(screen.queryByRole("dialog")).toBeNull();
    press("Connect");
    expect(screen.getByRole("dialog", { name: LAUNCH.title })).toBeTruthy();
    expect(account()).toBeNull();
    expect(asked).toBe(0);
  });

  it("with no wallet installed says so, links to one and still offers the guest", async () => {
    mount();
    const menu = await openMenu();
    press("Connect wallet", menu);
    expect(within(menu).getByRole("alert").textContent).toContain(WALLET_PROBLEMS.missing);
    expect(within(menu).getByRole("link", { name: "Get MetaMask" }).getAttribute("href")).toBe(METAMASK_URL);
    expect(within(menu).getByRole("button", { name: "Try as guest" })).toBeTruthy();
    expect(account()).toBeNull();
  });

  it("guest choice: a guest wallet enters, and is remembered", async () => {
    mount();
    press("Try as guest", await openMenu());
    await waitFor(() => expect(account()).toBe("guest"));
    await waitFor(() => expect(asked).toBe(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => fundGuest({ request: faucet }));
  });

  it("a refused request leaves the menu open with a plain message", async () => {
    window.dispatchEvent(
      new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "m", name: "MetaMask", rdns: "io.metamask", icon: "data:," }, provider: mask } }),
    );
    mask.errors = { eth_requestAccounts: 4001 };
    mount();
    const menu = await openMenu();
    press("Connect wallet", menu);
    const said = await within(menu).findByRole("alert");
    expect([WALLET_PROBLEMS.refused, WALLET_PROBLEMS.turnedDown("MetaMask")]).toContain(said.textContent);
    expect(within(menu).getByRole("button", { name: "Try as guest" })).toBeTruthy();
    expect(account()).toBeNull();
  });

  it("wrong network: connects, says so and offers the switch", async () => {
    mask.errors = { wallet_switchEthereumChain: 4001 };
    mount();
    press("Connect wallet", await openMenu());
    await waitFor(() => expect(account()).toBe("own"));
    // Under the header, and again inside the wallet menu.
    await screen.findAllByText(CHAIN_SWITCH_PROBLEMS.refused("BSC Testnet"));
    expect(screen.queryByRole("dialog")).toBeNull();
    mask.errors = {};
    fireEvent.click(screen.getAllByRole("button", { name: "Switch to BSC Testnet" })[0]!);
    await waitFor(() => expect(mask.chain).toBe("0x61"));
    await waitFor(() => expect(screen.queryAllByText("Your wallet is on another network.")).toHaveLength(0));
  });

  it("already connected: no menu to ask, and an own wallet with no test BNB is told where to get it", async () => {
    mount();
    await waitFor(() => expect(account()).toBe("own"));
    expect(screen.queryByRole("button", { name: "Start borrowing" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect((await screen.findByText(NO_TEST_BNB, { exact: false })).querySelector("a")!.getAttribute("href")).toBe(TBNB_FAUCET_URL);
    // Leave, for the next test.
    await act(async () => fireEvent.click(screen.getAllByText("Disconnect")[0]!));
    await waitFor(() => expect(account()).not.toBe("own"));
  });

});

// The front page's own key: the wallet question stays in the menu there, and the app opens only once connected.
describe("Connect wallet on the front page", () => {
  beforeEach(() => {
    localStorage.clear();
    mask.chain = "0x1";
    mask.allowed = false;
    vi.stubGlobal("location", { assign: vi.fn() });
  });
  const open = async () => {
    render(<Landing />);
    fireEvent.click(screen.getAllByRole("button", { name: "Launch the app" })[0]!);
    const menu = screen.getByRole("dialog");
    // The wallet code arrives after the menu does.
    await waitFor(() => expect(menu.querySelector(".ownwallet")).toBeTruthy());
    return menu;
  };
  const stayed = () => expect(location.assign).not.toHaveBeenCalled();

  it("stays on a refusal, and asks nothing before the press", async () => {
    mask.errors = { eth_requestAccounts: 4001 };
    const menu = await open();
    expect(mask.asked).not.toContain("eth_requestAccounts");
    press("Connect wallet", menu);
    const said = await within(menu).findByRole("alert");
    expect([WALLET_PROBLEMS.refused, WALLET_PROBLEMS.turnedDown("MetaMask")]).toContain(said.textContent);
    stayed();
  });

  it("stays on the wrong network until the switch is made, then enters", async () => {
    mask.errors = { wallet_switchEthereumChain: 4001 };
    const menu = await open();
    press("Connect wallet", menu);
    await within(menu).findByText(CHAIN_SWITCH_PROBLEMS.refused("BSC Testnet"));
    stayed();
    mask.errors = {};
    press("Switch to BSC Testnet", menu);
    await waitFor(() => expect(location.assign).toHaveBeenCalledWith("/app"));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(localStorage.getItem("vigil.wallet.kind")).toBe("own");
  });

  it("from a guest: a wallet still connected waits for the press, then enters, and the guest wallet stays", async () => {
    guestWallets.forgetAll();
    guestWallets.create();
    const guest = guestWallets.address(0);
    localStorage.setItem("vigil.wallet.kind", "guest");
    mask.chain = "0x61";
    mask.allowed = true;
    const menu = await open();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    stayed();
    press("Connect wallet", menu);
    await waitFor(() => expect(location.assign).toHaveBeenCalledWith("/app"));
    expect(localStorage.getItem("vigil.wallet.kind")).toBe("own");
    expect([guestWallets.count(), guestWallets.address(0)]).toEqual([1, guest]);
  });
});

describe("back to the guest wallet", () => {
  it("a returning guest who used their own wallet gets the same guest wallet back, with no second grant", async () => {
    guestWallets.forgetAll();
    client = chainClient();
    await client.tryAsGuest();
    await fundGuest({ request: faucet });
    const guest = guestWallets.address(0);
    client.setOwnWallet({ account: { address: ADDRESS } } as never);
    expect(localStorage.getItem("vigil.wallet.kind")).toBe("own");
    // The app as it loads after "Try as guest": the guest is started, then the own wallet comes back by itself.
    const next = chainClient();
    const before = asked;
    await next.tryAsGuest();
    // As on a new page load: nothing remembered but what is stored.
    vi.resetModules();
    const fresh = await import("../src/lib/guest/client.ts");
    await fresh.fundGuest({ request: faucet });
    expect(fresh.guestStore.get().state).toBe("idle");
    next.setOwnWallet({ account: { address: ADDRESS } } as never, { restored: true });
    await next.sync();
    expect(next.getState()!.account!.id).toBe("guest");
    expect([guestWallets.count(), guestWallets.address(0), asked]).toEqual([1, guest, before]);
  });
});
