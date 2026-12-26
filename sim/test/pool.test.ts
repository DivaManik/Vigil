import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Pool, type PoolConfig } from '../src/pool.ts';
import { DECIDED_TIERS, SPEC_TIERS, YEAR } from '../src/rates.ts';

const USD = 1_000_000n;
const DAY = 86_400n;
/** Rounding dust: one step of the 1e9 index on $100M ($0.10), and a unit per floor. */
const DUST = 100_000n;
const SAFE: PoolConfig = { tiers: DECIDED_TIERS, cmp: 'gt', timing: 'accumulator' };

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
  const lenders = ['a', 'b', 'c'];
  const borrowers = ['x', 'y', 'z'];
  let worst = 0n;
  for (let i = 0; i < steps; i++) {
    pool.advance(rand(4n) === 0n ? rand(120n * DAY) : rand(3_600n));
    const amount = rand(2_000_000n * USD);
    const lender = lenders[Number(rand(3n))]!;
    const borrower = borrowers[Number(rand(3n))]!;
    switch (rand(10n)) {
      case 0n:
        pool.supply(lender, amount);
        break;
      case 1n:
        pool.withdraw(lender, amount);
        break;
      case 2n:
        pool.borrow(borrower, amount);
        break;
      case 3n:
        pool.repay(borrower, amount);
        break;
      case 4n:
        pool.accrueLender(lender);
        break;
      case 5n:
        pool.save(borrower, amount);
        break;
      case 6n:
        pool.repayFromSavings(borrower, amount);
        break;
      case 7n:
        pool.withdrawSavings(borrower, amount);
        break;
      case 8n:
        pool.accrueLedger();
        break;
      default:
        pool.accrueBorrower(borrower);
    }

    assert.ok(pool.unbacked() >= -DUST, `seed ${seed} step ${i}: claims without tokens`);
    assert.ok(pool.totalShares() <= pool.capShares, `seed ${seed} step ${i}: more shares than the ledger pays for`);
    if (rand(20n) === 0n && config.yieldFunding !== undefined) pool.fund(rand(config.yieldFunding + 1n));
    const s = pool.surplus();
    if (s < worst) worst = s;
  }
  return worst;
}

describe('pool accrual (T-19, T-28)', () => {
  it('charges the tier in force over the interval, not the tier at accrual time', () => {
    const pool = new Pool(SAFE);
    pool.supply('a', 1_000n * USD);
    pool.borrow('x', 100n * USD); // 10% utilisation: 5%
    pool.advance(YEAR);
    pool.borrow('y', 800n * USD); // above 80% from now on: 12%
    pool.accrueBorrower('x');
    assert.equal(pool.debtOf('x'), 105_000_063n); // 2^-52 units rounded up
  });

  it('splits borrower interest 85/10/5', () => {
    const pool = new Pool(SAFE);
    pool.supply('a', 1_000n * USD);
    pool.borrow('x', 100n * USD);
    pool.advance(YEAR);
    pool.accrueBorrower('x'); // 5 USD of interest
    assert.equal(pool.reserve, 500_003n);
    assert.equal(pool.keeper, 249999n);
  });

  it('rounds borrower interest up and lender interest down', () => {
    const pool = new Pool(SAFE);
    pool.supply('a', 1n * USD);
    pool.borrow('x', 100_000n); // $0.10
    pool.advance(1n);
    pool.accrueBorrower('x');
    pool.accrueLender('a');
    assert.equal(pool.debtOf('x'), 100_001n);
    assert.equal(pool.balanceOf('a'), 1n * USD);
  });
});

describe('the ledger (D33)', () => {
  it('pays the vault for capShares, and only accrue() moves the index', () => {
    const pool = new Pool(SAFE);
    pool.supply('a', 1_000_000n * USD);
    pool.advance(YEAR);
    assert.equal(pool.cash(), 1_000_000n * USD);
    pool.accrueLedger();
    assert.ok(pool.cash() > 1_034_990n * USD && pool.cash() <= 1_035_000n * USD, `${pool.cash()}`);
  });

  it("accrue() runs first in supply, so the new shares are bought at today's index", () => {
    const pool = new Pool(SAFE);
    pool.supply('a', 1_000n * USD);
    pool.advance(YEAR);
    pool.supply('b', 1_000n * USD);
    assert.ok(pool.totalShares() < 1_967n * USD, `${pool.totalShares()}`);
  });

  it('never lets the shares pass capShares', () => {
    const pool = new Pool({ ...SAFE, capShares: 1_000n * USD });
    pool.supply('a', 800n * USD);
    pool.supply('b', 300n * USD); // no room: moves 0
    assert.equal(pool.balanceOf('b'), 0n);
    pool.borrow('x', 500n * USD); // shares out of the pool: 300 left
    pool.save('x', 900n * USD); // only 700 of room left
    assert.equal(pool.savingsOf('x'), 700n * USD);
    pool.repay('x', 500n * USD); // the money arrives, without new shares
    assert.equal(pool.debtOf('x'), 0n);
    assert.equal(pool.totalShares(), 1_000n * USD);
    assert.ok(pool.surplus() >= 200n * USD); // the 200 that got no shares
  });
});

describe('share room kept for repayments (vault openRoom)', () => {
  it('leaves room for the debt and a quarter more: a supply that would use it moves 0', () => {
    const pool = new Pool({ ...SAFE, capShares: 1_000n * USD });
    pool.supply('a', 600n * USD);
    pool.borrow('x', 400n * USD); // 200 of shares left, 500 kept for the debt
    assert.equal(pool.openRoom(), 300n * USD); // 1000 - 200 - 500
    pool.supply('b', 301n * USD);
    assert.equal(pool.balanceOf('b'), 0n);
    pool.supply('b', 300n * USD);
    assert.equal(pool.balanceOf('b'), 300n * USD);
    pool.repay('x', 400n * USD); // the repayment still finds its shares
    assert.equal(pool.cash(), 900n * USD);
    assert.equal(pool.openRoom(), 100n * USD);
  });
});

describe('the yield runs out and comes back (D34)', () => {
  /** A ledger funded for about ten days of 3.5% on $1M of shares. */
  const SHORT = { ...SAFE, capShares: 1_000_000n * USD, yieldFunding: 1_000n * USD };
  const REFILL = 100_000n * USD;

  function pooled(config: PoolConfig, utilisationBps: bigint) {
    const pool = new Pool(config);
    pool.supply('a', 500_000n * USD);
    if (utilisationBps > 0n) pool.borrow('x', 50n * utilisationBps * USD);
    return pool;
  }
  const days = (pool: Pool, n: number) => {
    for (let d = 0; d < n; d++) {
      pool.advance(DAY);
      pool.accrueLender('a');
      assert.ok(pool.surplus() >= -DUST, `day ${d}: ${pool.surplus()}`);
    }
  };

  for (const u of [0n, 5_001n, 8_001n]) {
    it(`stays solvent through pause, refund and return at ${u} bps`, () => {
      const pool = pooled(SHORT, u);
      days(pool, 60);
      assert.equal(pool.accruing(), false);
      pool.fund(REFILL);
      assert.equal(pool.accruing(), true);
      days(pool, 60);
    });
  }

  it('pays 0% at low use while paused, and 3.25% again from the second call after funding', () => {
    const pool = pooled(SHORT, 0n);
    days(pool, 30);
    const paused = pool.balanceOf('a');
    days(pool, 30);
    assert.equal(pool.balanceOf('a'), paused);
    pool.fund(REFILL);
    days(pool, 1); // the span that began paused is still paid as paused
    assert.equal(pool.balanceOf('a'), paused);
    days(pool, 1);
    assert.ok(pool.balanceOf('a') > paused);
  });

  it('does not change what borrowers pay', () => {
    const debt = (config: PoolConfig) => {
      const pool = pooled(config, 8_001n);
      pool.advance(YEAR);
      pool.accrueBorrower('x');
      return pool.debtOf('x');
    };
    assert.equal(debt(SHORT), debt(SAFE));
  });

  it('stays solvent when the funding ends and nobody calls for months', () => {
    const run = (pauseRule: PoolConfig['pauseRule']) => {
      const pool = pooled({ ...SHORT, pauseRule }, 0n);
      pool.advance(200n * DAY);
      pool.accrueLender('a');
      return pool.surplus();
    };
    assert.ok(run('since-checkpoint') >= -DUST);
    assert.ok(run('now') >= -DUST);
    assert.ok(run('at-refresh') < -DUST); // COUNTEREXAMPLE: the rate set at the last call runs on
  });

  it('stays solvent when the funding ends and is refilled between two calls', () => {
    const run = (pauseRule: PoolConfig['pauseRule']) => {
      const pool = pooled({ ...SHORT, pauseRule }, 0n);
      pool.advance(200n * DAY);
      pool.fund(REFILL);
      pool.accrueLender('a');
      return pool.surplus();
    };
    assert.ok(run('since-checkpoint') >= -DUST);
    assert.ok(run('now') < -DUST); // COUNTEREXAMPLE: accruing() is true again, so the gap is paid in full
    assert.ok(run('at-refresh') < -DUST);
  });

  it('a top-up while the ledger is healthy does not pause anyone', () => {
    const pool = pooled({ ...SHORT, yieldFunding: REFILL }, 0n);
    days(pool, 5);
    const before = pool.balanceOf('a');
    pool.fund(REFILL);
    days(pool, 1);
    assert.ok(pool.balanceOf('a') > before);
  });

  it('stays solvent through random operations with the funding running out and returning', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const worst = randomRun({ ...SAFE, capShares: 10_000_000n * USD, yieldFunding: 20_000n * USD }, seed, 200);
      assert.ok(worst >= -DUST, `seed ${seed}: ${worst}`);
    }
  });
});

describe('pool solvency over time (T-27)', () => {
  // Worst case for each tier: the lender compounds daily for a year, the borrower is never accrued.
  for (const [tier, utilisationBps] of [
    [0, 0n],
    [0, 5_000n],
    [1, 5_001n],
    [1, 8_000n],
    [2, 8_001n],
    [2, 10_000n],
  ] as const) {
    it(`tier ${tier} at ${utilisationBps} bps stays solvent with daily lender compounding`, () => {
      const pool = new Pool(SAFE);
      pool.supply('a', 1_000_000n * USD);
      if (utilisationBps > 0n) pool.borrow('x', 100n * utilisationBps * USD);
      for (let d = 0; d < 365; d++) {
        pool.advance(DAY);
        pool.accrueLender('a');
        assert.ok(pool.surplus() >= -DUST, `day ${d}`);
      }
    });
  }

  it('D10: only 10% of borrower interest is booked; the rest of the surplus is the buffer', () => {
    const pool = new Pool(SAFE);
    pool.supply('a', 1_000_000n * USD);
    pool.borrow('x', 900_000n * USD);
    pool.advance(YEAR);
    pool.accrueBorrower('x'); // 12% of 900,000
    pool.accrueLender('a'); // at 7% of 1,000,000
    assert.equal(pool.reserve, 10_800_073_771n);
    assert.equal(pool.keeper, 5_399_985_386n);
    // 108,001 interest + 3,500 idle yield - 69,996 lenders - 16,200 booked
    assert.equal(pool.surplus(), 25_305_319_428n);
  });

  it('stays solvent through random operations and long keeper gaps', () => {
    for (let seed = 1; seed <= 300; seed++) {
      assert.ok(randomRun(SAFE, seed, 200) >= -DUST, `seed ${seed}`);
    }
  });

  it("COUNTEREXAMPLE: applying today's rate to the past lets a lender drain the reserve", () => {
    const run = (timing: PoolConfig['timing']) => {
      const pool = new Pool({ ...SAFE, timing });
      pool.supply('whale', 1_000_000n * USD);
      pool.borrow('x', 100_000n * USD); // 10% utilisation for a year
      pool.advance(YEAR);
      pool.accrueBorrower('x');
      pool.borrow('y', 800_000n * USD); // utilisation jumps just before the lender accrues
      pool.accrueLender('whale');
      return pool.surplus();
    };
    assert.ok(run('at-accrual') < 0n);
    assert.ok(run('accumulator') >= 0n);
  });

  it('COUNTEREXAMPLE: the spec 3.5% bottom tier has no room for compounding', () => {
    const run = (tiers: PoolConfig['tiers']) => {
      const pool = new Pool({ ...SAFE, tiers });
      pool.supply('a', 1_000_000n * USD);
      for (let d = 0; d < 365; d++) {
        pool.advance(DAY);
        pool.accrueLender('a');
      }
      return pool.surplus();
    };
    assert.ok(run(SPEC_TIERS) < 0n);
    assert.ok(run(DECIDED_TIERS) > 0n);
  });
});
