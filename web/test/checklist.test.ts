// Owner checklist items 13 to 19, with its numbers, pressed in the order it gives.
// Each starts from a new vault with 10 shares at $400 and "Open the market".
import { describe, expect, it } from "vitest";
import { ACTION_TEXT } from "../src/content/copy.ts";
import type { PreviewVigilClient } from "../src/lib/vigil/preview.ts";
import type { Choices } from "../src/lib/vigil/types";
import { UNIT } from "../src/lib/vigil/units.ts";
import { BALANCED, funded, run, setup, usd } from "./helpers.ts";

const HALF_LOCK: Choices = { ...BALANCED, share: 2 };
const VERY_CAREFUL: Choices = { ...BALANCED, caution: 2 };
const TEN = 10n * UNIT;

async function fresh(borrow: number, choices: Choices = BALANCED) {
  const t = setup();
  await t.client.tryAsGuest();
  await t.client.forceSession("open");
  return funded(borrow, choices, t);
}

/** One press of "Check my loan now", at a price given in dollars. */
async function at(client: PreviewVigilClient, dollars: number) {
  const result = await run(client, dollars / 4);
  return { ...result.vault, code: result.code, text: ACTION_TEXT[result.code] };
}

describe("owner checklist", () => {
  it("13: locks part of a 25% rise, and does nothing on a 10% rise", async () => {
    const { client } = await fresh(0);
    const after = await at(client, 500);
    expect(after.stock).toBeLessThan(TEN);
    expect(after.savings).toBeGreaterThan(0n);
    expect(after.text).toBe("Price rose — the robot saved part of the gain.");

    const other = await at((await fresh(0)).client, 440);
    expect(other).toMatchObject({ code: 0, stock: TEN, savings: 0n });
  });

  it("14: repays from savings and keeps every share", async () => {
    const { client } = await fresh(1500, HALF_LOCK);
    const filled = await at(client, 500);
    const after = await at(client, 280);
    expect(after.debt).toBeLessThan(filled.debt);
    expect(after.savings).toBeLessThan(filled.savings);
    expect(after.stock).toBe(filled.stock);
    expect(after.text).toBe("Price fell — the robot paid part of your loan from your safety savings.");
  });

  it("15: sells at most 5% with the market open", async () => {
    const { client } = await fresh(1600);
    const after = await at(client, 280);
    expect(after.code).toBe(4);
    expect(TEN - after.stock).toBeGreaterThan(0n);
    expect(TEN - after.stock).toBeLessThanOrEqual(TEN / 20n);
    expect(after.debt).toBeLessThan(usd(1600));
    expect(after.text).toBe("Safety savings were not enough — the robot sold a few shares while the market was open.");
  });

  it("15, repeated closed: sells nothing and shows Danger", async () => {
    // On a new vault, and again on the vault that has just sold.
    const untouched = await fresh(1600);
    await untouched.client.forceSession("closed");
    expect(await at(untouched.client, 280)).toMatchObject({ code: 6, stock: TEN, health: "Danger" });

    const sold = await fresh(1600);
    const first = await at(sold.client, 280);
    await sold.client.forceSession("closed");
    expect(await at(sold.client, 280)).toMatchObject({ code: 6, stock: first.stock, health: "Danger" });
  });

  it("16: sells more than 5%, only until the vault is safe, with no penalty", async () => {
    const { client } = await fresh(1600);
    const after = await at(client, 200);
    expect(after.text).toBe("Emergency — the robot sold shares to make your loan safe again, no penalty.");
    expect(TEN - after.stock).toBeGreaterThan(TEN / 20n);
    expect(after.stock).toBeGreaterThan(0n);
    expect(after.health).toBe("Safe");
    // No penalty: debt falls by exactly what the sold shares fetched (price less the 0.5% spread).
    expect(usd(1600) - after.debt).toBe(((TEN - after.stock) * 19_900n) / 100n);
  });

  it("17: a lender keeps the full balance through a closed-market crash", async () => {
    const t = setup();
    await t.client.tryAsGuest();
    await t.client.takeTestDollars();
    await t.client.supply(usd(1000));
    await funded(1600, BALANCED, t);
    await t.client.forceSession("closed");
    await t.client.setPriceMultiplier(5000);
    await t.client.runKeeper();
    expect((await t.client.reveal()).balances.supplied).toBe(usd(1000));
  });

  it("18: Very careful acts where Balanced says all safe", async () => {
    const t = await fresh(1150);
    await t.client.newGuestWallet();
    await funded(1150, VERY_CAREFUL, t);
    const careful = await at(t.client, 280);
    expect(careful.text).toBe("Safety savings were not enough — the robot sold a few shares while the market was open.");
    t.client.switchAccount("guest");
    const balanced = (await t.client.reveal()).history;
    expect(balanced).toHaveLength(1);
    expect(ACTION_TEXT[balanced[0]!.code]).toBe("All safe.");
  });

  it("19: Watch with no action, then repays before the weekend", async () => {
    const { client } = await fresh(1500, HALF_LOCK);
    await at(client, 500);
    const watch = await at(client, 340);
    expect(watch).toMatchObject({ code: 0, health: "Watch" });
    await client.forceSession("closing-soon-long");
    const after = await at(client, 340);
    expect(after.debt).toBeLessThan(watch.debt);
    expect(after.savings).toBeLessThan(watch.savings);
    expect(after.stock).toBe(watch.stock);
    expect(after.text).toBe("Long market break ahead or under way — the robot made your loan safer.");
  });
});
