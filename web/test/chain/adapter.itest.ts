// The chain adapter against VigilVault and its libraries on the local fhevm mock: the real encryption path and
// access list, cleartext values instead of FHE.
import { createWalletClient, custom, UserRejectedRequestError } from "viem";
import { hardhat } from "viem/chains";
import { beforeAll, describe, expect, it } from "vitest";
import { VAULT_ABI } from "../../src/lib/chain/abi.ts";
import type { ChainVigilClient } from "../../src/lib/chain/client.ts";
import type { FheFactory } from "../../src/lib/chain/fhe.ts";
import { CHAIN_PROBLEMS, SAVINGS_HELD } from "../../src/content/copy.ts";
import { guestWallets } from "../../src/lib/guest/client.ts";
import type { ActionResult } from "../../src/lib/vigil/types";
import { artifact, client as newClient, deployAll, fundGas, localFhe, node, publicClient, send, transport, unlocked } from "./local.ts";

const UNIT = 1_000_000n;
const done = { status: "done" };
const nothing = { status: "nothing-moved" };
/** Interest of a few seconds is a few micro-dollars. */
const about = (got: bigint, want: bigint) => expect(Number(got - want) / 1e6).toBeCloseTo(0, 2);

let at: Awaited<ReturnType<typeof deployAll>>;
let fhe: FheFactory;
let vigil: ChainVigilClient;

const ok = async (action: Promise<ActionResult>) => expect(await action).toEqual(done);
const state = () => vigil.getState()!;
const me = () => guestWallets.address(guestWallets.active());

beforeAll(async () => {
  at = await deployAll();
  fhe = await localFhe();
  vigil = newClient(at.vault, fhe);
});

/** The stages a screen would show while `run` is under way, each once. */
async function stages(client: typeof vigil, run: () => Promise<unknown>) {
  const seen: string[] = [];
  const stop = client.subscribe(() => {
    const now = client.getState()?.working ?? "-";
    if (now !== seen.at(-1)) seen.push(now);
  });
  await run();
  stop();
  return seen.filter((s) => s !== "-");
}

describe("interface", () => {
  it("matches the compiled IVigilVault", () => {
    const { abi } = artifact("generated/interfaces/IVigilVault.sol", "IVigilVault");
    type Item = { type: string; name?: string; inputs?: { type: string; components?: { type: string }[] }[]; outputs?: Item["inputs"] };
    const types = (list: Item["inputs"] = []): string =>
      list.map((p) => (p.components ? `(${types(p.components)})` : p.type)).join(",");
    const signature = (i: Item) => `${i.type} ${i.name}(${types(i.inputs)})${i.type === "function" ? types(i.outputs) : ""}`;
    const compiled = new Set((abi as Item[]).map(signature));
    // `paused` and the rest of the views are in the interface too; only admin calls are left out.
    for (const item of VAULT_ABI as unknown as Item[]) expect(compiled).toContain(signature(item));
  });
});

describe("guest on chain", () => {
  it("starts with a browser wallet and no vault", async () => {
    await ok(vigil.tryAsGuest());
    await fundGas(me());
    await vigil.sync();
    expect(vigil.preview).toBe(false);
    expect(state().account!.id).toBe("guest");
    expect(state().hasVault).toBe(false);
    expect(state().market.priceCents).toBe(40_000n);
    expect(state().problem).toBeUndefined();
  });

  it("takes test shares, wraps, opens a vault and deposits", async () => {
    // The limit follows the market hours (D38), and this chain's clock is wherever it happens to be.
    await ok(vigil.forceSession("open"));
    await ok(vigil.takeTestShares());
    await ok(vigil.wrap(10n * UNIT));
    await ok(vigil.openVault({ trigger: 2, share: 1, caution: 0 }));
    await ok(vigil.deposit(10n * UNIT));
    expect(state().hasVault).toBe(true);
    expect(state().plainShares).toBe(0n);
    const { vault, balances } = await vigil.reveal();
    expect(vault!.stock).toBe(10n * UNIT);
    expect(vault!.choices).toEqual({ trigger: 2, share: 1, caution: 0 });
    expect(vault!.borrowAprBps).toBe(500);
    expect(vault!.maxBorrow).toBe(1_647_058_715n); // $4,000 x 0.7 / 1.7, rounded as the vault rounds it
    expect(balances.wrappedShares).toBe(0n);
  });

  it("changes the choices", async () => {
    await ok(vigil.setChoices({ trigger: 1, share: 1, caution: 0 }));
    expect((await vigil.reveal()).vault!.choices).toEqual({ trigger: 1, share: 1, caution: 0 });
  });

  it("forces the session, then borrows within the limit only", async () => {
    await ok(vigil.forceSession("open"));
    expect(state().market.forcedSession).toBe("open");
    expect(await vigil.borrow(1_647_058_716n)).toEqual(nothing); // one micro-dollar over, read from lastMoved
    // No closing price was ever recorded on this chain, so while closed loans wait.
    await ok(vigil.forceSession("closed"));
    expect(await vigil.borrow(100n * UNIT)).toEqual({ status: "refused", reason: CHAIN_PROBLEMS.noClosingPrice });
    // Before a close: 30% of $4,000 (D38).
    await ok(vigil.forceSession("closing-soon-daily"));
    expect((await vigil.reveal()).vault!.maxBorrow).toBe(1_200n * UNIT);
    expect(await vigil.borrow(1_200n * UNIT + 1n)).toEqual(nothing);
    await ok(vigil.borrow(1_200n * UNIT));
    await ok(vigil.forceSession("open"));
    const { vault, balances } = await vigil.reveal();
    about(vault!.debt, 1_200n * UNIT);
    expect(balances.dollars).toBe(1_200n * UNIT);
  });

  it("says what it is waiting for, and hides nothing for a loan the market refuses", async () => {
    expect(await stages(vigil, () => ok(vigil.borrow(1n * UNIT)))).toEqual(["ready", "hiding-amount", "sending", "chain", "reading"]);
    expect(vigil.getState()!.working).toBeUndefined();
    await ok(vigil.forceSession("closed"));
    expect(await stages(vigil, () => vigil.borrow(1n * UNIT))).toEqual(["ready"]);
    await ok(vigil.forceSession("open"));
    await ok(vigil.repay(1n * UNIT));
  });

  it("repays, takes dollars, supplies and withdraws", async () => {
    await ok(vigil.repay(200n * UNIT));
    await ok(vigil.takeTestDollars());
    await ok(vigil.supply(500n * UNIT));
    await ok(vigil.withdrawSupply(100n * UNIT));
    expect(await vigil.withdrawSavings(1n * UNIT)).toEqual(nothing);
    expect(state().isLender).toBe(true);
    const { vault, balances } = await vigil.reveal();
    about(vault!.debt, 1_000n * UNIT);
    about(balances.supplied, 400n * UNIT);
    expect(balances.dollars).toBe(1_600n * UNIT);
    expect([balances.lenderAprBps, balances.lenderAprPausedBps]).toEqual([325, 0]);
  });

  it("refuses a real decryption attempt by another key", async () => {
    const answer = await vigil.readDebtAsStranger();
    expect(answer.denied).toBe(true);
    expect(answer.message).toContain("the encryption system (Zama) said no");
  });

  it("runs the five keeper steps: a safe vault stays, a 25% rise is locked into savings", async () => {
    await ok(vigil.runKeeper());
    let seen = await vigil.reveal();
    expect(seen.history.map((h) => h.code)).toEqual([0]);
    expect(seen.vault!.stock).toBe(10n * UNIT);
    expect(state().keeper).toBeNull();

    await ok(vigil.setPriceMultiplier(12_500));
    expect(state().market.priceCents).toBe(50_000n);
    await ok(vigil.runKeeper());
    seen = await vigil.reveal();
    expect(seen.history.map((h) => h.code)).toEqual([1, 0]);
    expect(seen.vault!.stock).toBeLessThan(10n * UNIT);
    expect(seen.vault!.savings).toBeGreaterThan(290n * UNIT);
    expect(state().tickTimes).toHaveLength(2);
  });

  it("continues a pass that stopped part way, and restarts a stale one", async () => {
    await send(at.vault, "function tickAccrue(address)", [me()]);
    await vigil.sync();
    expect(state().keeper).toEqual({ done: 1, total: 5, running: false });
    // While the plan is fresh the savings are held for the repayment.
    expect(await vigil.withdrawSavings(1n * UNIT)).toEqual({ status: "refused", reason: SAVINGS_HELD });
    await ok(vigil.continueKeeper());
    expect((await vigil.reveal()).history).toHaveLength(3);

    await send(at.vault, "function tickAccrue(address)", [me()]);
    await send(at.vault, "function tickDefend(address)", [me()]);
    await ok(vigil.setPriceMultiplier(7_000)); // more than 2% away from the plan
    expect(state().market.priceMultiplierBps).toBe(7_000);
    expect(state().market.demoEndsAt).not.toBeNull();
    await ok(vigil.runKeeper());
    const seen = await vigil.reveal();
    expect(seen.history).toHaveLength(4);
    await ok(vigil.endScenario());
    expect(state().market.priceMultiplierBps).toBeNull();
    expect(state().market.forcedSession).toBeNull();
    expect(await vigil.continueKeeper()).toMatchObject({ status: "refused" });
  });

  it("withdraws shares, and nothing when that would leave the vault unsafe", async () => {
    await ok(vigil.forceSession("open"));
    expect(await vigil.withdrawStock(9n * UNIT)).toEqual(nothing);
    await ok(vigil.withdrawStock(1n * UNIT));
  });

  it("books a lender's interest when the keeper runs, also without a vault", async () => {
    await ok(vigil.newGuestWallet());
    await fundGas(me());
    await ok(vigil.takeTestDollars());
    await ok(vigil.supply(1_000n * UNIT));
    await node.increaseTime({ seconds: 12 * 3600 });
    await node.mine({ blocks: 1 });
    await ok(vigil.runKeeper());
    const { balances } = await vigil.reveal();
    expect(balances.supplied).toBeGreaterThan(1_000n * UNIT); // 3.25% a year for 12 hours is $0.04
    expect(balances.supplied).toBeLessThan(1_001n * UNIT);
    vigil.switchAccount("guest");
    await vigil.sync();
  });

  it("keeps a second guest wallet apart", async () => {
    await ok(vigil.newGuestWallet());
    await fundGas(me());
    await vigil.sync();
    expect(state().account!.id).toBe("guest-3");
    expect(state().hasVault).toBe(false);
    await ok(vigil.forceSession("open")); // a shut market is named first
    expect(await vigil.borrow(1n * UNIT)).toEqual({ status: "refused", reason: CHAIN_PROBLEMS.noVault });
    vigil.switchAccount("guest");
    expect(vigil.getState()).toBeNull(); // the other wallet's screen is gone at once
    await vigil.sync();
    expect(state().hasVault).toBe(true);
  });

  it("says so when there is no gas", async () => {
    await ok(vigil.newGuestWallet());
    expect(await vigil.takeTestShares()).toEqual({ status: "refused", reason: CHAIN_PROBLEMS.noGasGuest });
    vigil.switchAccount("guest");
  });
});

/** An injected wallet: the node signs for an unlocked account, and the test can make it misbehave. */
async function injected(behaviour: { chainId?: number; reject?: string; signatures: number }) {
  const [, , address] = await unlocked();
  const upstream = transport()({ chain: hardhat });
  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      if (behaviour.reject === method) throw new UserRejectedRequestError(new Error("User rejected the request."));
      if (method === "eth_chainId" && behaviour.chainId) return `0x${behaviour.chainId.toString(16)}`;
      if (method.startsWith("wallet_")) throw new Error("not supported");
      if (method.startsWith("eth_signTypedData")) behaviour.signatures++;
      return upstream.request({ method, params } as never);
    },
  };
  return createWalletClient({ account: address!, chain: hardhat, transport: custom(provider, { retryCount: 0 }) });
}

describe("own wallet", () => {
  it("confirms each step there and signs once to read many values", async () => {
    const behaviour = { signatures: 0 };
    const own = newClient(at.vault, fhe);
    own.setOwnWallet(await injected(behaviour));
    await own.sync();
    expect(own.getState()!.account!.id).toBe("own");
    await ok(own.takeTestShares());
    await ok(own.wrap(2n * UNIT));
    await ok(own.openVault({ trigger: 1, share: 1, caution: 0 }));
    await ok(own.deposit(2n * UNIT));
    await ok(own.takeTestDollars());
    await ok(own.supply(10n * UNIT));
    // The wallet is asked, then the chain: and a signature for reading is announced as it is asked.
    expect(await stages(own, () => ok(own.takeTestShares()))).toEqual(["ready", "approve", "chain", "reading"]);
    const signer = newClient(at.vault, fhe);
    signer.setOwnWallet(await injected({ signatures: 0 }));
    await signer.sync();
    expect(await stages(signer, () => signer.reveal())).toEqual(["approve"]);
    behaviour.signatures = 0;
    const fresh = newClient(at.vault, fhe);
    fresh.setOwnWallet(await injected(behaviour));
    const { vault, balances } = await fresh.reveal();
    expect(vault!.stock).toBe(2n * UNIT);
    expect(balances.supplied).toBe(10n * UNIT);
    expect(behaviour.signatures).toBe(1);
  });

  it("names a rejected transaction and a rejected signature", async () => {
    const behaviour: Parameters<typeof injected>[0] = { signatures: 0 };
    const own = newClient(at.vault, fhe);
    own.setOwnWallet(await injected(behaviour));
    behaviour.reject = "eth_sendTransaction";
    expect(await own.takeTestShares()).toEqual({ status: "refused", reason: CHAIN_PROBLEMS.rejected });
    behaviour.reject = "eth_signTypedData_v4";
    const before = await publicClient.getTransactionCount({ address: (await unlocked())[2]! });
    expect(await own.deposit(1n)).toEqual({ status: "refused", reason: CHAIN_PROBLEMS.rejected });
    expect(await publicClient.getTransactionCount({ address: (await unlocked())[2]! })).toBe(before);
    await expect(own.reveal()).rejects.toThrow(CHAIN_PROBLEMS.rejected);
  });

  it("asks to switch network and says so when the wallet stays elsewhere", async () => {
    const own = newClient(at.vault, fhe);
    own.setOwnWallet(await injected({ chainId: 1, signatures: 0 }));
    expect(await own.takeTestShares()).toEqual({ status: "refused", reason: CHAIN_PROBLEMS.wrongNetwork });
  });
});

describe("relayer down", () => {
  it("says so, and never reports a refusal it did not get", async () => {
    const down = () => Promise.reject(Object.assign(new Error("fetch failed"), { code: "RELAYER_REQUEST_FAILED" }));
    const broken: FheFactory = async () => ({ encrypt: down, permit: down, decrypt: down });
    const cut = newClient(at.vault, broken);
    await cut.tryAsGuest();
    cut.switchAccount("guest");
    await ok(cut.forceSession("open"));
    expect(await cut.borrow(1n * UNIT)).toEqual({ status: "refused", reason: CHAIN_PROBLEMS.relayer });
    await expect(cut.reveal()).rejects.toThrow(CHAIN_PROBLEMS.relayer);
    await expect(cut.readDebtAsStranger()).rejects.toThrow(CHAIN_PROBLEMS.relayer);
  });
});
