import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "../src/pool.ts";
import { DECIDED_TIERS } from "../src/rates.ts";

const USD = 1_000_000n;
const pool = () => new Pool({ tiers: DECIDED_TIERS, cmp: "gt", timing: "accumulator" });

describe("D24: keeper pay", () => {
  it("pays 0.02 per completed run from the keeper fund", () => {
    const p = pool();
    p.seedKeeper(20n * USD);
    assert.equal(p.payKeeper("k1", 1n), 20_000n);
    assert.equal(p.keeper, 20n * USD - 20_000n);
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
