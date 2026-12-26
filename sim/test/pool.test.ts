import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Pool, type PoolConfig } from "../src/pool.ts";
import { RECOMMENDED_TIERS, SPEC_TIERS, YEAR } from "../src/rates.ts";

const USD = 1_000_000n;
const DAY = 86_400n;
const SAFE: PoolConfig = { tiers: RECOMMENDED_TIERS, cmp: "gt", timing: "accumulator" };

/** Small deterministic generator, so every failing run can be replayed. */
function rng(seed: number) {
  let s = BigInt(seed) * 2_654_435_761n + 1n;
  return (n: bigint) => {
    s = (s * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) % (1n << 64n);
    return (s >> 16n) % n;
  };
}

function randomRun(config: PoolConfig, seed: number, steps: number): bigint {
  const rand = rng(seed);
  const pool = new Pool(config);
  const lenders = ["a", "b", "c"];
  const borrowers = ["x", "y", "z"];
  let worst = 0n;
  for (let i = 0; i < steps; i++) {
    pool.advance(rand(4n) === 0n ? rand(120n * DAY) : rand(3_600n));
    const amount = rand(2_000_000n * USD);
    const lender = lenders[Number(rand(3n))]!;
    const borrower = borrowers[Number(rand(3n))]!;
    switch (rand(6n)) {
      case 0n: pool.supply(lender, amount); break;
      case 1n: pool.withdraw(lender, amount); break;
      case 2n: pool.borrow(borrower, amount); break;
      case 3n: pool.repay(borrower, amount); break;
      case 4n: pool.accrueLender(lender); break;
      default: pool.accrueBorrower(borrower);
    }
    const s = pool.surplus();
    if (s < worst) worst = s;
  }
  return worst;
}

describe("pool accrual (T-19, T-28)", () => {
  it("charges the tier in force over the interval, not the tier at accrual time", () => {
    const pool = new Pool(SAFE);
    pool.supply("a", 1_000n * USD);
    pool.borrow("x", 100n * USD); // 10% utilisation: 5%
    pool.advance(YEAR);
    pool.borrow("y", 800n * USD); // above 80% from now on: 12%
    pool.accrueBorrower("x");
    assert.equal(pool.debtOf("x"), 105n * USD);
  });

  it("splits borrower interest 85/10/5", () => {
    const pool = new Pool(SAFE);
    pool.supply("a", 1_000n * USD);
    pool.borrow("x", 100n * USD);
    pool.advance(YEAR);
    pool.accrueBorrower("x"); // 5 USD of interest
    assert.equal(pool.reserve, 500_000n);
    assert.equal(pool.keeper, 250_000n);
  });

  it("rounds borrower interest up and lender interest down", () => {
    const pool = new Pool(SAFE);
    pool.supply("a", 1n * USD);
    pool.borrow("x", 100_000n); // $0.10
    pool.advance(1n);
    pool.accrueBorrower("x");
    pool.accrueLender("a");
    assert.equal(pool.debtOf("x"), 100_001n);
    assert.equal(pool.balanceOf("a"), 1n * USD);
  });
});

describe("pool solvency over time (T-27)", () => {
  it("stays solvent through random operations and long keeper gaps", () => {
    for (let seed = 1; seed <= 300; seed++) {
      assert.ok(randomRun(SAFE, seed, 200) >= 0n, `seed ${seed}`);
    }
  });

  it("COUNTEREXAMPLE: applying today's rate to the past lets a lender drain the reserve", () => {
    const run = (timing: PoolConfig["timing"]) => {
      const pool = new Pool({ ...SAFE, timing });
      pool.supply("whale", 1_000_000n * USD);
      pool.borrow("x", 100_000n * USD); // 10% utilisation for a year
      pool.advance(YEAR);
      pool.accrueBorrower("x");
      pool.borrow("y", 800_000n * USD); // utilisation jumps just before the lender accrues
      pool.accrueLender("whale");
      return pool.surplus();
    };
    assert.ok(run("at-accrual") < 0n);
    assert.ok(run("accumulator") >= 0n);
  });

  it("COUNTEREXAMPLE: the spec 3.5% bottom tier has no room for compounding", () => {
    const run = (tiers: PoolConfig["tiers"]) => {
      const pool = new Pool({ ...SAFE, tiers });
      pool.supply("a", 1_000_000n * USD);
      for (let d = 0; d < 365; d++) {
        pool.advance(DAY);
        pool.accrueLender("a");
      }
      return pool.surplus();
    };
    assert.ok(run(SPEC_TIERS) < 0n);
    assert.ok(run(RECOMMENDED_TIERS) > 0n);
  });
});
