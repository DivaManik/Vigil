import { describe, expect, it } from "vitest";
import { UNIT } from "../src/lib/vigil/units.ts";
import { BALANCED, funded, run, setup, usd } from "./helpers.ts";

describe("vault", () => {
  it("publishes no amounts in the public state", async () => {
    const { client } = await funded(1600);
    const state = client.getState();
    for (const key of ["stock", "debt", "savings", "supplied", "dollars", "vault", "balances"])
      expect(state).not.toHaveProperty(key);
    const { vault } = await client.reveal();
    expect(vault).toMatchObject({ stock: 10n * UNIT, debt: usd(1600) });
  });

  it("moves nothing, quietly, when the loan is over the limit (D14)", async () => {
    const { client } = await funded(0);
    const before = (await client.reveal()).vault!;
    // Balanced: 4000 * 70% / 1.7, less the contract's shift rounding (D33).
    expect(before.maxBorrow).toBe(1_647_058_715n);
    expect(await client.borrow(usd(1700))).toEqual({ status: "nothing-moved" });
    expect((await client.reveal()).vault!.debt).toBe(0n);
    expect(await client.borrow(before.maxBorrow)).toEqual({ status: "done" });
  });

  it("lends up to 30% of the value while the market is closed or about to close (D38)", async () => {
    for (const session of ["closed", "closing-soon-daily", "closing-soon-long"] as const) {
      const { client } = await funded(0);
      await client.forceSession(session);
      expect((await client.reveal()).vault!.maxBorrow).toBe(usd(1200));
      expect(await client.borrow(usd(1200) + 1n)).toEqual({ status: "nothing-moved" });
      expect(await client.borrow(usd(1200))).toEqual({ status: "done" });
    }
  });

  it("counts the lower of the closing price and the price now while closed", async () => {
    const { client } = await funded(0);
    await client.forceSession("closed");
    await client.setPriceMultiplier(12_500); // above the close: the close counts
    expect((await client.reveal()).vault!.maxBorrow).toBe(usd(1200));
    await client.setPriceMultiplier(7000); // below the close: the price now counts
    expect((await client.reveal()).vault!.maxBorrow).toBe(usd(840));
  });

  it("lets repay and withdraw work while paused, and refuses a risky withdrawal quietly", async () => {
    const { client } = await funded(1600);
    client.setPaused(true);
    expect(await client.borrow(usd(1))).toMatchObject({ status: "refused" });
    expect(await client.withdrawStock(5n * UNIT)).toEqual({ status: "nothing-moved" });
    expect(await client.repay(usd(1600))).toEqual({ status: "done" });
    expect(await client.withdrawStock(10n * UNIT)).toEqual({ status: "done" });
  });

  it("pays out savings only at target health or with no debt", async () => {
    const t = await funded(1500, { ...BALANCED, share: 2 });
    const locked = (await run(t.client, 125)).vault;
    await t.client.setPriceMultiplier(8500); // below the 1.7 target
    expect(await t.client.withdrawSavings(usd(1))).toEqual({ status: "nothing-moved" });
    await t.client.setPriceMultiplier(12500);
    expect(await t.client.withdrawSavings(usd(100))).toEqual({ status: "done" });
    const after = await t.client.reveal();
    expect(after.vault!.savings).toBeLessThanOrEqual(locked.savings - usd(100));
    expect(after.balances.dollars).toBe(usd(1600));
    // More than is held pays all of it, and no debt needs no health check.
    await t.client.setPriceMultiplier(5000);
    await t.client.repay(usd(1500));
    expect(await t.client.withdrawSavings(usd(10_000))).toEqual({ status: "done" });
    expect((await t.client.reveal()).vault!.savings).toBe(0n);
  });

  it("holds savings while a run has added interest but not yet repaid, and says so", async () => {
    const t = await funded(1500, { ...BALANCED, share: 2 });
    await run(t.client, 125);
    t.client.interruptKeeperAfter(1);
    await t.client.runKeeper();
    expect(await t.client.withdrawSavings(usd(1))).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("Nothing moved (refused privately). The robot is in the middle of checking"),
    });
    await t.client.continueKeeper();
    expect(await t.client.withdrawSavings(usd(1))).toEqual({ status: "done" });
  });

  it("keeps each wallet's vault to itself", async () => {
    const { client } = await funded(1600);
    await client.newGuestWallet();
    expect((await client.reveal()).vault).toBeNull();
    expect(await client.withdrawStock(UNIT)).toMatchObject({ status: "refused" });
    expect(await client.readDebtAsStranger()).toMatchObject({ denied: true });
  });

  it("tells the truth when the guest faucet is empty", async () => {
    const { client } = setup();
    client.setFaucetEmpty(true);
    expect(await client.tryAsGuest()).toMatchObject({ status: "refused", reason: expect.stringContaining("MetaMask") });
    expect(client.getState().account).toBeNull();
  });

  it("surfaces a failed transaction as an error, once", async () => {
    const { client } = await funded(0);
    client.failNextAction();
    await expect(client.borrow(usd(1))).rejects.toThrow("nothing was sent");
    expect(await client.borrow(usd(1))).toEqual({ status: "done" });
  });
});

describe("robot", () => {
  it("locks part of a 25% rise and ignores a 10% rise", async () => {
    const { client } = await funded(1600);
    expect((await run(client, 110)).code).toBe(0);
    const { vault, code } = await run(client, 125);
    expect(code).toBe(1);
    expect(vault.stock).toBeLessThan(10n * UNIT);
    expect(vault.savings).toBeGreaterThan(0n);
  });

  it("repays from savings first and keeps the shares (code 2)", async () => {
    const { client } = await funded(1500, { ...BALANCED, share: 2 });
    const locked = (await run(client, 125)).vault;
    const { vault, code } = await run(client, 75);
    expect(code).toBe(2);
    expect(vault.stock).toBe(locked.stock);
    expect(vault.debt).toBeLessThan(locked.debt);
    expect(vault.savings).toBeLessThan(locked.savings);
  });

  it("sells at most 5% per 2 minute demo cooldown (code 4)", async () => {
    const t = await funded(1600);
    const first = await run(t.client, 75);
    expect(first.code).toBe(4);
    // 10 shares x floor(2^20 / 20) >> 20: a shade under 5% (D33).
    expect(first.vault.stock).toBe(10n * UNIT - 499_992n);
    const during = await run(t.client);
    expect(during).toMatchObject({ code: 7 });
    expect(during.vault.stock).toBe(first.vault.stock);
    expect(during.vault.cooldownEndsAt).not.toBeNull();
    expect(t.client.getState()).not.toHaveProperty("cooldownEndsAt");
    t.pass(121);
    expect((await run(t.client)).code).toBe(4);
  });

  it("sells what is needed in an emergency, with no penalty (code 5)", async () => {
    const { client } = await funded(1600);
    const { vault, code } = await run(client, 50);
    expect(code).toBe(5);
    expect(vault.stock).toBeLessThan((10n * UNIT * 95n) / 100n);
    expect(vault.stock).toBeGreaterThan(0n);
    expect(vault.health).toBe("Safe");
  });

  it("sells nothing while the market is closed and reports danger (code 6)", async () => {
    const { client } = await funded(1600);
    await client.forceSession("closed");
    const { vault, code } = await run(client, 75);
    expect(code).toBe(6);
    expect(vault.stock).toBe(10n * UNIT);
    expect(vault.health).toBe("Danger");
  });

  it("says not at target, not danger, when only the stricter weekend target is missed (code 7)", async () => {
    const { client } = await funded(1600);
    await client.forceSession("closing-soon-long");
    // HF 1.49: above the 1.4 defend target, below the 1.6 long-close target.
    expect((await run(client, 85)).code).toBe(4);
    expect((await run(client)).code).toBe(7); // cooling down
  });

  it("makes a vault safer before a long close even without a fall (code 3)", async () => {
    const { client } = await funded(1500, { ...BALANCED, share: 2 });
    await run(client, 125);
    const watch = await run(client, 85);
    expect(watch).toMatchObject({ code: 0 });
    expect(watch.vault.health).toBe("Watch");
    await client.forceSession("closing-soon-daily");
    expect((await run(client)).code).toBe(0);
    await client.forceSession("closing-soon-long");
    const { vault, code } = await run(client);
    expect(code).toBe(3);
    expect(vault.debt).toBeLessThan(watch.vault.debt);
  });

  it("acts earlier on a Very careful vault than on a Balanced one", async () => {
    const t = await funded(1150);
    await t.client.newGuestWallet();
    await funded(1150, { ...BALANCED, caution: 2 }, t);
    await run(t.client, 70).then((r) => expect(r.code).toBe(4));
    t.client.switchAccount("guest");
    expect((await t.client.reveal()).history[0]!.code).toBe(0);
  });
});

describe("keeper pass", () => {
  it("stops part way, changes nothing until it is continued, then finishes", async () => {
    const t = await funded(1600);
    await t.client.setPriceMultiplier(5000);
    t.client.interruptKeeperAfter(2);
    expect(await t.client.runKeeper()).toMatchObject({ status: "refused", reason: expect.stringContaining("step 2 of 5") });
    expect(t.client.getState().keeper).toEqual({ done: 2, total: 5, running: false });
    expect((await t.client.reveal()).history).toHaveLength(0);
    expect(await t.client.continueKeeper()).toEqual({ status: "done" });
    expect((await t.client.reveal()).history[0]!.code).toBe(5);
    expect(await t.client.continueKeeper()).toMatchObject({ status: "refused" });
  });

  it("repays from savings at the defend step, and an owner call does not cancel the pending sale (D20)", async () => {
    const t = await funded(1600);
    await t.client.setPriceMultiplier(5000);
    t.client.interruptKeeperAfter(2);
    await t.client.runKeeper();
    expect(await t.client.repay(usd(1))).toEqual({ status: "done" });
    await t.client.continueKeeper();
    expect((await t.client.reveal()).history[0]!.code).toBe(5);
  });

  it("changes the vault at the sell step and records it at the finish step, even if the price then moves", async () => {
    const t = await funded(1600);
    await t.client.setPriceMultiplier(5000);
    t.client.interruptKeeperAfter(4);
    await t.client.runKeeper();
    const sold = await t.client.reveal();
    expect(sold.vault!.debt).toBeLessThan(usd(1600));
    expect(sold.history).toHaveLength(0);
    await t.client.setPriceMultiplier(5500);
    expect(await t.client.continueKeeper()).toEqual({ status: "done" });
    const after = await t.client.reveal();
    expect(after.history.map((h) => h.code)).toEqual([5]);
    expect(after.vault!.stock).toBe(sold.vault!.stock);
  });

  it("starts again when the price moves more than 2% under a pending plan (D25)", async () => {
    const t = await funded(1600);
    await t.client.setPriceMultiplier(5000);
    t.client.interruptKeeperAfter(2);
    await t.client.runKeeper();
    await t.client.setPriceMultiplier(5500);
    t.client.interruptKeeperAfter(0);
    expect(await t.client.continueKeeper()).toMatchObject({ reason: expect.stringContaining("step 0 of 5") });
  });

  it("keeps its place when a transaction fails, and restarts once the plan is too old", async () => {
    const t = await funded(1600);
    t.client.interruptKeeperAfter(1);
    await t.client.runKeeper();
    t.client.failNextAction();
    await expect(t.client.continueKeeper()).rejects.toThrow("nothing was sent");
    expect(t.client.getState().keeper).toEqual({ done: 1, total: 5, running: false });
    t.pass(121);
    t.client.interruptKeeperAfter(0);
    expect(await t.client.continueKeeper()).toMatchObject({ reason: expect.stringContaining("step 0 of 5") });
  });
});

describe("demo switches", () => {
  it("returns to the real price after one hour, or at once with Back to normal", async () => {
    const t = await funded(0);
    await t.client.setPriceMultiplier(7000);
    expect(t.client.getState().market).toMatchObject({ priceCents: 28_000n, demoEndsAt: expect.any(Number) });
    t.pass(3601);
    expect(t.client.getState().market).toMatchObject({ priceCents: 40_000n, demoEndsAt: null });
    await t.client.setPriceMultiplier(12_500);
    await t.client.forceSession("closed");
    await t.client.endScenario();
    expect(t.client.getState().market).toMatchObject({ priceCents: 40_000n, forcedSession: null, open: true });
    expect(await t.client.setPriceMultiplier(20_000)).toMatchObject({ status: "refused" });
  });
});

describe("pool", () => {
  it("grows a lender's balance at the decided rate", async () => {
    const t = setup();
    await t.client.tryAsGuest();
    await t.client.takeTestDollars();
    await t.client.supply(usd(1000));
    t.pass(365 * 86_400);
    const { balances } = await t.client.reveal();
    expect(balances.supplied).toBe(usd(1032.5));
    expect(balances.lenderAprBps).toBe(325);
  });

  it("stops savings growth and pays the lower tier while the yield is paused, then returns (D34)", async () => {
    const t = await funded(1500, { ...BALANCED, share: 2 });
    await run(t.client, 125);
    await t.client.takeTestDollars();
    await t.client.supply(usd(1000));
    t.client.setYieldPaused(true);
    const before = await t.client.reveal();
    expect(before.balances).toMatchObject({ lenderAprBps: 325, lenderAprPausedBps: 0, borrowAprBps: 500 });
    t.pass(365 * 86_400);
    const paused = await t.client.reveal();
    expect(paused.vault!.savings).toBe(before.vault!.savings);
    expect(paused.balances.supplied).toBe(before.balances.supplied);
    t.client.setYieldPaused(false);
    t.pass(365 * 86_400);
    const after = await t.client.reveal();
    expect(after.balances.lenderAprBps).toBe(325);
    expect(after.balances.supplied).toBe(usd(1032.5));
    expect(after.vault!.savings).toBeGreaterThan(paused.vault!.savings);
  });

  it("raises the tier only strictly above 50% use and pays a partial withdrawal", async () => {
    const t = setup();
    const c = t.client;
    await c.tryAsGuest();
    await c.takeTestDollars();
    await c.supply(usd(1000)); // pool: 5000 seed + 1000
    await c.newGuestWallet();
    for (let i = 0; i < 2; i++) await c.takeTestShares();
    await c.wrap(20n * UNIT);
    await c.openVault(BALANCED);
    await c.deposit(20n * UNIT);
    await c.borrow(usd(3000));
    expect((await c.reveal()).balances.borrowAprBps).toBe(500);
    await c.borrow(usd(1));
    expect((await c.reveal()).balances.borrowAprBps).toBe(700);
    for (let i = 0; i < 2; i++) await c.takeTestShares();
    await c.wrap(20n * UNIT);
    await c.deposit(20n * UNIT);
    await c.borrow(usd(2500));
    c.switchAccount("guest");
    expect(await c.withdrawSupply(usd(1000))).toEqual({ status: "done" });
    const { balances } = await c.reveal();
    expect(balances.dollars).toBe(usd(499));
    expect(balances.supplied).toBe(usd(501));
    expect(await c.withdrawSupply(usd(501))).toEqual({ status: "nothing-moved" });
  });
});
