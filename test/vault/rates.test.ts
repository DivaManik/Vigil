// Part 3: rates, accrual, the split of borrower interest, the paused yield (D34), solvency and capShares.
// T-19, T-27, T-28, T-33.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SHARE, USD, connect, setup, type Env, type Hex } from './fixtures.js';
import { poolValues, price, valueOf } from './scenarios.js';

const net = await connect();
const YEAR = 365n * 86_400n;
/** 2^52 / (10,000 bps x seconds of a year), rounded up for borrowers and down for lenders. */
const K_UP = 14_281n;
const K_DOWN = 14_280n;

const owed = (debt: bigint, apr: bigint, span: bigint) =>
  debt + (debt * apr * span * K_UP + (1n << 52n) - 1n) / (1n << 52n);
const earned = (balance: bigint, apr: bigint, span: bigint) => balance + ((balance * apr * span * K_DOWN) >> 52n);

const now = async (env: Env) => BigInt(await env.networkHelpers.time.latest());
const later = (env: Env, seconds: bigint) => env.networkHelpers.time.increase(seconds);

async function rates(env: Env) {
  const [borrow, on, off] = await env.vault.read.currentRates();
  return [await env.read(borrow), await env.read(on), await env.read(off)];
}

const balanceOf = async (env: Env, who: Env['alice']) => env.read(await env.vault.read.lenderOf([who.account.address]));

/** A lender with $1,000 and Alice, who borrows `debt` micro-USD against 10 shares. */
async function utilisation(debt: bigint, o: { yieldFunding?: bigint } = {}) {
  const env = await setup(net, o);
  await env.lender(env.bob, 1_000n * USD);
  await env.position(env.alice);
  await env.call(env.alice, 'borrow', debt);
  assert.equal(await env.moved(env.alice), debt);
  return env;
}

const TIERS = [
  ['exactly 50%', 500n * USD, 500n, 325n, 0n],
  ['just above 50%', 500n * USD + 1n, 700n, 450n, 275n],
  ['exactly 80%', 800n * USD, 700n, 450n, 275n],
  ['just above 80%', 800n * USD + 1n, 1200n, 700n, 700n],
] as const;

void describe('rate tiers and accrual (T-19, T-28)', () => {
  for (const [name, debt, borrow, on, off] of TIERS) {
    void it(`charges ${borrow} bps at ${name} and splits the interest exactly`, async () => {
      const env = await utilisation(debt);
      assert.deepEqual(await rates(env), [borrow, on, off]);
      const from = await now(env);
      const before = await poolValues(env);
      await later(env, 30n * 86_400n);
      await env.step('tickAccrue', env.alice);
      const span = (await now(env)) - from;
      const after = await poolValues(env);
      const expected = owed(debt, borrow, span);
      assert.equal((await env.view(env.alice)).debt, expected);
      const interest = expected - debt;
      assert.equal(after.totalDebt - before.totalDebt, interest);
      assert.equal(after.reserveFund - before.reserveFund, (interest * 104_857n) >> 20n);
      assert.equal(after.keeperFund - before.keeperFund, (interest * 52_428n) >> 20n);
      // 10% and 5%, short by under 0.002% and one unit; the other 85% stay in the pool.
      assert.ok(interest / 10n - (after.reserveFund - before.reserveFund) <= interest / 500_000n + 1n);
      assert.ok(interest / 20n - (after.keeperFund - before.keeperFund) <= interest / 500_000n + 1n);
    });
  }

  // Away from the thresholds: booking a lender's interest raises the total supplied, which lowers utilisation.
  for (const [debt, on] of [
    [500n * USD, 325n],
    [600n * USD, 450n],
    [800n * USD, 450n],
    [900n * USD, 700n],
  ] as const) {
    void it(`pays lenders ${on} bps with ${debt / USD} of 1,000 borrowed`, async () => {
      const env = await utilisation(debt);
      await env.step('accrueLender', env.bob);
      const from = await now(env);
      const balance = await balanceOf(env, env.bob);
      await later(env, 30n * 86_400n);
      await env.step('accrueLender', env.bob);
      const span = (await now(env)) - from;
      assert.equal(await balanceOf(env, env.bob), earned(balance, on, span));
    });
  }

  void it('charges a whole year at 5% as 5%, within the rounding', async () => {
    const env = await utilisation(100n * USD);
    await later(env, YEAR);
    await env.step('tickAccrue', env.alice);
    const debt = (await env.view(env.alice)).debt;
    assert.ok(debt >= 105n * USD && debt < 105n * USD + 100n, `${debt}`);
  });

  void it('stops interest at the largest debt the arithmetic holds', async () => {
    const env = await setup(net, { cap: 100_000_000_000_000n });
    await env.lender(env.bob, 20_000_000n * USD);
    await env.position(env.alice, { shares: 10_000n });
    await price(env, 1_000_000n);
    await env.call(env.alice, 'borrow', 10_000_000n * USD);
    for (let i = 0; i < 3; ++i) {
      await later(env, 40n * YEAR);
      await env.step('accrueLender', env.bob);
      await env.step('tickAccrue', env.alice);
      await later(env, 121n);
    }
    const debt = (await env.view(env.alice)).debt;
    assert.ok(debt > 10_000_000n * USD && debt <= (1n << 44n) - 1n, `${debt}`);
  });
});

void describe('who may read the rates (T-33)', () => {
  void it('lets borrowers and lenders decrypt the rates in force, and no stranger', async () => {
    // Its own chain: the other tests move the clock years ahead, and a permit is dated by the wall clock.
    const env = await setup(await connect());
    await env.lender(env.bob, 1_000n * USD);
    await env.position(env.alice);
    await env.call(env.alice, 'borrow', 600n * USD);
    const [borrow] = await env.vault.read.currentRates();
    const as = async (wallet: Env['alice']) => {
      const at = Math.floor(Date.now() / 1000) + 1;
      if (at > (await env.networkHelpers.time.latest())) await env.networkHelpers.time.increaseTo(at);
      return env.fhevm.helpers.decryptUint64({
        euint64: borrow as Hex,
        contractAddress: env.vault.address,
        userAddress: wallet.account.address,
      });
    };
    assert.equal(await as(env.alice), 700n);
    await assert.rejects(as(env.stranger));
    // A lender who calls afterwards is allowed on the rates of that moment.
    await env.step('accrueLender', env.bob);
    const [current] = await env.vault.read.currentRates();
    const asked = await env.fhevm.helpers.decryptUint64({
      euint64: current,
      contractAddress: env.vault.address,
      userAddress: env.bob.account.address,
    });
    assert.equal(asked, 700n);
  });
});

void describe('lenders forcing tier changes', () => {
  void it('applies a new rate from the moment of the change, never to the time before', async () => {
    const env = await utilisation(400n * USD);
    await env.lender(env.carol, 1_000n * USD); // 20%
    const t0 = await now(env);
    await later(env, 30n * 86_400n);
    await env.call(env.carol, 'withdrawSupply', 1_000n * USD); // the change: 40%, still 5%
    await env.call(env.bob, 'withdrawSupply', 500n * USD); // 80%: 7%
    const t1 = await now(env);
    assert.equal((await rates(env))[0], 700n);
    await later(env, 30n * 86_400n);
    await env.step('tickAccrue', env.alice);
    const t2 = await now(env);
    const debt = (await env.view(env.alice)).debt;
    const first = owed(400n * USD, 500n, t1 - t0) - 400n * USD;
    const second = owed(400n * USD, 700n, t2 - t1) - 400n * USD;
    assert.ok(debt - 400n * USD - first - second <= 1_000n, `${debt} ${first} ${second}`);
  });

  void it('cannot take money that is lent out, at any tier', async () => {
    const env = await utilisation(900n * USD);
    await env.call(env.bob, 'withdrawSupply', 1_000n * USD);
    const got = await env.moved(env.bob);
    assert.ok(got >= 99n * USD && got <= 100n * USD + 10n, `${got}`);
    await env.call(env.bob, 'withdrawSupply', 1_000n * USD);
    assert.ok((await env.moved(env.bob)) < 1_000n);
    assert.equal((await rates(env))[0], 1200n);
  });
});

void describe('paused yield (D34)', () => {
  /** A ledger funded for about 13 minutes of yield, and one lender. */
  async function shortYield() {
    const env = await setup(net, { yieldFunding: 10n * USD });
    await env.lender(env.bob, 100_000n * USD);
    return env;
  }

  /** When the vault last checkpointed: the low 64 bits of the pool's last storage slot. */
  async function lastCheckpoint(env: Env) {
    const slot = await env.publicClient.getStorageAt({ address: env.vault.address, slot: '0x13' });
    return BigInt(slot as Hex) & ((1n << 64n) - 1n);
  }

  /** Books the lender's interest and returns the rate it was booked at, in bps. */
  async function span(env: Env, seconds: bigint) {
    const before = await balanceOf(env, env.bob);
    // The vault's last checkpoint: nothing but vault calls moves it.
    const from = await lastCheckpoint(env);
    await later(env, seconds);
    await env.step('accrueLender', env.bob);
    const elapsed = (await lastCheckpoint(env)) - from;
    const after = await balanceOf(env, env.bob);
    for (const apr of [0n, 325n]) if (earned(before, apr, elapsed) === after) return apr;
    return assert.fail(`no tier explains ${before} -> ${after} over ${elapsed}s`);
  }

  void it('pays the paused tier once the funding ran out, and the normal one again after a refund', async () => {
    const env = await shortYield();
    assert.equal(await env.vault.read.lenderPaused(), false);
    assert.equal(await span(env, 100n), 325n);
    // The funding runs out inside this span, with no transaction at that moment.
    assert.equal(await span(env, 100_000n), 0n);
    assert.equal(await env.vault.read.lenderPaused(), true);
    await env.ledger.write.accrue(); // whoever calls it changes nothing
    assert.equal(await span(env, 1_000n), 0n);

    await env.ledger.write.fund([1_000n * USD]);
    // The last checkpoint's ceiling is the old one, so the span under way still counts as paused.
    assert.equal(await env.vault.read.lenderPaused(), true);
    assert.equal(await span(env, 100n), 0n, 'the first span after a new funding is still paused');
    assert.equal(await span(env, 100n), 325n);
  });

  void it('pays the paused tier for a span in which the funding ran out and was refilled', async () => {
    const env = await shortYield();
    await later(env, 100_000n);
    await env.ledger.write.fund([1_000n * USD]);
    assert.equal(await span(env, 100n), 0n);
    assert.equal(await span(env, 100n), 325n);
  });

  void it('changes nothing when a healthy ledger is topped up', async () => {
    const env = await setup(net);
    await env.lender(env.bob, 100_000n * USD);
    assert.equal(await span(env, 100n), 325n);
    await env.ledger.write.fund([1_000n * USD]);
    assert.equal(await span(env, 100n), 325n);
  });
});

void describe('solvency (T-27)', () => {
  /**
   * Runs the pool and keeps the yield the ledger paid for shares that do not exist, which must not count:
   * the ledger pays for `capShares` whatever the vault holds.
   */
  async function ledgerWatch(env: Env) {
    const cap = await env.ledger.read.capShares();
    let unused = 0n;
    const shares = async () => {
      const pool = await poolValues(env);
      return pool.poolShares + pool.totalSavingsShares;
    };
    /** Around every call that may move the ledger index. */
    async function watched(call: () => Promise<unknown>) {
      const held = await shares();
      const from = await env.ledger.read.index();
      await call();
      const rise = (await env.ledger.read.index()) - from;
      unused += ((cap - held) * rise + 999_999_999n) / 1_000_000_000n;
    }
    async function check(users: Env['alice'][], lenders: Env['alice'][], note: string) {
      await watched(() => env.ledger.write.accrue());
      // Book every interest first, so that the claims are complete.
      for (const user of users) {
        await later(env, 121n); // a plan left by the last check is stale by now
        await env.step('tickAccrue', user);
      }
      for (const lender of lenders) await env.step('accrueLender', lender);
      const pool = await poolValues(env);
      let debts = 0n;
      let savings = 0n;
      for (const user of users) {
        const v = await env.view(user);
        debts += v.debt;
        savings += v.savings;
      }
      let lent = 0n;
      for (const lender of lenders) lent += await balanceOf(env, lender);
      const pending = (await env.ledger.read.pendingIndex()) - (await env.ledger.read.index());
      const tokens =
        (await env.moneyOf(env.vault.address)) - unused + ((pool.poolShares + savings) * pending) / 1_000_000_000n;
      const saved = await valueOf(env, savings);
      const margin = tokens + debts - lent - pool.reserveFund - pool.keeperFund - saved;
      assert.ok(
        margin >= 0n,
        `${note}: short by ${-margin} ${[tokens, debts, lent, pool.reserveFund, pool.keeperFund, saved, unused, pool.totalDebt, pool.totalSupplied, pool.poolShares].join(' ')}`,
      );
      assert.ok(tokens >= (await valueOf(env, pool.poolShares)) + saved, `${note}: pool shares not held`);
      assert.ok(pool.poolShares + savings <= cap, `${note}: cap`);
    }
    return { watched, check };
  }

  for (const [name, funding] of [
    ['a funded ledger', 5_000_000n * USD],
    ['a ledger that runs out on the way', 2_000n * USD],
    ['an unfunded ledger', 0n],
  ] as const) {
    void it(`holds at every tier with ${name}`, { timeout: 600_000 }, async () => {
      const env = await setup(net, { yieldFunding: funding });
      const { watched, check } = await ledgerWatch(env);
      await watched(() => env.lender(env.bob, 2_000n * USD));
      await env.position(env.alice, { share: 2 });
      await env.position(env.carol);
      const users = [env.alice, env.carol];
      const lenders = [env.bob];

      // To 30%, 60%, 90%: each of the three tiers for half a year.
      for (const [who, amount] of [
        [env.alice, 600n * USD],
        [env.carol, 600n * USD],
        [env.alice, 600n * USD],
      ] as const) {
        await watched(() => env.ledger.write.accrue());
        await env.call(who, 'borrow', amount);
        assert.equal(await env.moved(who), amount);
        await later(env, YEAR / 2n);
        await check(users, lenders, `${name}, after ${amount}`);
      }

      // Savings from a lock, a defence, a sale.
      await watched(() => env.ledger.write.accrue());
      await price(env, 50_000n);
      await env.tick(env.alice);
      await price(env, 28_000n);
      await env.tick(env.alice);
      await env.tick(env.carol);
      await later(env, YEAR / 2n);
      await check(users, lenders, `${name}, after the ticks`);

      // The funding comes back.
      await watched(() => env.ledger.write.fund([1_000_000n * USD]));
      await later(env, YEAR / 2n);
      await watched(() => env.call(env.bob, 'supply', 10n * USD));
      await check(users, lenders, `${name}, after the refund`);

      // Everybody leaves: repay, take savings, withdraw. The last lender gets what is owed.
      for (const user of users) {
        await env.fund(user, { money: 10_000n * USD });
        await env.call(user, 'repay', 10_000n * USD);
        await env.call(user, 'withdrawSavings', 10_000n * USD);
      }
      await check(users, lenders, `${name}, after repayment`);
      const balance = await balanceOf(env, env.bob);
      await watched(() => env.call(env.bob, 'withdrawSupply', balance * 2n));
      const got = await env.moved(env.bob);
      // All of the balance, short at most of the ledger index's rounding (2 ppm).
      assert.ok(got >= balance - balance / 400_000n - 100n, `${got} of ${balance}`);
    });
  }
});

void describe('capShares', () => {
  const CAP = 3_000n * USD;

  async function inside(env: Env, note: string) {
    const pool = await poolValues(env);
    assert.ok(pool.poolShares + pool.totalSavingsShares <= CAP, `${note}: ${pool.poolShares}`);
    return pool;
  }

  void it('keeps room for repayments, so a full ledger cannot strand a lender', async () => {
    const env = await setup(net, { cap: 30_000n * USD });
    await env.lender(env.bob, 10_000n * USD);
    await env.position(env.alice, { shares: 100n, debt: 8_000n });
    await env.fund(env.dave, { money: 30_000n * USD });
    await env.call(env.dave, 'supply', 20_000n * USD);
    assert.equal(await env.moved(env.dave), 0n, 'the room kept for the repayment is not for sale');
    await env.call(env.dave, 'supply', 17_999n * USD);
    assert.equal(await env.moved(env.dave), 17_999n * USD);
    await env.call(env.alice, 'repay', 9_000n * USD);
    assert.equal((await env.view(env.alice)).debt, 0n);
    await env.call(env.dave, 'withdrawSupply', 17_999n * USD);
    await env.call(env.bob, 'withdrawSupply', 10_000n * USD);
    // Short at most of the ledger index's rounding (D33).
    assert.ok((await env.moved(env.bob)) >= 9_999n * USD);
  });

  void it('is never passed, whatever tries to create shares', async () => {
    const e = await setup(net, { demoMode: true, cap: CAP, yieldFunding: 0n });
    await e.fund(e.bob, { money: 100_000n * USD });
    await e.call(e.bob, 'supply', 3_001n * USD);
    assert.equal(await e.moved(e.bob), 0n, 'a supply above the room is refused');
    await e.call(e.bob, 'supply', CAP);
    assert.equal(await e.moved(e.bob), CAP);
    await e.call(e.bob, 'supply', 1n);
    assert.equal(await e.moved(e.bob), 0n);

    // Full: a lock finds no room.

    await e.position(e.alice, { share: 2 });
    await price(e, 50_000n);
    await e.tick(e.alice);
    let v = await e.view(e.alice);
    assert.deepEqual([v.stock, v.savings, v.action], [10n * SHARE, 0n, 0]);
    await inside(e, 'lock at the cap');

    // Borrowing frees shares, but they are kept for the repayment: still no lock, and no new supply.
    await e.call(e.alice, 'borrow', 100n * USD);
    await e.tick(e.alice);
    assert.equal((await e.view(e.alice)).savings, 0n);
    await e.call(e.bob, 'supply', 1n * USD);
    assert.equal(await e.moved(e.bob), 0n);
    await inside(e, 'borrowed');

    // Room above what is owed is open: a lock takes at most that.
    await e.call(e.bob, 'withdrawSupply', 200n * USD);
    await e.tick(e.alice);
    v = await e.view(e.alice);
    assert.ok(v.savings > 174n * USD && v.savings <= 175n * USD, `${v.savings}`);
    await inside(e, 'lock into the room');

    // A repayment with interest into a full pool: the money arrives, the surplus gets no share.
    await later(e, YEAR);
    await e.fund(e.alice);
    await e.call(e.alice, 'repay', 10_000n * USD);
    assert.ok((await e.moved(e.alice)) > 104n * USD);
    await inside(e, 'repayment');

    await e.fund(e.carol);
    const before = await inside(e, 'seed');
    await e.call(e.carol, 'seedKeeperFund', 50n * USD);
    const after = await inside(e, 'seed');
    assert.equal(after.keeperFund - before.keeperFund, 50n * USD, 'the money is taken and booked');

    // A sale whose proceeds find the pool full.
    await e.position(e.dave);
    await e.call(e.dave, 'borrow', 1_600n * USD);
    await e.call(e.bob, 'supply', 10_000n * USD);
    await price(e, 20_000n);
    await e.tick(e.dave);
    assert.equal((await e.view(e.dave)).action, 5);
    await inside(e, 'sale');
  });
});
