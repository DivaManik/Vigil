// @vitest-environment jsdom
// What may be owed now (D38), and the words and the first loan that follow from it.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Borrow } from "../src/components/borrow.tsx";
import { CHAIN_PROBLEMS, PRICE_OLD } from "../src/content/copy.ts";
import { DEPLOYMENT } from "../src/lib/chain/deployment.ts";
import { VigilProvider } from "../src/lib/vigil/context.tsx";
import { borrowRoom } from "../src/lib/vigil/engine.ts";
import type { MarketState, PublicState, VigilClient } from "../src/lib/vigil/types";
import { WalletProvider } from "../src/lib/wallet.tsx";
import { usd } from "./helpers.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
});
vi.mock("next/navigation", () => ({ usePathname: () => "/app", useRouter: () => ({ push: () => {} }) }));

const OPEN: MarketState = {
  priceCents: 40_000n, open: true, inPreCloseWindow: false, strictTarget: false, closePriceCents: null, priceProblem: null,
  forcedSession: null, priceMultiplierBps: null, demoEndsAt: null,
};
const CLOSED: MarketState = { ...OPEN, open: false, closePriceCents: 40_000n };
const vault = { stock: 10_000_000n, debt: 0n, caution: 0 as const };

describe("borrowRoom", () => {
  it("is the caution's limit while open and 30% around a close, at the lower price", () => {
    expect(borrowRoom(vault, OPEN)).toBe(1_647_058_715n);
    expect(borrowRoom(vault, { ...OPEN, inPreCloseWindow: true })).toBe(usd(1200));
    expect(borrowRoom(vault, CLOSED)).toBe(usd(1200));
    expect(borrowRoom(vault, { ...CLOSED, priceCents: 28_000n })).toBe(usd(840));
    expect(borrowRoom({ ...vault, debt: usd(1300) }, CLOSED)).toBe(0n);
  });

  it("is nothing without a closing price or a usable price", () => {
    expect(borrowRoom(vault, { ...CLOSED, closePriceCents: null })).toBe(0n);
    expect(borrowRoom(vault, { ...OPEN, priceProblem: "unsure" })).toBe(0n);
  });
});

/** The last setup step, where the first loan is offered. */
function step5(market: MarketState) {
  localStorage.setItem(`vigil.setup.${DEPLOYMENT.vault}.Guest wallet 1`, "5");
  const state = {
    version: 1, now: 0, account: { id: "guest", label: "Guest wallet 1" }, accounts: [], market,
    hasVault: true, isLender: false, plainShares: 0n, gasWei: 0n, tickTimes: [], paused: false, faucetEmpty: false, yieldPaused: false, keeper: null,
  } as PublicState;
  const client = { preview: false, subscribe: () => () => {}, getState: () => state, refresh: () => {} } as unknown as VigilClient;
  render(
    <WalletProvider>
      <VigilProvider client={client}>
        <Borrow />
      </VigilProvider>
    </WalletProvider>,
  );
  return { says: screen.getByTestId("limit-now").textContent!, loan: (screen.getByRole("textbox") as HTMLInputElement).value };
}

describe("a step remembered for an earlier vault", () => {
  it("is ignored, so the setup starts from the beginning", () => {
    localStorage.setItem("vigil.setup.0x71b973aFEBFD303A967649f917c0Ee0381258DEa.Guest wallet 1", "3");
    localStorage.setItem("vigil.setup.Guest wallet 1", "3");
    const state = {
      version: 1, now: 0, account: { id: "guest", label: "Guest wallet 1" }, accounts: [], market: OPEN,
      hasVault: false, isLender: false, plainShares: 0n, gasWei: 0n, tickTimes: [], paused: false, faucetEmpty: false, yieldPaused: false, keeper: null,
    } as PublicState;
    const client = { preview: false, subscribe: () => () => {}, getState: () => state, refresh: () => {} } as unknown as VigilClient;
    render(
      <WalletProvider>
        <VigilProvider client={client}>
          <Borrow />
        </VigilProvider>
      </WalletProvider>,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Get free test shares");
  });
});

describe("the first loan offered", () => {
  it("fits the limit while open, whatever setting was chosen before a reload", () => {
    expect(step5(OPEN).loan).toBe("1200"); // unknown setting: the most careful one, 0.7 / 2.3 of $4,000
  });

  it("is 30% while closed, and says why", () => {
    const seen = step5(CLOSED);
    expect(seen.says).toContain("up to 30%");
    expect(seen.says).toContain("$400");
    expect(seen.says).toContain("shares cannot be sold");
    expect(seen.says).toContain("US market is closed");
    expect(seen.loan).toBe("1200");
  });

  it("is left empty when loans wait, with the reason", () => {
    expect(step5({ ...CLOSED, closePriceCents: null })).toEqual({ says: CHAIN_PROBLEMS.noClosingPrice, loan: "" });
    cleanup();
    expect(step5({ ...OPEN, priceCents: 0n, priceProblem: "old" })).toEqual({ says: PRICE_OLD, loan: "" });
  });
});
