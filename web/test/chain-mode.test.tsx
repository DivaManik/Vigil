// @vitest-environment jsdom
// Which adapter the site uses, and that no preview wording reaches a chain screen (nor preview data: there is none).
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Borrow } from "../src/components/borrow.tsx";
import { Demo } from "../src/components/demo.tsx";
import { History } from "../src/components/history.tsx";
import { Lend } from "../src/components/lend.tsx";
import { Footer, Header, Page, Strip } from "../src/components/frame.tsx";
import { Privacy } from "../src/components/privacy.tsx";
import { CHAIN_LABEL, CHAIN_PROBLEMS, PREVIEW_LABEL } from "../src/content/copy.ts";
import { explain, retryWhenBusy, sentence } from "../src/lib/chain/errors.ts";
import { DEPLOYED, DEPLOYMENT } from "../src/lib/chain/deployment.ts";
import { useClient, useReveal, VigilProvider } from "../src/lib/vigil/context.tsx";
import type { PublicState, Revealed, VigilClient } from "../src/lib/vigil/types";
import { WalletProvider } from "../src/lib/wallet.tsx";

afterEach(cleanup);
vi.mock("next/navigation", () => ({ usePathname: () => "/app", useRouter: () => ({ push: () => {} }) }));

const STATE: PublicState = {
  version: 1,
  now: Date.parse("2027-01-06T15:00:00Z"),
  account: { id: "guest", label: "Guest wallet 1" },
  accounts: [{ id: "guest", label: "Guest wallet 1" }],
  market: {
    priceCents: 40_000n, open: true, inPreCloseWindow: false, strictTarget: false,
    forcedSession: null, priceMultiplierBps: null, demoEndsAt: null, closePriceCents: null, priceProblem: null,
  },
  hasVault: true, isLender: true, plainShares: 0n, gasWei: 10n ** 17n, tickTimes: [Date.parse("2027-01-06T14:00:00Z")],
  paused: false, faucetEmpty: false, yieldPaused: false, keeper: null,
};

/** Only what rendering needs; the real adapter is tested against a local chain in test/chain. */
const chain = { preview: false, subscribe: () => () => {}, getState: () => STATE, refresh: () => {} } as unknown as VigilClient;

describe("deployment file", () => {
  it("keeps the preview adapter while it names no vault", () => {
    expect(DEPLOYMENT.chainId).toBe(97);
    expect(DEPLOYED).toBe(DEPLOYMENT.vault !== "");
    if (DEPLOYED) return;
    let preview: boolean | undefined;
    const Probe = () => ((preview = useClient().preview), null);
    render(
      <VigilProvider>
        <Probe />
      </VigilProvider>,
    );
    expect(preview).toBe(true);
  });
});

describe("screens over the chain adapter", () => {
  it("put the price chart first on the loan card, once", async () => {
    const t = Math.floor(Date.now() / 1000) - 300;
    const points = [{ t, o: 384.59, h: 384.59, l: 384.59, c: 384.59 }];
    vi.stubGlobal("fetch", async () => Response.json({ label: "Venus price on BNB Chain mainnet", bucketSeconds: 300, updatedAt: t, points, closes: [] }));
    const { container, findAllByTestId } = render(
      <WalletProvider>
        <VigilProvider client={chain}>
          <Borrow />
        </VigilProvider>
      </WalletProvider>,
    );
    expect(await findAllByTestId("price-history")).toHaveLength(1);
    const card = container.querySelector('section[aria-label="Your loan"]')!;
    expect(card.firstElementChild!.querySelector('[data-testid="price-history"]')).toBeTruthy();
    expect(card.textContent).toContain("$384.59");
    vi.unstubAllGlobals();
  });

  it("say nothing about a preview", async () => {
    await act(async () => {
      render(
        <WalletProvider>
          <VigilProvider client={chain}>
            <Strip />
            <Header />
            <Page>
              <Borrow />
              <Lend />
              <History />
              <Demo />
              <Privacy />
            </Page>
            <Footer />
          </VigilProvider>
        </WalletProvider>,
      );
    });
    expect(document.body.textContent).toContain(CHAIN_LABEL);
    expect(document.body.textContent).not.toContain(PREVIEW_LABEL);
    expect(document.body.textContent).not.toMatch(/preview|simulated/i);
  });
});

describe("messages for failures", () => {
  const nested = (error: object) => new Error("outer", { cause: error });
  it.each([
    [{ code: 4001 }, CHAIN_PROBLEMS.rejected],
    [{ code: "SIGNING_REJECTED" }, CHAIN_PROBLEMS.rejected],
    [{ message: "insufficient funds for gas * price + value" }, CHAIN_PROBLEMS.noGas],
    [{ name: "ChainMismatchError" }, CHAIN_PROBLEMS.wrongNetwork],
    [{ code: "RELAYER_REQUEST_FAILED" }, CHAIN_PROBLEMS.relayer],
    [{ data: { errorName: "PlanExpired" } }, CHAIN_PROBLEMS.stalePlan],
    [{ data: { errorName: "TickOutOfOrder" } }, CHAIN_PROBLEMS.stalePlan],
    [{ name: "HttpRequestError" }, CHAIN_PROBLEMS.rpc],
  ])("%o", (thrown, message) => {
    expect(explain(nested(thrown))).toBe(message);
  });
  // What viem threw on testnet when the public node refused a send, with its full report as the message.
  const full = Object.assign(new Error("Transaction creation failed.\n\nURL: https://node\nRequest body: 0x02f8"), {
    shortMessage: "Transaction creation failed.",
    details: "txpool is full",
  });
  it("names a full node", () => {
    expect(sentence(nested(full))).toBe(CHAIN_PROBLEMS.busy);
  });
  it("never shows a library report for an unknown failure", () => {
    expect(sentence(Object.assign(new Error("x\nURL: https://node"), { shortMessage: "Execution failed." }))).toBe(CHAIN_PROBLEMS.unknown);
  });
  // viem puts the reason on a second line; cutting there once left "reverted with the following reason:" and nothing.
  it("says in plain words that a step was turned down, and what to do", () => {
    const thrown = Object.assign(new Error("x"), { name: "ContractFunctionRevertedError", shortMessage: 'The contract function "tickFinish" reverted with the following reason:\nsomething' });
    expect(sentence(nested(thrown))).toBe(CHAIN_PROBLEMS.reverted);
    expect(sentence(new Error("execution reverted"))).toBe(CHAIN_PROBLEMS.reverted);
    expect(sentence(nested({ name: "WaitForTransactionReceiptTimeoutError" }))).toBe(CHAIN_PROBLEMS.slow);
  });
  it("sends again while the node is full, and only then", async () => {
    let calls = 0;
    await expect(retryWhenBusy(async () => (++calls < 3 ? Promise.reject(full) : "sent"), 0)).resolves.toBe("sent");
    calls = 0;
    await expect(retryWhenBusy(async () => (++calls, Promise.reject(full)), 0)).rejects.toBe(full);
    expect(calls).toBe(4);
    calls = 0;
    await expect(retryWhenBusy(async () => (++calls, Promise.reject(new Error("reverted"))), 0)).rejects.toThrow("reverted");
    expect(calls).toBe(1);
  });
  it("leaves the unknown alone", () => {
    expect(explain(new Error("something else"))).toBeNull();
  });
});

describe("sealed again", () => {
  it("stays sealed when a read that was under way comes back, and keeps the newest of two reads", async () => {
    const waiting: ((value: Revealed) => void)[] = [];
    let version = 1;
    let notify = () => {};
    const slow = {
      preview: false,
      subscribe: (l: () => void) => ((notify = l), () => {}),
      getState: () => ({ ...STATE, version }),
      refresh: () => {},
      reveal: () => new Promise<Revealed>((resolve) => waiting.push(resolve)),
    } as unknown as VigilClient;
    let snapshot = { ...STATE, version };
    slow.getState = () => (snapshot.version === version ? snapshot : (snapshot = { ...STATE, version }));
    let hook!: ReturnType<typeof useReveal>;
    const Probe = () => ((hook = useReveal()), null);
    render(
      <VigilProvider client={slow}>
        <Probe />
      </VigilProvider>,
    );
    const values = (n: number) => ({ balances: n, vault: null, history: [] }) as unknown as Revealed;
    const answer = async (i: number, n: number) => act(async () => waiting[i]!(values(n)));
    const changed = () => act(() => (version++, notify()));

    act(() => hook.reveal());
    await answer(0, 1);
    changed(); // a second read starts
    changed(); // and a third, before the second is back
    await answer(2, 3);
    await answer(1, 2);
    expect(hook.values!.balances).toBe(3);
    changed();
    act(() => hook.hide());
    await answer(3, 4);
    expect(hook.values).toBeNull();
    expect(hook.pending).toBe(false);
  });
});
