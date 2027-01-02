"use client";
// The app's key for a visitor with no wallet yet: it opens the menu and starts nothing by itself.
import { useState } from "react";
import { useTryAsGuest } from "@/components/frame.tsx";
import { LaunchDialog } from "@/components/launch.tsx";
import { Button } from "@/components/ui.tsx";
import { UseMyWallet } from "@/lib/wallet.tsx";

export function Connect({ label, line }: { label: string; line?: boolean }) {
  const start = useTryAsGuest();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`btn${line ? " line" : ""}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <LaunchDialog
          onClose={() => setOpen(false)}
          guest={<Button action={start}>Try as guest</Button>}
          own={<UseMyWallet />}
        />
      )}
    </>
  );
}
