// @vitest-environment jsdom
// "Connect wallet" with what browsers really hold: several extensions, one of them sitting on window.ethereum.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { bscTestnet } from "viem/chains";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CHAIN_PROBLEMS, CHAIN_SWITCH_PROBLEMS, WALLET_PROBLEMS } from "../src/content/copy.ts";
import { VigilProvider } from "../src/lib/vigil/context.tsx";
import { sentence } from "../src/lib/chain/errors.ts";
import { connectProblem, moveToChain, type Provider } from "../src/lib/wallet-connect.ts";
import { UseMyWallet, WalletProvider } from "../src/lib/wallet.tsx";
import { setup } from "./helpers.ts";

const fail = (code: number) => Object.assign(new Error("wallet error"), { code });

/** A wallet that knows chain 1 only until told otherwise. `errors` maps a method to the code it answers with. */
function wallet(address: string, errors: Record<string, number> = {}) {
  const w = {
    errors,
    asked: [] as string[],
    chain: "0x1",
    knows: false,
    addKeepsChain: false,
    allowed: false,
    async request({ method, params }: { method: string; params?: unknown[] }): Promise<unknown> {
      w.asked.push(method);
      if (w.errors[method]) throw fail(w.errors[method]!);
      const wanted = (params?.[0] as { chainId?: string } | undefined)?.chainId;
      if (method === "eth_chainId") return w.chain;
      if (method === "eth_accounts") return w.allowed ? [address] : [];
      if (method === "eth_requestAccounts") return ((w.allowed = true), [address]);
      if (method === "wallet_requestPermissions") return ((w.allowed = true), [{ parentCapability: "eth_accounts" }]);
      if (method === "wallet_revokePermissions") return ((w.allowed = false), null);
      if (method === "wallet_switchEthereumChain") {
        if (wanted !== "0x1" && !w.knows) throw fail(4902);
        w.chain = wanted!;
        return null;
      }
      if (method === "wallet_addEthereumChain") {
        w.knows = true;
        if (!w.addKeepsChain) w.chain = wanted!;
        return null;
      }
      throw fail(-32601);
    },
    on() {},
    removeListener() {},
  };
  return w;
}

const move = (p: Provider) => moveToChain(p, bscTestnet, "MetaMask", "BSC Testnet");

describe("what the wallet answered", () => {
  it('says "You said no" only for a refusal a person had time to give', () => {
    expect(connectProblem(fail(4001), "MetaMask", 3000)).toBe(WALLET_PROBLEMS.refused);
    expect(connectProblem(fail(4001), "Rabby Wallet", 40)).toBe(WALLET_PROBLEMS.turnedDown("Rabby Wallet"));
    // Wrapped by the wallet library.
    expect(connectProblem({ name: "x", cause: fail(4001) }, "MetaMask", 3000)).toBe(WALLET_PROBLEMS.refused);
  });

  it("names a waiting request, a locked wallet and any other failure", () => {
    expect(connectProblem(fail(-32002), "MetaMask", 10)).toBe(WALLET_PROBLEMS.pending("MetaMask"));
    expect(connectProblem(fail(4100), "MetaMask", 10)).toBe(WALLET_PROBLEMS.locked("MetaMask"));
    expect(connectProblem(new Error("boom"), "MetaMask", 10)).toBe(WALLET_PROBLEMS.failed("MetaMask"));
  });

  it("adds an unknown network and ends up on it", async () => {
    const w = wallet("0x1");
    expect(await move(w)).toBeNull();
    expect(w.chain).toBe("0x61");
    expect(w.asked).toContain("wallet_addEthereumChain");
  });

  it("asks to be allowed again only after it has added the network (MetaMask answers 4100 otherwise)", async () => {
    const added = wallet("0x1");
    await move(added);
    expect(added.asked.at(-1)).toBe("wallet_requestPermissions");
    const known = wallet("0x1");
    known.knows = true;
    await move(known);
    expect(known.asked).not.toContain("wallet_requestPermissions");
    expect(await move(wallet("0x1", { wallet_requestPermissions: 4001 }))).toBe(CHAIN_SWITCH_PROBLEMS.unconfirmed("MetaMask"));
    expect(await move(wallet("0x1", { wallet_requestPermissions: -32601 }))).toBeNull();
    expect(sentence({ name: "x", cause: fail(4100) })).toBe(CHAIN_PROBLEMS.notAllowed);
  });

  it("switches after adding when the wallet stays where it was", async () => {
    const w = wallet("0x1");
    w.addKeepsChain = true;
    expect(await move(w)).toBeNull();
    expect(w.chain).toBe("0x61");
  });

  it("never calls a failed add or switch a refusal", async () => {
    const broken: Record<string, number>[] = [{ wallet_addEthereumChain: -32602 }, { wallet_switchEthereumChain: -32601 }, { eth_chainId: -32603 }];
    for (const errors of broken) {
      expect(await move(wallet("0x1", errors))).toBe(CHAIN_SWITCH_PROBLEMS.failed("MetaMask", "BSC Testnet"));
    }
  });

  it("reports a refused or waiting network request as that", async () => {
    expect(await move(wallet("0x1", { wallet_switchEthereumChain: 4001 }))).toBe(CHAIN_SWITCH_PROBLEMS.refused("BSC Testnet"));
    expect(await move(wallet("0x1", { wallet_addEthereumChain: 4001 }))).toBe(CHAIN_SWITCH_PROBLEMS.refused("BSC Testnet"));
    expect(await move(wallet("0x1", { wallet_switchEthereumChain: -32002 }))).toBe(WALLET_PROBLEMS.pending("MetaMask"));
  });
});

describe("Use my wallet with two extensions", () => {
  const other = wallet("0x2222222222222222222222222222222222222222", { wallet_requestPermissions: 4001, eth_requestAccounts: 4001 });
  const mask = wallet("0x1111111111111111111111111111111111111111");
  const announce = () => {
    for (const [name, rdns, provider] of [["Other Wallet", "other.wallet", other], ["MetaMask", "io.metamask", mask]] as const) {
      window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: rdns, name, rdns, icon: "data:," }, provider } }));
    }
  };
  const mount = (autoStart = false) =>
    render(
      <WalletProvider>
        <VigilProvider client={setup().client}>
          <UseMyWallet autoStart={autoStart} />
        </VigilProvider>
      </WalletProvider>,
    );
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  beforeAll(() => {
    (window as { ethereum?: unknown }).ethereum = other;
    announce();
  });
  afterEach(cleanup);

  it("lists them by name and asks none until one is picked", async () => {
    mount(true);
    await screen.findByText("Which wallet?");
    expect(screen.getByRole("button", { name: "Other Wallet" })).toBeTruthy();
    expect([...mask.asked, ...other.asked].filter((m) => m.includes("request"))).toEqual([]);
  });

  it("keeps the choice open and names a wallet that says no by itself", async () => {
    mount();
    press("Connect wallet");
    press("Other Wallet");
    await screen.findByText(WALLET_PROBLEMS.turnedDown("Other Wallet"));
    expect(screen.getByRole("button", { name: "MetaMask" })).toBeTruthy();
  });

  it("connects the picked wallet, puts it on the network, and keeps it after a reload", async () => {
    mount();
    press("Connect wallet");
    press("MetaMask");
    await screen.findByText("Connected to BSC Testnet.");
    expect(screen.getByTestId("wallet-address").textContent).toBe("0x1111…1111");
    expect(mask.chain).toBe("0x61");
    cleanup();
    mount();
    await waitFor(() => expect(screen.getByTestId("wallet-address").textContent).toBe("0x1111…1111"));
    await act(async () => press("Disconnect"));
    await screen.findByRole("button", { name: "Connect wallet" });
  });
});
