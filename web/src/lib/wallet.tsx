"use client";
// "Connect wallet": connecting and switching network. On chain, components/own-wallet.tsx then hands the wallet
// to the adapter; on the preview it is for identity only.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createConfig, http, injected, useConnect, useConnection, useConnectors, useDisconnect, WagmiProvider, type Connector } from "wagmi";
import { METAMASK_URL, WALLET_PROBLEMS } from "../content/copy.ts";
import { CHAIN } from "./chain/chain.ts";
import { connectProblem, moveToChain, type Provider } from "./wallet-connect.ts";
import { ClientContext } from "./vigil/client-context.ts";

const config = createConfig({
  chains: [CHAIN],
  connectors: [injected()],
  transports: {
    97: http("https://bsc-testnet-rpc.publicnode.com"),
    31337: http(CHAIN.rpcUrls.default.http[0]),
  },
  ssr: true,
});

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [queries] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queries}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}

/** True once a press asked for the own wallet on this page; until then a connection came back by itself. */
let pressed = false;
export const askedByPress = () => pressed;

/**
 * What the wallet answered about the network. Kept outside the component: the account changes as soon as the
 * wallet connects, which takes away the key that was pressed, and the answer must still be on the page.
 */
let chainSaid: string | null = null;
const heard = new Set<() => void>();
function sayChain(next: string | null) {
  chainSaid = next;
  heard.forEach((l) => l());
}
const hearChain = (listener: () => void) => (heard.add(listener), () => void heard.delete(listener));

/** False in the server's HTML and in the first client render, which must match it. */
const useHydrated = () => useSyncExternalStore(() => () => {}, () => true, () => false);

/** `onReady`: for the front page. Called once a press has a wallet connected and on the right network. */
export function UseMyWallet({
  className = "btn line",
  autoStart = false,
  onReady,
  leaveKey = true,
}: { className?: string; autoStart?: boolean; onReady?: () => void; leaveKey?: boolean }) {
  const { address, chainId, isConnected, connector } = useConnection();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const client = useContext(ClientContext);
  const preview = client?.preview;
  const [problem, setProblem] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const networkSaid = useSyncExternalStore(hearChain, () => chainSaid, () => null);
  // Every wallet that announced itself by name (EIP-6963). The unnamed one, whatever holds window.ethereum,
  // is used only when none did: with several extensions it may not be the wallet the person means.
  const connectors = useConnectors();
  // The library can list one announced wallet twice when the provider mounts again, so: one per id.
  const named = [...new Map(connectors.filter((c) => c.id !== "injected").map((c) => [c.id, c])).values()];
  const nameOf = (c: Connector) => (c.id !== "injected" ? c.name : "Your wallet");
  // A stored connection is restored as soon as the page loads, possibly before React has hydrated it.
  const hydrated = useHydrated();
  const network = CHAIN.name === "Local test chain" ? "the local test chain" : "BSC Testnet";

  async function connectWith(chosen: Connector) {
    setProblem(null);
    const began = Date.now();
    const already = pressed;
    pressed = true;
    try {
      // No chain here: the library reports a network that could not be added as a refusal.
      await connect.mutateAsync({ connector: chosen });
    } catch (e) {
      pressed = already;
      // Already connected: there is nothing to report.
      if ((e as Error).name !== "ConnectorAlreadyConnectedError") setProblem(connectProblem(e, nameOf(chosen), Date.now() - began));
      // On the front page the press still has to lead somewhere.
      else if (onReady) await change(chosen);
      return;
    }
    setChoosing(false);
    await change(chosen);
  }
  function start() {
    setProblem(null);
    // Still connected from an earlier visit: only the network is left to check.
    if (onReady && isConnected && connector) void change(connector);
    else if (named.length > 1) setChoosing(true);
    else if (named.length === 1) void connectWith(named[0]!);
    else if ((window as { ethereum?: unknown }).ethereum) void connectWith(connectors[0]!);
    else setProblem(WALLET_PROBLEMS.missing);
  }
  async function change(chosen: Connector) {
    setProblem(null);
    sayChain(null);
    setSwitching(true);
    try {
      const provider = (await chosen.getProvider()) as Provider;
      const said = await moveToChain(provider, CHAIN, nameOf(chosen), network);
      sayChain(said);
      if (said === null) onReady?.();
    } finally {
      setSwitching(false);
    }
  }

  // Asks at once: the front page's key was pressed before this had loaded.
  const asked = useRef(false);
  const latest = useRef(start);
  useEffect(() => {
    latest.current = start;
  });
  useEffect(() => {
    if (!autoStart || asked.current) return;
    // Once, on arrival, after the wallets have had a moment to announce themselves.
    const soon = setTimeout(() => {
      asked.current = true;
      latest.current();
    }, 300);
    return () => clearTimeout(soon);
  }, [autoStart]);

  // On the front page a wallet that is simply connected keeps the key: pressing it is the choice to enter.
  const shown = hydrated && isConnected && (!onReady || chainId !== CHAIN.id || networkSaid !== null);

  return (
    <div className="ownwallet">
      {shown && address ? (
        <>
          <p>
            Your wallet{" "}
            <span data-testid="wallet-address">
              {address.slice(0, 6)}…{address.slice(-4)}
            </span>
          </p>
          {chainId === CHAIN.id ? (
            <p className="small">Connected to {network}.</p>
          ) : (
            <>
              <p role="alert" className="small">Your wallet is on another network.</p>
              <button type="button" className="btn" onClick={() => connector && void change(connector)} disabled={switching}>
                {switching ? "Waiting for wallet…" : `Switch to ${network}`}
              </button>
            </>
          )}
          {leaveKey && (
            <button
              type="button"
              className="textkey"
              onClick={() => {
                if (client?.disconnect().status === "refused") return;
                sayChain(null);
                disconnect.mutate();
              }}
            >
              Disconnect
            </button>
          )}
        </>
      ) : choosing && !connect.isPending ? (
        <>
          <p className="small">Which wallet?</p>
          {named.map((c) => (
            <button key={c.uid} type="button" className={className} onClick={() => void connectWith(c)}>
              {c.name}
            </button>
          ))}
        </>
      ) : (
        <button type="button" className={className} onClick={start} disabled={connect.isPending || switching}>
          {connect.isPending || switching ? "Waiting for wallet…" : "Connect wallet"}
        </button>
      )}
      {hydrated && isConnected && preview && <p className="small">Your wallet is connected to show who you are only. This practice preview does not use it.</p>}
      {(problem ?? (shown ? networkSaid : null)) && (
        <p role="alert" className="says bad">
          {problem ?? networkSaid}
          {problem === WALLET_PROBLEMS.missing && (
            <>
              {" "}
              <a href={METAMASK_URL} target="_blank" rel="noreferrer">Get MetaMask</a>
            </>
          )}
        </p>
      )}
    </div>
  );
}
