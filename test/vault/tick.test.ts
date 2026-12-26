// Part 2: what a tick does. T-07 to T-13, T-20, T-25, T-29, T-30, the action codes of vault-spec 4.5.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SHARE, USD, connect, setup } from './fixtures.js';
import { checkInvariants, poolValues, price, setRuns, start, tickAt, withSavings } from './scenarios.js';

const net = await connect();
const FEE = 20_000n;

void describe('profit lock (T-07, T-08)', () => {
  void it('locks part of the gain at +25% with a 20% trigger, code 1', async () => {
    const env = await start(net);
    const v = await tickAt(env, 50_000n);
    assert.equal(v.action, 1);
    // 30% of the $1,000 gain, sold at $500 less the spread.
    assert.ok(10n * SHARE - v.stock >= 599_990n && 10n * SHARE - v.stock <= 600_000n, `sold ${10n * SHARE - v.stock}`);
    assert.ok(v.savings > 298n * USD && v.savings < 299n * USD, `savings ${v.savings}`);
    assert.equal(v.anchor, 50_000n);
  });

  void it('does nothing at +10% with a 20% trigger, code 0', async () => {
    const env = await start(net);
    const v = await tickAt(env, 44_000n);
    assert.deepEqual([v.action, v.stock, v.savings, v.anchor], [0, 10n * SHARE, 0n, 40_000n]);
  });

  void it('sets a zero anchor without locking', async () => {
    const env = await setup(net);
    await env.price.write.setFlags([true, false, false]);
    await env.position(env.alice);
    assert.equal((await env.view(env.alice)).anchor, 0n);
    await env.price.write.setFlags([true, true, false]);
    const v = await tickAt(env, 50_000n);
    assert.deepEqual([v.action, v.stock, v.anchor], [0, 10n * SHARE, 50_000n]);
  });
});

void describe('layer 1: savings (T-09, T-13)', () => {
  void it('repays from savings on a fall and keeps the stock, code 2', async () => {
    const env = await withSavings(net, { yieldFunding: 0n });
    const before = await env.view(env.alice);
    const v = await tickAt(env, 28_000n);
    assert.equal(v.action, 2);
    assert.equal(v.stock, before.stock);
    assert.ok(v.debt < 1_050n * USD && v.savings < 40n * USD, `debt ${v.debt} savings ${v.savings}`);
    await checkInvariants(env, [env.alice], [env.bob]);
  });

  void it('does nothing at $340, then repays for the strict target, code 3', async () => {
    const env = await withSavings(net);
    const calm = await tickAt(env, 34_000n);
    assert.equal(calm.action, 0);
    await env.calendar.write.set([true, true, true]);
    const v = await tickAt(env, 34_000n);
    assert.equal(v.action, 3);
    assert.equal(v.stock, calm.stock);
    assert.ok(v.debt < calm.debt);
  });

  void it('works with the market closed', async () => {
    const env = await withSavings(net);
    await env.calendar.write.set([false, false, false]);
    const v = await tickAt(env, 28_000n);
    assert.equal(v.action, 2);
  });
});

void describe('layers 2 and 3: selling (T-10, T-11, T-12)', () => {
  void it('sells 5% when savings are empty and HF is above 1.05, code 4, then waits, code 7', async () => {
    const env = await start(net, { debt: 1_600n, yieldFunding: 0n });
    const v = await tickAt(env, 28_000n);
    assert.deepEqual([v.action, v.stock], [4, 10n * SHARE - 499_992n]);
    assert.ok(v.debt < 1_461n * USD && v.debt > 1_460n * USD, `debt ${v.debt}`);
    assert.ok(v.lastSellAt > 0n);

    const waiting = await tickAt(env, 28_000n);
    assert.deepEqual([waiting.action, waiting.stock], [7, v.stock]);
    await env.networkHelpers.time.increase(1_801);
    assert.equal((await tickAt(env, 28_000n)).action, 4);
    await checkInvariants(env, [env.alice], [env.bob]);
  });

  void it('sells what reaches the target when HF is under 1.05, code 5, without a penalty', async () => {
    const env = await start(net, { debt: 1_600n });
    await price(env, 20_000n);
    await env.step('tickAccrue', env.alice);
    const owed = (await env.view(env.alice)).debt;
    for (const name of env.STEPS.slice(1)) await env.step(name, env.alice);
    const v = await env.view(env.alice);
    assert.equal(v.action, 5);
    const sold = 10n * SHARE - v.stock;
    assert.ok(sold > 6_600_000n && sold < 6_700_000n, `sold ${sold}`);
    // All proceeds, at the price less the 0.5% spread, pay the debt: nothing else is taken.
    const proceeds = owed - v.debt;
    assert.ok(proceeds >= sold * 199n - 3n && proceeds <= sold * 199n, `proceeds ${proceeds}`);
    const health = (v.stock * 20_000n * 7_000n) / 100n / v.debt;
    assert.ok(health >= 16_999n, `health ${health}`);
  });

  void it('sells nothing with the market closed, code 6', async () => {
    const env = await start(net, { debt: 1_600n });
    await env.calendar.write.set([false, false, false]);
    const v = await tickAt(env, 28_000n);
    assert.deepEqual([v.action, v.stock], [6, 10n * SHARE]);
  });

  void it('is code 7 when closed and only the strict target is missed', async () => {
    const env = await start(net, { debt: 1_600n });
    await env.calendar.write.set([false, true, true]);
    assert.equal((await tickAt(env, 40_000n)).action, 0); // HF 1.75 meets the strict 1.6
    assert.equal((await tickAt(env, 34_000n)).action, 7); // HF 1.49
  });

  void it('sells nothing on an unconfirmed price', async () => {
    const env = await start(net, { debt: 1_600n });
    await env.price.write.setFlags([true, false, false]);
    const v = await tickAt(env, 20_000n);
    assert.deepEqual([v.action, v.stock], [7, 10n * SHARE]);
  });

  void it('keeps the cap and cooldown in an emergency while the price may be stale', async () => {
    const env = await start(net, { debt: 1_600n });
    await env.price.write.setFlags([true, true, true]);
    const v = await tickAt(env, 20_000n);
    assert.equal(v.action, 4);
    assert.equal(10n * SHARE - v.stock, 499_992n);
  });

  void it('treats Very careful and Balanced differently at the same price', async () => {
    const env = await start(net, { debt: 1_150n });
    await env.position(env.carol, { debt: 1_150n, caution: 2 });
    await price(env, 28_000n);
    await env.tick(env.alice);
    await env.tick(env.carol);
    assert.equal((await env.view(env.alice)).action, 0);
    assert.equal((await env.view(env.carol)).action, 4);
  });
});

void describe('limits (T-20)', () => {
  void it('treats a price above $100,000 as unusable', async () => {
    const env = await start(net, { debt: 1_600n });
    await price(env, 10_000_001n);
    await env.step('tickAccrue', env.alice);
    assert.equal(await env.vault.read.phaseOf([env.alice.account.address]), 0);
    await env.reverts(env.step('tickDefend', env.alice), 'TickOutOfOrder');
    await env.reverts(env.call(env.alice, 'borrow', 1n * USD), 'PriceNotUsable');
  });

  void it('does not wrap at the largest position and the highest price', async () => {
    const env = await setup(net, { yieldFunding: 0n });
    await env.lender(env.bob);
    await env.position(env.alice, { shares: 10_000n, share: 2 });
    const v = await tickAt(env, 10_000_000n);
    // The gain's share is far above what may be saved: the ledger's funding ($10M less the pool) binds first.
    assert.equal(v.action, 1);
    assert.ok(v.savings <= 10_000_000n * USD && v.savings > 9_899_000n * USD, `savings ${v.savings}`);
    assert.equal(10_000n * SHARE - v.stock > 0n, true);
    await checkInvariants(env, [env.alice], [env.bob]);
  });

  void it('takes no more than 10,000 shares into one vault', async () => {
    const env = await setup(net);
    await env.position(env.alice, { shares: 10_000n });
    await env.fund(env.alice);
    await env.call(env.alice, 'deposit', 1n);
    assert.equal(await env.moved(env.alice), 0n);
  });
});

void describe('bad debt (T-29)', () => {
  /** Debt after a year, then a price at which selling everything misses it by `short`. */
  async function underwater(short: (reserve: bigint) => bigint) {
    const env = await start(net, { debt: 1_600n, yieldFunding: 0n });
    await env.networkHelpers.time.increase(365 * 86_400);
    await env.step('tickAccrue', env.alice);
    const debt = (await env.view(env.alice)).debt;
    const { reserveFund } = await poolValues(env);
    assert.ok(debt > 1_679n * USD && reserveFund > 7n * USD, `${debt} ${reserveFund}`);
    // 10 shares at net price n cents bring 10 * n / 100 dollars.
    const net_ = (debt - short(reserveFund)) / (SHARE / 10n);
    const cents = (net_ * 10_000n) / 9_950n;
    const lent = await env.read(await env.vault.read.lenderOf([env.bob.account.address]));
    const v = await tickAt(env, cents);
    assert.equal(v.stock, 0n);
    assert.equal(await env.read(await env.vault.read.lenderOf([env.bob.account.address])), lent);
    await checkInvariants(env, [env.alice], [env.bob]);
    return { v, reserveBefore: reserveFund, reserveAfter: (await poolValues(env)).reserveFund };
  }

  void it('is paid by the reserve, and lender balances stay whole', async () => {
    const { v, reserveBefore, reserveAfter } = await underwater((reserve) => reserve / 2n);
    assert.equal(v.debt, 0n);
    assert.ok(reserveAfter < reserveBefore && reserveAfter > 0n, `${reserveBefore} ${reserveAfter}`);
  });

  void it('stays owed beyond what the reserve holds', async () => {
    const { v, reserveAfter } = await underwater((reserve) => reserve + 100n * USD);
    assert.equal(reserveAfter, 0n);
    assert.ok(v.debt > 99n * USD && v.debt < 101n * USD, `debt ${v.debt}`);
  });
});

void describe('keeper pay (T-30)', () => {
  async function seeded() {
    const env = await start(net, { demoMode: true, yieldFunding: 0n });
    await env.fund(env.carol);
    await env.call(env.carol, 'seedKeeperFund', 1n * USD);
    return env;
  }
  const paid = async (env: Awaited<ReturnType<typeof seeded>>, by = env.keeper) => {
    const before = await env.moneyOf(by.account.address);
    const fund = (await poolValues(env)).keeperFund;
    await env.tick(env.alice, by);
    const got = (await env.moneyOf(by.account.address)) - before;
    assert.equal(fund - (await poolValues(env)).keeperFund, got);
    return got;
  };

  void it('pays the sender of the last step 0.02 once, from the keeper fund', async () => {
    const env = await seeded();
    assert.equal(await paid(env), FEE);
    await checkInvariants(env, [env.alice], [env.bob]);
  });

  void it('pays one address 250 times a day', async () => {
    const env = await seeded();
    await setRuns(env, net, env.keeper.account.address, 249n, 249n);
    assert.equal(await paid(env), FEE);
    assert.equal(await paid(env), 0n);
    assert.equal(await paid(env, env.keeper2), FEE);
  });

  void it('pays 2,500 runs a day in total', async () => {
    const env = await seeded();
    await setRuns(env, net, env.keeper.account.address, 0n, 2_499n);
    assert.equal(await paid(env), FEE);
    assert.equal(await paid(env, env.keeper2), 0n);
  });

  void it('completes the tick with an empty fund and pays 0', async () => {
    const env = await start(net, { debt: 1_600n });
    await price(env, 28_000n);
    await env.tick(env.alice);
    assert.equal((await env.view(env.alice)).action, 4);
    assert.equal(await env.moneyOf(env.keeper.account.address), 0n);
  });
});

void describe('invariants under random use (T-25)', () => {
  void it('hold after every transaction', { timeout: 600_000 }, async () => {
    const env = await start(net, { debt: 1_500n, share: 2, yieldFunding: 0n });
    await env.position(env.carol, { debt: 1_000n, caution: 2, trigger: 0 });
    let seed = 20_261_226n;
    const random = (n: number) => {
      seed = (seed * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) % (1n << 64n);
      return Number((seed >> 33n) % BigInt(n));
    };
    const users = [env.alice, env.carol];
    const prices = [20_000n, 28_000n, 34_000n, 40_000n, 44_000n, 50_000n, 62_000n];
    const amounts = () => BigInt(1 + random(500)) * USD;
    const log: string[] = [];

    for (let i = 0; i < 80; ++i) {
      const user = users[random(2)] as (typeof users)[number];
      const before = await env.view(user);
      const phase = await env.vault.read.phaseOf([user.account.address]);
      let what: string;
      const kind = random(12);
      if (kind < 4) {
        const next = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish'] as const;
        const name = next[phase] as (typeof next)[number];
        const stale = phase > 0 && phase < 4 && (await env.vault.read.planStale([user.account.address]));
        what = stale ? 'tickAccrue' : name;
        await env.step(what as typeof name, user);
      } else if (kind === 4) {
        what = 'price';
        await price(env, prices[random(prices.length)] as bigint);
      } else if (kind === 5) {
        what = 'calendar';
        await env.calendar.write.set([random(3) > 0, false, random(4) === 0]);
      } else if (kind === 6) {
        what = 'borrow';
        await env.calendar.write.set([true, false, false]);
        await env.call(user, 'borrow', amounts());
      } else if (kind === 7) {
        what = 'repay';
        await env.call(user, 'repay', amounts());
      } else if (kind === 8) {
        what = 'withdrawSavings';
        await env.call(user, 'withdrawSavings', amounts());
      } else if (kind === 9) {
        what = 'withdrawSupply';
        await env.call(env.bob, 'withdrawSupply', amounts() * 100n);
      } else if (kind === 10) {
        what = 'supply';
        await env.call(env.bob, 'supply', amounts());
      } else {
        what = random(2) ? 'deposit' : 'withdrawStock';
        await env.call(user, what as 'deposit', BigInt(1 + random(3)) * (SHARE / 2n));
      }
      log.push(what);
      const note = `#${i} ${what}`;
      await checkInvariants(env, users, [env.bob], note);

      const after = await env.view(user);
      // Layer 1 and the lock plan leave the stock alone; a lock plan moves no money either.
      if (what === 'tickDefend' || what === 'tickLockPlan') assert.equal(after.stock, before.stock, note);
      if (what === 'tickDefend') assert.ok(after.debt <= before.debt, note);
      if (what === 'tickLockPlan') assert.deepEqual([after.debt, after.savings], [before.debt, before.savings], note);
    }
    assert.ok(log.filter((x) => x === 'tickSell').length > 0, log.join(' '));
  });
});
