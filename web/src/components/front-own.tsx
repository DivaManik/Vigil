"use client";
// The front page's "Connect wallet": the app's own wallet key, loaded only once the menu is open. The app is
// entered when the wallet is connected and on the right network; until then the visitor stays here.
import { useEffect, useRef } from "react";
import { used } from "@/lib/guest/client.ts";
import { UseMyWallet, WalletProvider } from "@/lib/wallet.tsx";

/** `autoStart`: the key was pressed before this had loaded. */
export default function FrontOwn({ autoStart }: { autoStart: boolean }) {
  // A wallet that answers after the menu was closed takes nobody anywhere.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const enter = () => {
    if (!here.current) return;
    used("own");
    location.assign("/app");
  };
  return (
    <WalletProvider>
      <UseMyWallet autoStart={autoStart} onReady={enter} />
    </WalletProvider>
  );
}
