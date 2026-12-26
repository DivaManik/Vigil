import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { KEEPER_FEE, Pool, keeperFundEstimate } from "../src/pool.ts";
import { DECIDED_TIERS } from "../src/rates.ts";

const USD = 1_000_000n;
const pool = () => new Pool({ tiers: DECIDED_TIERS, cmp: "gt", timing: "accumulator" });

describe("D24: keeper pay", () => {
  it("pays 0.02 per completed run from the keeper fund", () => {
    const p = pool();
    p.seedKeeper(100n * USD);
    assert.equal(p.payKeeper("k1", 1n), 20_000n);
    assert.equal(p.keeper, 100n * USD - 20_000n);
    assert.equal(p.surplus(), 0n);
  });

  it("pays nothing from an empty fund", () => {
    assert.equal(pool().payKeeper("k1", 1n), 0n);
  });

  it("stops at 5 per address and 50 in total per day", () => {
    const p = pool();
    p.seedKeeper(100n * USD);
    const runs = (who: string, n: number, day: bigint) => {
      let paid = 0n;
      for (let i = 0; i < n; i++) paid += p.payKeeper(who, day);
      return paid;
    };
    assert.equal(runs("k1", 300, 1n), 5n * USD);
    for (let k = 2; k <= 10; k++) assert.equal(runs(`k${k}`, 300, 1n), 5n * USD);
    assert.equal(runs("k11", 1, 1n), 0n);
    assert.equal(runs("k1", 1, 2n), 20_000n);
  });
});

describe("D28: the testnet demo seed", () => {
  const DAY = 86_400n;
  const seed = 100n * USD;

  it("lasts one keeper address 20 days, then ticks run for a fee of 0", () => {
    const p = pool();
    p.seedKeeper(seed);
    for (let day = 0n; day < 20n; day++) {
      for (let i = 0; i < 250; i++) assert.equal(p.payKeeper("k1", day), KEEPER_FEE);
    }
    assert.equal(p.payKeeper("k1", 20n), 0n);
  });

  it("can be emptied by ten keeper addresses in 2 days", () => {
    const p = pool();
    p.seedKeeper(seed);
    for (let day = 0n; day < 2n; day++) {
      for (let i = 0; i < 2_500; i++) p.payKeeper(`k${i % 10}`, day);
    }
    assert.equal(p.keeper, 0n);
  });

  it("estimates what is left and when it runs out", () => {
    assert.deepEqual(keeperFundEstimate(seed, 1_000n, 250n, 1_000n), {
      remaining: 80n * USD,
      runOutAt: 1_000n + 16n * DAY,
    });
  });

  it("never estimates below zero", () => {
    assert.deepEqual(keeperFundEstimate(seed, 6_000n, 250n, 1_000n), { remaining: 0n, runOutAt: 1_000n });
  });

  it("rounds a partial last day up", () => {
    assert.equal(keeperFundEstimate(seed, 4_999n, 250n, 0n).runOutAt, DAY);
  });
});
