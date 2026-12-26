import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { setup } from './fixtures.js';

type Handle = `0x${string}`;

const PRICE = 40_000n; // $400.00
const NET = 39_800n; // minus 50 bps
const TEN_SHARES = 10_000_000n;

async function deployMarket(funding = 1_000_000_000_000n) {
  const env = await setup();
  const { viem, money, stock, vault, giveMoney, giveStock } = env;
  const source = await viem.deployContract('TestPriceSource');
  await source.write.set([PRICE, true, true]);
  const market = await viem.deployContract('DemoMarketMaker', [stock.address, money.address, source.address, 50]);
  await market.write.setVault([vault.address]);
  await vault.write.approve([stock.address, market.address]);
  await giveStock(vault.address, 100_000_000n);
  if (funding > 0n) await giveMoney(market.address, funding);
  const sold = async () => env.read((await vault.read.lastSold()) as Handle);
  const paid = async () => env.read((await vault.read.lastPaid()) as Handle);
  return { ...env, source, market, sold, paid };
}

void describe('DemoMarketMaker', () => {
  void it('buys at the oracle price minus 50 bps and pays cUSDC', async () => {
    const env = await deployMarket();
    const { market, vault, stockOf, moneyOf, emitters } = env;
    assert.equal(await market.read.netPriceCents(), NET);
    const hash = await vault.write.sell([market.address, TEN_SHARES]);
    assert.equal(await env.sold(), TEN_SHARES);
    assert.equal(await env.paid(), 3_980_000_000n); // 10 shares at $398
    assert.equal(await moneyOf(vault.address), 3_980_000_000n);
    assert.equal(await stockOf(vault.address), 90_000_000n);
    assert.equal(await stockOf(market.address), TEN_SHARES);
    assert.equal((await emitters(hash)).includes(market.address.toLowerCase()), false);
  });

  // The quote is a multiply and shift: never above floor(sold * net / 100), and short of it by at most
  // 1 + exact / 900,000,000 micro-USD.
  void it('rounds the payment against the seller, within the stated bound', async () => {
    const env = await deployMarket(10n ** 16n);
    await env.giveStock(env.vault.address, 40_000_000_000n);
    for (const [price, amount] of [
      [40_000n, 1_234_567n],
      [40_001n, 1n],
      [33_333n, 7n],
      [33_333n, 1_234_567_891n],
      [101n, 9_999_999_999n],
      [1_234_567n, 8_765_432_109n],
      [10_000_000n, 9_999_999_999n],
    ] as const) {
      await env.source.write.set([price, true, true]);
      const exact = (amount * ((price * 9950n) / 10_000n)) / 100n;
      await env.vault.write.sell([env.market.address, amount]);
      const paid = await env.paid();
      assert.equal(await env.sold(), paid === 0n ? 0n : amount);
      assert.ok(paid <= exact, `price ${price} amount ${amount}: paid ${paid} above ${exact}`);
      assert.ok(exact - paid <= 1n + exact / 900_000_000n, `price ${price} amount ${amount}: ${exact - paid} short`);
    }
  });

  void it('buys at most 1e10 units in one sale', async () => {
    const env = await deployMarket(10n ** 16n);
    await env.giveStock(env.vault.address, 20_000_000_000n);
    await env.vault.write.sell([env.market.address, 15_000_000_000n]);
    assert.equal(await env.sold(), 10_000_000_000n);
    assert.equal(await env.paid(), (10_000_000_000n * NET) / 100n);
  });

  void it('buys nothing at a net price above 1e7 cents', async () => {
    const env = await deployMarket(10n ** 16n);
    await env.source.write.set([10_100_000n, true, true]);
    await env.vault.write.sell([env.market.address, TEN_SHARES]);
    assert.equal(await env.sold(), 0n);
    assert.equal(await env.paid(), 0n);
    assert.equal(await env.stockOf(env.vault.address), 100_000_000n);
  });

  for (const [name, funding] of [
    ['was never funded', 0n],
    ['is short by one micro-USD', 3_979_999_999n],
  ] as const) {
    void it(`takes no shares when it ${name}`, async () => {
      const env = await deployMarket(funding);
      const { market, vault, stockOf, moneyOf } = env;
      await vault.write.sell([market.address, TEN_SHARES]);
      assert.equal(await env.sold(), 0n);
      assert.equal(await env.paid(), 0n);
      assert.equal(await stockOf(vault.address), 100_000_000n);
      assert.equal(await stockOf(market.address), 0n);
      assert.equal(await moneyOf(vault.address), 0n);
    });
  }

  void it('moves nothing, without reverting, when the price is not valid', async () => {
    const env = await deployMarket();
    await env.source.write.set([0n, false, false]);
    assert.equal(await env.market.read.netPriceCents(), 0n);
    await env.vault.write.sell([env.market.address, TEN_SHARES]);
    assert.equal(await env.sold(), 0n);
    assert.equal(await env.paid(), 0n);
    assert.equal(await env.stockOf(env.vault.address), 100_000_000n);
  });

  void it('accepts a zero sale and a sale larger than the vault balance', async () => {
    const env = await deployMarket();
    await env.vault.write.sell([env.market.address, 0n]);
    assert.equal(await env.sold(), 0n);
    await env.vault.write.sell([env.market.address, 100_000_001n]);
    assert.equal(await env.sold(), 0n);
    assert.equal(await env.paid(), 0n);
    assert.equal(await env.stockOf(env.vault.address), 100_000_000n);
  });

  void it('does not overflow on a huge amount', async () => {
    const env = await deployMarket();
    await env.vault.write.sell([env.market.address, 2n ** 64n - 1n]);
    assert.equal(await env.sold(), 0n);
    assert.equal(await env.paid(), 0n);
    assert.equal(await env.stockOf(env.vault.address), 100_000_000n);
  });

  void it('lets only the vault sell, and only the deployer set it once', async () => {
    const { market, me, other, viem, stock, money, source } = await deployMarket();
    await assert.rejects(market.write.sell([`0x${'00'.repeat(32)}`]), /OnlyVault/);
    await assert.rejects(market.write.setVault([me]), /VaultAlreadySet/);
    const fresh = await viem.deployContract('DemoMarketMaker', [stock.address, money.address, source.address, 50]);
    await assert.rejects(fresh.write.setVault([me], { account: other }), /OnlyDeployer/);
  });

  void it('grants no public decryption', async () => {
    const env = await deployMarket();
    const { market, vault } = env;
    await vault.write.sell([market.address, TEN_SHARES]);
    for (const handle of [await vault.read.lastSold(), await vault.read.lastPaid()]) {
      assert.equal(await vault.read.isPublic([handle]), false);
    }
  });

  void it('stays inside the FHE limits', async () => {
    const { market, vault, cost } = await deployMarket();
    const { total, depth } = await cost('market.sell', await vault.write.sell([market.address, TEN_SHARES]));
    assert.ok(total <= 20_000_000 && depth <= 5_000_000);
  });
});
