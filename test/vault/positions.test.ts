// Part 1: owner and lender calls. T-01, T-03 to T-06, T-14, T-21, T-22 and the views of vault-spec 5.1.
// (T-02, wrap then deposit, is the first deposit test.)
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PRICE, SHARE, USD, connect, setup, type Env, type Hex } from './fixtures.js';

const net = await connect();

/** Alice with 10 shares and a lender in the pool. */
async function pool() {
  const env = await setup(net);
  await env.lender(env.bob);
  await env.position(env.alice);
  return env;
}

async function decryptAs(env: Env, handle: Hex, wallet: Env['alice']) {
  // Permits start at wall clock - 3 s but are checked against the latest block, which lags on slow disks.
  const now = Math.floor(Date.now() / 1000) + 1;
  if (now > (await env.networkHelpers.time.latest())) await env.networkHelpers.time.increaseTo(now);
  return env.fhevm.helpers.decryptUint64({
    euint64: handle,
    contractAddress: env.vault.address,
    userAddress: wallet.account.address,
  });
}

void describe('open and choices (T-01)', () => {
  void it('opens once, with nothing in it', async () => {
    const env = await setup(net);
    await env.fund(env.alice);
    await env.open(env.alice);
    const v = await env.view(env.alice);
    assert.deepEqual([v.open, v.stock, v.debt, v.savings, v.anchor, v.action], [true, 0n, 0n, 0n, 0n, 0]);
    await env.reverts(env.open(env.alice), 'VaultAlreadyOpen');
    assert.equal((await env.vault.read.positionOf([env.bob.account.address])).open, false);
  });

  void it('refuses every position call without a vault', async () => {
    const env = await setup(net);
    await env.fund(env.alice);
    for (const name of ['deposit', 'borrow', 'repay', 'withdrawStock', 'withdrawSavings'] as const) {
      await env.reverts(env.call(env.alice, name, 1n), 'VaultNotOpen');
    }
    await env.reverts(env.step('tickAccrue', env.alice), 'VaultNotOpen');
    await env.reverts(
      env.vault.write.setChoices(await env.choices(env.alice, {}), { account: env.alice.account }),
      'VaultNotOpen',
    );
  });

  void it('stores choices the owner alone can read', async () => {
    const env = await pool();
    await env.vault.write.setChoices(await env.choices(env.alice, { trigger: 2, share: 0, caution: 1 }), {
      account: env.alice.account,
    });
    const p = await env.vault.read.positionOf([env.alice.account.address]);
    assert.deepEqual([await env.read8(p.trigger), await env.read8(p.share), await env.read8(p.caution)], [2, 0, 1]);
  });
});

void describe('deposit (T-02, T-03)', () => {
  void it('moves the shares and sets the anchor to the price', async () => {
    const env = await pool();
    const v = await env.view(env.alice);
    assert.deepEqual([v.stock, v.anchor], [10n * SHARE, PRICE]);
    assert.equal(await env.stockOf(env.vault.address), 10n * SHARE);
    assert.equal(await env.moved(env.alice), 10n * SHARE);
  });

  void it('raises the anchor, never lowers it, and only on a confirmed price', async () => {
    const env = await pool();
    const anchorAfter = async (cents: bigint, confirmed = true) => {
      await env.price.write.set([cents]);
      await env.price.write.setFlags([true, confirmed, false]);
      await env.call(env.alice, 'deposit', SHARE);
      return (await env.view(env.alice)).anchor;
    };
    assert.equal(await anchorAfter(45_000n), 45_000n);
    assert.equal(await anchorAfter(30_000n), 45_000n);
    assert.equal(await anchorAfter(90_000n, false), 45_000n);
    await env.price.write.setFlags([false, false, false]);
    await env.call(env.alice, 'deposit', SHARE); // a deposit never needs a price
    assert.equal((await env.view(env.alice)).stock, 14n * SHARE);
  });

  void it('moves 0 without balance, above 10,000 shares, and reverts without operator', async () => {
    const env = await pool();
    await env.call(env.alice, 'deposit', 1_000n * SHARE); // more than she holds
    assert.equal(await env.moved(env.alice), 0n);
    assert.equal((await env.view(env.alice)).stock, 10n * SHARE);

    await env.fund(env.carol, { shares: 20_000n });
    await env.open(env.carol);
    await env.call(env.carol, 'deposit', 10_001n * SHARE);
    assert.equal((await env.view(env.carol)).stock, 0n);
    await env.call(env.carol, 'deposit', 10_000n * SHARE);
    assert.equal((await env.view(env.carol)).stock, 10_000n * SHARE);
    await env.call(env.carol, 'deposit', 1n);
    assert.equal(await env.moved(env.carol), 0n);

    await env.stock.write.setOperator([env.vault.address, 0], { account: env.alice.account });
    // ERC7984UnauthorizedSpender, the token's own error. Under `--coverage` only its selector is reported.
    await assert.rejects(env.call(env.alice, 'deposit', SHARE), /ERC7984UnauthorizedSpender|0x79f2cb38/);
  });
});

void describe('borrow (T-04, T-05)', () => {
  void it('lends up to the target health, all or nothing', async () => {
    const env = await pool();
    // 10 shares x $400 x 0.7 / 1.7 = $1,647.05
    await env.call(env.alice, 'borrow', 1_648n * USD);
    assert.equal(await env.moved(env.alice), 0n);
    const before = await env.moneyOf(env.alice.account.address);
    await env.call(env.alice, 'borrow', 1_647n * USD);
    assert.equal(await env.moved(env.alice), 1_647n * USD);
    assert.equal((await env.view(env.alice)).debt, 1_647n * USD);
    assert.equal(await env.moneyOf(env.alice.account.address), before + 1_647n * USD);
    await env.call(env.alice, 'borrow', USD); // the room is used up
    assert.equal(await env.moved(env.alice), 0n);
  });

  void it('lends no more than the pool cash', async () => {
    const env = await setup(net);
    await env.lender(env.bob, 1_000n * USD);
    await env.position(env.alice);
    await env.call(env.alice, 'borrow', 1_001n * USD);
    assert.equal(await env.moved(env.alice), 0n);
    await env.call(env.alice, 'borrow', 999n * USD);
    assert.equal(await env.moved(env.alice), 999n * USD);
  });

  void it('reverts on public conditions', async () => {
    const env = await pool();
    const borrow = () => env.call(env.alice, 'borrow', USD);
    await env.calendar.write.set([false, false, false]);
    await env.reverts(borrow(), 'MarketClosed');
    await env.calendar.write.set([true, true, false]);
    await env.reverts(borrow(), 'PreCloseWindow');
    await env.calendar.write.set([true, false, false]);
    for (const flags of [
      [false, false, false],
      [true, false, false],
      [true, true, true],
    ] as const) {
      await env.price.write.setFlags(flags);
      await env.reverts(borrow(), 'PriceNotUsable');
    }
    await env.price.write.setFlags([true, true, false]);
    await env.price.write.set([10_000_001n]); // above $100,000
    await env.reverts(borrow(), 'PriceNotUsable');
  });
});

void describe('caution (T-14)', () => {
  void it('gives each choice its own limit', async () => {
    const env = await setup(net);
    await env.lender(env.dave);
    const wallets = [env.alice, env.bob, env.carol];
    // 10 shares: value x LT = $2,800; targets 1.7, 2.0, 2.3
    const limits = [1_647n, 1_400n, 1_217n];
    for (let caution = 0; caution < 3; caution++) {
      const who = wallets[caution]!;
      await env.position(who, { caution });
      await env.call(who, 'borrow', (limits[caution]! + 1n) * USD);
      assert.equal(await env.moved(who), 0n, `caution ${caution} over`);
      await env.call(who, 'borrow', limits[caution]! * USD);
      assert.equal(await env.moved(who), limits[caution]! * USD, `caution ${caution}`);
    }
  });
});

void describe('repay and withdraw (T-21)', () => {
  void it('repays at most the debt, with no price', async () => {
    const env = await pool();
    await env.call(env.alice, 'borrow', 1_000n * USD);
    await env.price.write.setFlags([false, false, false]);
    await env.calendar.write.set([false, false, false]);
    await env.call(env.alice, 'repay', 400n * USD);
    assert.ok((await env.view(env.alice)).debt >= 600n * USD);
    await env.call(env.alice, 'repay', 10_000n * USD);
    assert.equal((await env.view(env.alice)).debt, 0n);
    assert.ok((await env.moved(env.alice)) < 601n * USD);
  });

  void it('releases shares only while the target health holds', async () => {
    const env = await pool();
    await env.call(env.alice, 'borrow', 1_000n * USD);
    await env.calendar.write.set([false, false, false]); // allowed while closed
    // debt $1,000 x 1.7 / (400 x 0.7) = 6.08 shares must stay
    await env.call(env.alice, 'withdrawStock', 4n * SHARE);
    assert.equal(await env.moved(env.alice), 0n);
    await env.call(env.alice, 'withdrawStock', 3n * SHARE);
    assert.equal(await env.moved(env.alice), 3n * SHARE);
    await env.call(env.alice, 'withdrawStock', 100n * SHARE); // more than the vault holds
    assert.equal(await env.moved(env.alice), 0n);
  });

  void it('with an unusable price releases shares only without debt', async () => {
    const env = await pool();
    await env.call(env.alice, 'borrow', 100n * USD);
    await env.price.write.setFlags([true, true, true]);
    await env.call(env.alice, 'withdrawStock', SHARE);
    assert.equal(await env.moved(env.alice), 0n);
    await env.call(env.alice, 'repay', 200n * USD);
    await env.price.write.setFlags([false, false, false]);
    await env.call(env.alice, 'withdrawStock', 10n * SHARE);
    assert.equal(await env.moved(env.alice), 10n * SHARE);
  });

  void it('withdrawSavings with no savings pays 0 and never reverts', async () => {
    const env = await pool();
    await env.call(env.alice, 'withdrawSavings', 100n * USD);
    assert.equal(await env.moved(env.alice), 0n);
  });
});

void describe('lender pool (T-22)', () => {
  void it('takes a supply and pays it back', async () => {
    const env = await setup(net);
    await env.fund(env.bob);
    await env.call(env.bob, 'supply', 5_000n * USD);
    const balance = async () => env.read(await env.vault.read.lenderOf([env.bob.account.address]));
    assert.equal(await balance(), 5_000n * USD);
    await env.call(env.bob, 'withdrawSupply', 2_000n * USD);
    assert.equal(await env.moved(env.bob), 2_000n * USD);
    // a few seconds of interest at 3.25%
    assert.ok((await balance()) >= 3_000n * USD && (await balance()) < 3_000n * USD + 100n, `${await balance()}`);
    await env.call(env.bob, 'withdrawSupply', 100_000n * USD);
    // The pool's shares were credited rounded down: cash can trail the balance by a few millionths (1.1).
    const last = await env.moved(env.bob);
    assert.ok(last >= 3_000n * USD - 20_000n && last <= 3_000n * USD + 100n, `${last}`);
  });

  void it('pays at most the pool cash and keeps the rest as balance', async () => {
    const env = await setup(net);
    await env.lender(env.bob, 2_000n * USD);
    await env.position(env.alice, { debt: 1_500n });
    await env.call(env.bob, 'withdrawSupply', 2_000n * USD);
    const paid = await env.moved(env.bob);
    assert.ok(paid >= 499n * USD && paid <= 501n * USD, `paid ${paid}`);
    const left = await env.read(await env.vault.read.lenderOf([env.bob.account.address]));
    assert.ok(left >= 1_499n * USD, `left ${left}`);
  });

  void it('refuses a supply above what the ledger funding covers', async () => {
    const env = await setup(net, { cap: 1_000n * USD, yieldFunding: 100n * USD });
    await env.fund(env.bob);
    await env.call(env.bob, 'supply', 1_001n * USD);
    assert.equal(await env.moved(env.bob), 0n);
    await env.call(env.bob, 'supply', 900n * USD);
    assert.equal(await env.moved(env.bob), 900n * USD);
  });
});

void describe('who can read what (T-06, vault-spec 5.1)', () => {
  void it('lets the owner decrypt the position and nobody else', async () => {
    const env = await pool();
    await env.call(env.alice, 'borrow', 100n * USD);
    const p = await env.vault.read.positionOf([env.alice.account.address]);
    assert.equal(await decryptAs(env, p.debt, env.alice), 100n * USD);
    for (const handle of [p.stock, p.debt, p.savingsShares, p.anchorPrice]) {
      await assert.rejects(decryptAs(env, handle, env.stranger));
      await assert.rejects(decryptAs(env, handle, env.admin));
    }
  });

  void it('stores 0 for a refused call, readable by the caller only', async () => {
    const env = await pool();
    await env.call(env.alice, 'borrow', 100_000n * USD);
    const handle = await env.vault.read.lastMoved([env.alice.account.address]);
    assert.equal(await decryptAs(env, handle, env.alice), 0n);
    await assert.rejects(decryptAs(env, handle, env.stranger));
  });
});
