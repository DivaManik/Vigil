// @vitest-environment jsdom
// While the guest faucet is still paying, the wallet has nothing to pay a fee with, so step 1 does not ask it to.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Borrow } from "../src/components/borrow.tsx";
import { fundGuest, guestWallets } from "../src/lib/guest/client.ts";
import { VigilProvider } from "../src/lib/vigil/context.tsx";
import type { PublicState, VigilClient } from "../src/lib/vigil/types";
import { WalletProvider } from "../src/lib/wallet.tsx";

afterEach(cleanup);
vi.mock("next/navigation", () => ({ usePathname: () => "/app", useRouter: () => ({ push: () => {} }) }));

const state = {
  version: 1, now: 0, account: { id: "guest", label: "Guest wallet 1" }, accounts: [],
  market: { priceCents: 40_000n, open: true, inPreCloseWindow: false, strictTarget: false, forcedSession: null, priceMultiplierBps: null, demoEndsAt: null, closePriceCents: null, priceProblem: null },
  hasVault: false, isLender: false, plainShares: 0n, gasWei: 0n, tickTimes: [], paused: false, faucetEmpty: false, yieldPaused: false, keeper: null,
} as PublicState;
const chain = { preview: false, subscribe: () => () => {}, getState: () => state, refresh: () => {} } as unknown as VigilClient;

describe("step 1 while the free test money is on its way", () => {
  it("cannot be pressed until the answer is in", async () => {
    guestWallets.create();
    let answer!: (r: Response) => void;
    const request = (() => new Promise<Response>((resolve) => (answer = resolve))) as typeof fetch;
    let funding!: Promise<void>;
    await act(async () => {
      render(
        <WalletProvider>
          <VigilProvider client={chain}>
            <Borrow />
          </VigilProvider>
        </WalletProvider>,
      );
      funding = fundGuest({ request });
    });
    const button = () => screen.getByRole<HTMLButtonElement>("button", { name: /get 10 test shares/i });
    expect(button().disabled).toBe(true);
    await act(async () => {
      answer(Response.json({ ok: false, reason: "empty" }));
      await funding;
    });
    expect(button().disabled).toBe(false);
  });
});
