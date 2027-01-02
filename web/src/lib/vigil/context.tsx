"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createChainClient } from "../chain/create.ts";
import { DEPLOYED } from "../chain/deployment.ts";
import { ClientContext } from "./client-context.ts";
import { PreviewVigilClient } from "./preview.ts";
import type { PreviewControls, PublicState, Revealed, VigilClient } from "./types";

const Context = ClientContext;

export function VigilProvider({ children, client }: { children: React.ReactNode; client?: VigilClient }) {
  // The deployment file decides: preview data until a vault address is in it, then only chain data.
  const [value] = useState<VigilClient>(() => client ?? (DEPLOYED ? createChainClient() : new PreviewVigilClient()));
  useEffect(() => {
    value.refresh();
    const timer = setInterval(() => value.refresh(), 1000);
    return () => clearInterval(timer);
  }, [value]);
  return (
    <Context.Provider value={value}>
      <RevealProvider>{children}</RevealProvider>
    </Context.Provider>
  );
}

export function useClient(): VigilClient {
  const client = useContext(Context);
  if (!client) throw new Error("VigilProvider is missing");
  return client;
}

/** The switches only the preview has; null on chain. */
export function usePreviewControls(): PreviewControls | null {
  const client = useClient();
  return client.preview ? (client as VigilClient & PreviewControls) : null;
}

/** Public state; null during server rendering, when there is no clock to trust, and before the first read. */
export function useVigil(): PublicState | null {
  const client = useClient();
  return useSyncExternalStore(
    useCallback((listener) => client.subscribe(listener), [client]),
    () => client.getState(),
    () => null,
  );
}

/**
 * Private values. Nothing is read until `reveal()`; afterwards they follow each state change.
 * Switching wallet seals them again.
 */
function useRevealState() {
  const client = useClient();
  const state = useVigil();
  const [data, setData] = useState<{ account: string; values: Revealed } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const account = state?.account?.id ?? null;
  const open = data !== null && data.account === account;
  // Only the latest read may land: an older one would bring back old values, or reopen what was just hidden.
  const latest = useRef(0);

  useEffect(
    () => () => {
      latest.current++;
      setPending(false);
      setData(null);
    },
    [account],
  );

  const load = useCallback(async () => {
    if (!account) return;
    const read = ++latest.current;
    try {
      const values = await client.reveal();
      if (read !== latest.current) return;
      setData({ account, values });
      setError(null);
    } catch (e) {
      if (read !== latest.current) return;
      setError(e instanceof Error ? e.message : "Could not decrypt.");
    }
    setPending(false);
  }, [client, account]);

  const version = state?.version;
  useEffect(() => {
    if (open) void load();
    // Re-read only when the chain state changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  return {
    values: open ? data.values : null,
    pending,
    error,
    reveal: () => {
      setPending(true);
      void load();
    },
    hide: () => {
      latest.current++;
      setPending(false);
      setData(null);
    },
  };
}

const Reveal = createContext<ReturnType<typeof useRevealState> | null>(null);

function RevealProvider({ children }: { children: React.ReactNode }) {
  return <Reveal.Provider value={useRevealState()}>{children}</Reveal.Provider>;
}

/** One Show / Hide for the whole app, so opened numbers stay open from page to page. */
export function useReveal() {
  const reveal = useContext(Reveal);
  if (!reveal) throw new Error("VigilProvider is missing");
  return reveal;
}
