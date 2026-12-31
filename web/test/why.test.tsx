// @vitest-environment jsdom
// What can leave the vault and why something did not move, under each state of the market; nothing while hidden.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Amount } from "../src/components/ui.tsx";
import { VigilProvider } from "../src/lib/vigil/context.tsx";
import type { MarketState, VigilClient } from "../src/lib/vigil/types";
import { borrowMost, borrowWhy, savingsWhy, unlockRoom, unlockWhy } from "../src/lib/vigil/why.ts";

afterEach(cleanup);

const UNIT = 1_000_000n;
const usd = (n: number) => BigInt(n) * UNIT;
const market = (more: Partial<MarketState> = {}): MarketState => ({
  priceCents: 38_459n, open: true, inPreCloseWindow: false, strictTarget: false, forcedSession: null,
  priceMultiplierBps: null, demoEndsAt: null, closePriceCents: null, priceProblem: null, ...more,
});
const OPEN = market();
const PRE = market({ inPreCloseWindow: true });
const CLOSED = market({ open: false, closePriceCents: 38_459n });
const NO_CLOSE = market({ open: false });
const owes = (debt: number, savings = 0) => ({ stock: 10n * UNIT, debt: usd(debt), savings: usd(savings), choices: { caution: 0 as const } });

describe("the most that can still be borrowed", () => {
  it("is one figure, on the key and in the sentence after a refusal", () => {
    // Seen on testnet: "Most: $8.66" beside "about $7 more". Both now allow for the interest added since.
    const most = borrowMost(owes(1_100), CLOSED);
    expect(most).toBe(usd(1_153) + 770_000n - usd(1_100) - 1_100_000n);
    expect(borrowWhy(owes(1_100), CLOSED, usd(1_000))).toContain(`about $${Number(most / UNIT)} more`);
    expect(borrowMost(owes(0), CLOSED)).toBe(usd(1_153) + 770_000n);
  });
});

describe("shares that can leave", () => {
  it("are all of them without a debt, whatever the hour or the price", () => {
    for (const m of [OPEN, PRE, CLOSED, NO_CLOSE, market({ priceProblem: "old" })]) {
      expect(unlockRoom(owes(0), m)).toBe(10n * UNIT);
      expect(unlockWhy(owes(0), m)).toBeNull();
    }
  });

  it("keep the caution's level while open", () => {
    // 1,000 owed at Balanced (1.7): 1,701 x 100 / (384.59 x 70) = 6.32 shares stay.
    expect(unlockRoom(owes(1_000), OPEN)).toBe(3_678_000n);
    expect(unlockWhy(owes(1_000), OPEN, 3n * UNIT)).toBeNull();
    expect(unlockWhy(owes(1_000), OPEN, 5n * UNIT)).toBe("You owe $1,000. You can unlock up to 3.678 shares now. To unlock 5 shares, pay back about $210 first.");
  });

  it("keep 30% while closed, and say what to pay back", () => {
    expect(unlockRoom(owes(1_550), CLOSED)).toBe(0n);
    expect(unlockWhy(owes(1_550), CLOSED)).toBe("You owe $1,550. Your 10 shares can cover $1,153 while the market is closed. Pay back about $398 first.");
    expect(unlockRoom(owes(1_000), CLOSED)).toBe(1_324_000n);
  });

  it("keep 30% at the price now before a close", () => {
    expect(unlockRoom(owes(1_000), PRE)).toBe(1_324_000n);
    expect(unlockWhy(owes(1_550), PRE)).toContain("while the market is about to close");
  });

  it("are none while something is owed and no closing price was recorded", () => {
    expect(unlockRoom(owes(100), NO_CLOSE)).toBe(0n);
    expect(unlockWhy(owes(100), NO_CLOSE)).toContain("closing price was not recorded");
  });

  it("never exceed what the contract's own rule releases", async () => {
    const { withdrawStock } = await import("../src/lib/vigil/engine.ts");
    for (const [m, debt] of [[OPEN, 1_000], [OPEN, 1], [CLOSED, 1_000], [PRE, 1_153]] as const) {
      const room = unlockRoom(owes(debt), m);
      const v = { ...owes(debt), version: 0, caution: 0 } as never;
      const asked = withdrawStock(v, room, { ...m, valid: true, confirmed: true, possiblyStale: false, preClose: m.inPreCloseWindow, closePriceCents: m.closePriceCents ?? undefined } as never);
      expect(asked).toBe(room);
    }
  });
});

describe("after a quiet refusal", () => {
  it("says what Borrow allows", () => {
    expect(borrowWhy(owes(1_000), CLOSED, usd(500))).toBe("You can borrow about $152 more while the market is closed. Ask for that or less.");
    expect(borrowWhy(owes(1_550), CLOSED, usd(1))).toContain("all your locked shares allow");
    expect(borrowWhy(owes(1_000), CLOSED, usd(10))).toContain("unused money");
  });

  it("says why savings stay", () => {
    expect(savingsWhy(owes(1_000), OPEN)).toBe("You have no safety savings to take.");
    expect(savingsWhy(owes(1_700, 50), OPEN)).toContain("Pay back about $");
    expect(savingsWhy(owes(100, 50), NO_CLOSE)).toContain("closing price was not recorded");
  });

  const refusing = { preview: false, subscribe: () => () => {}, getState: () => null, refresh: () => {} } as unknown as VigilClient;

  it("shows the reason under the key, and drops it when the amount changes", async () => {
    const why = vi.fn(() => "Pay back about $398 first.");
    const after = () => "You will have 0 shares locked.";
    render(
      <VigilProvider client={refusing}>
        <Amount unit="shares" button="Unlock shares" action={async () => ({ status: "nothing-moved" })} why={why} after={after} />
      </VigilProvider>,
    );
    const input = screen.getByLabelText("How many?");
    fireEvent.change(input, { target: { value: "10" } });
    expect(screen.queryByTestId("why")).toBeNull();
    fireEvent.submit(input.closest("form")!);
    expect((await screen.findByTestId("why")).textContent).toBe("Pay back about $398 first.");
    expect(why).toHaveBeenCalledWith(10n * UNIT);
    expect(document.body.textContent).toContain("Nobody else can see why.");
    fireEvent.change(input, { target: { value: "1" } });
    expect(screen.queryByTestId("why")).toBeNull();
    expect(document.body.textContent).toContain("You will have 0 shares locked.");
  });
});
