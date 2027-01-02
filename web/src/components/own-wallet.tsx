"use client";
// Hands the connected wallet to the chain client, so each step is confirmed there. Does nothing on the preview.
import { useEffect } from "react";
import { createWalletClient, custom } from "viem";
import { useConnection } from "wagmi";
import { CHAIN } from "@/lib/chain/chain.ts";
import { ChainVigilClient } from "@/lib/chain/client.ts";
import { useClient } from "@/lib/vigil/context.tsx";
import { askedByPress } from "@/lib/wallet.tsx";

export function OwnWallet() {
  const client = useClient();
  const { address, connector } = useConnection();
  useEffect(() => {
    if (!(client instanceof ChainVigilClient)) return;
    let current = true;
    void (async () => {
      const provider = address && connector?.getProvider ? await connector.getProvider() : null;
      if (!current) return;
      client.setOwnWallet(provider ? createWalletClient({ account: address!, chain: CHAIN, transport: custom(provider as never) }) : null, { restored: !askedByPress() });
    })();
    return () => {
      current = false;
    };
  }, [client, address, connector]);
  return null;
}
