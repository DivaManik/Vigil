// D38: loans and withdrawals while the market is closed or about to close. Price and calendar are mocks here;
// closed-real.test.ts runs the real calendar, price source and board. Local FHEVM cleartext mock only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SHARE, USD, connect, setup, type Env } from './fixtures.js';
import { price, withSavings } from './scenarios.js';

const net = await connect();

/** A lender and Alice with 10 shares at $400, the last close at $400. */
async function pool(caution = 0) {
  const env = await setup(net);
  await env.lender(env.bob);
  await env.position(env.alice, { caution });
  return env;
}

const session = (env: Env, name: 'open' | 'closed' | 'daily window' | 'long window') =>
  env.calendar.write.set([name !== 'closed', name.endsWith('window'), name === 'long window']);

/** 30% of `stock` units at `cents`, in micro-USD, rounded down. */
const cap = (stock: bigint, cents: bigint) => (stock * cents * 3n) / 1_000n;

async function borrowed(env: Env, amount: bigint) {
  await env.call(env.alice, 'borrow', amount);
  return env.moved(env.alice);
}

async function taken(env: Env, amount: bigint, name: 'withdrawStock' | 'withdrawSavings' = 'withdrawStock') {
  await env.call(env.alice, name, amount);
  return env.moved(env.alice);
}

void describe('borrow while closed or closing (D38)', () => {
  for (const caution of [0, 1, 2]) {
    for (const when of ['closed', 'daily window', 'long window'] as const) {
      void it(`lends exactly 30% and not one unit more: caution ${caution}, ${when}`, async () => {
        const env = await pool(caution);
        await session(env, when);
        const most = cap(10n * SHARE, 40_000n);
        assert.equal(most, 1_200n * USD);
        assert.equal(await borrowed(env, most + 1n), 0n);
        assert.equal(await borrowed(env, most), most);
        assert.equal(await borrowed(env, 1n), 0n, 'the cap counts the debt that is there');
      });
    }
  }

  void it('is exact at a price that does not divide evenly', async () => {
    const env = await pool();
    await session(env, 'closed');
    await price(env, 39_137n);
    await env.call(env.alice, 'deposit', 1n);
    const most = cap(10n * SHARE + 1n, 39_137n);
    assert.equal(await borrowed(env, most + 1n), 0n);
    assert.equal(await borrowed(env, most), most);
  });

  for (const [name, current, close, used] of [
    ['a price pumped above the close', 46_000n, 40_000n, 40_000n],
    ['a price below the close', 36_000n, 40_000n, 36_000n],
    ['a close above the price', 40_000n, 50_000n, 40_000n],
  ] as const) {
    void it(`measures against the lower price: ${name}`, async () => {
      const env = await pool();
      await session(env, 'closed');
      await price(env, current);
      await env.price.write.setClose([close, 1n]);
      const most = cap(10n * SHARE, used);
      assert.equal(await borrowed(env, most + 1n), 0n);
      assert.equal(await borrowed(env, most), most);
    });
  }

  for (const when of ['daily window', 'long window'] as const) {
    void it(`measures against the current price in the ${when}, whatever the record`, async () => {
      const env = await pool();
      await session(env, when);
      await price(env, 46_000n);
      await env.price.write.setClose([20_000n, 0n]);
      const most = cap(10n * SHARE, 46_000n);
      assert.equal(await borrowed(env, most + 1n), 0n);
      assert.equal(await borrowed(env, most), most);
    });
  }

  void it('reverts without a closing price of the session that just closed', async () => {
    const env = await pool();
    await session(env, 'closed');
    const borrow = () => env.call(env.alice, 'borrow', USD);
    await env.price.write.setClose([0n, 0n]); // no record at all
    await env.reverts(borrow(), 'NoClosingPrice');
    await env.price.write.setClose([40_000n, 1n]);
    await env.calendar.write.setPreviousSessionClose([2n]); // a session closed since
    await env.reverts(borrow(), 'NoClosingPrice');
    await env.calendar.write.setPreviousSessionClose([0n]); // a calendar that knows no session
    await env.reverts(borrow(), 'NoClosingPrice');
  });

  void it('keeps the other refusals: an unusable price, a pause', async () => {
    const env = await pool();
    await session(env, 'closed');
    const borrow = () => env.call(env.alice, 'borrow', USD);
    for (const flags of [
      [false, false, false],
      [true, false, false],
      [true, true, true],
    ] as const) {
      await env.price.write.setFlags(flags);
      await env.reverts(borrow(), 'PriceNotUsable');
    }
    await env.price.write.setFlags([true, true, false]);
    await env.vault.write.pause();
    await env.reverts(borrow(), 'ActionPaused');
  });

  void it('leaves the open market as it was, whatever the record says', async () => {
    const env = await pool();
    await env.price.write.setClose([20_000n, 0n]);
    await price(env, 46_000n);
    // 10 shares x $460 x 0.7 / 1.7 = $1,894.11
    assert.equal(await borrowed(env, 1_895n * USD), 0n);
    assert.equal(await borrowed(env, 1_894n * USD), 1_894n * USD);
  });
});

void describe('withdrawStock while closed or closing (D38)', () => {
  for (const caution of [0, 1, 2]) {
    for (const when of ['closed', 'daily window', 'long window'] as const) {
      void it(`leaves 30% and not one unit less: caution ${caution}, ${when}`, async () => {
        const env = await pool(caution);
        // $600 is 30% of 5 shares at $400, and one unit of a share carries 120 units of debt. 100 units less
        // leave room for the interest of the next blocks, so that exactly 5 shares must still stay.
        assert.equal(await borrowed(env, 600n * USD - 100n), 600n * USD - 100n);
        await session(env, when);
        assert.equal(await taken(env, 5n * SHARE + 1n), 0n);
        assert.equal(await taken(env, 5n * SHARE), 5n * SHARE);
        assert.equal(await taken(env, 1n), 0n);
      });
    }
  }

  void it('releases nothing on a price pumped above the close', async () => {
    const env = await pool();
    assert.equal(await borrowed(env, 1_200n * USD), 1_200n * USD);
    await session(env, 'closed');
    await price(env, 60_000n); // at this price 10 shares would carry $1,800
    assert.equal(await taken(env, 1n), 0n);
    await env.price.write.setClose([60_000n, 1n]); // had the close been that high, it would
    assert.equal(await taken(env, SHARE), SHARE);
  });

  void it('without a closing price releases shares only without debt, and does not revert', async () => {
    const env = await pool();
    assert.equal(await borrowed(env, 100n * USD), 100n * USD);
    await session(env, 'closed');
    await env.calendar.write.setPreviousSessionClose([2n]);
    assert.equal(await taken(env, 1n), 0n);
    await env.call(env.alice, 'repay', 200n * USD);
    assert.equal(await taken(env, 10n * SHARE), 10n * SHARE);
  });

  void it('keeps the caution target while open', async () => {
    const env = await pool();
    assert.equal(await borrowed(env, 1_000n * USD), 1_000n * USD);
    await env.price.write.setClose([20_000n, 0n]);
    // $1,000 x 1.7 / (400 x 0.7) = 6.0714... shares stay
    assert.equal(await taken(env, 3_928_572n), 0n);
    assert.equal(await taken(env, 3_928_571n), 3_928_571n);
  });
});

void describe('withdrawSavings while closed (D38)', () => {
  /** A vault with savings from a lock, closed at `closeCents` and then at `current`. */
  async function closedAt(closeCents: bigint, current: bigint) {
    const env = await withSavings(net);
    await session(env, 'closed');
    await env.price.write.setClose([closeCents, 1n]);
    await price(env, current);
    const v = await env.view(env.alice);
    assert.ok(v.savings > 0n && v.debt > 0n);
    // The price at which this vault stands exactly at its target.
    const atTarget = (v.debt * 17_000n) / (v.stock * 70n) + 1n;
    return { env, atTarget };
  }

  void it('pays nothing on a pumped night price', async () => {
    const { env, atTarget } = await closedAt(20_000n, 90_000n);
    assert.ok(atTarget > 20_000n && atTarget < 90_000n, `${atTarget}`);
    assert.equal(await taken(env, USD, 'withdrawSavings'), 0n);
    await env.price.write.setClose([atTarget, 1n]);
    assert.equal(await taken(env, USD, 'withdrawSavings'), USD);
  });

  void it('keeps the caution target, not the 30% cap', async () => {
    const { env, atTarget } = await closedAt(90_000n, 90_000n);
    await price(env, atTarget); // debt is above 30% of value here
    assert.equal(await taken(env, USD, 'withdrawSavings'), USD);
  });

  void it('without a closing price pays only without debt, and does not revert', async () => {
    const { env } = await closedAt(90_000n, 90_000n);
    await env.calendar.write.setPreviousSessionClose([2n]);
    assert.equal(await taken(env, USD, 'withdrawSavings'), 0n);
    await env.call(env.alice, 'repay', 100_000n * USD);
    assert.equal(await taken(env, USD, 'withdrawSavings'), USD);
  });

  void it('pays at the current price in a pre-close window, as before', async () => {
    const env = await withSavings(net);
    await session(env, 'long window');
    await env.price.write.setClose([1n, 0n]);
    assert.equal(await taken(env, USD, 'withdrawSavings'), USD);
  });
});

void describe('the robot under D38', () => {
  void it('judges a closed market at the current price, not at the close', async () => {
    const env = await pool();
    assert.equal(await borrowed(env, 1_600n * USD), 1_600n * USD);
    await session(env, 'closed');
    await env.price.write.setClose([90_000n, 1n]);
    await price(env, 28_000n); // unsafe now, safe at the close
    await env.tick(env.alice);
    assert.equal((await env.view(env.alice)).action, 6);
    assert.equal((await env.view(env.alice)).stock, 10n * SHARE);
  });
});
