import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { setup } from './fixtures.js';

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
  const sold = async () => env.read(await vault.read.lastSold());
  const paid = async () => env.read(await vault.read.lastPaid());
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

  void it('rounds the payment down', async () => {
    const env = await deployMarket();
    await env.vault.write.sell([env.market.address, 1_234_567n]);
    assert.equal(await env.paid(), (1_234_567n * NET) / 100n);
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
