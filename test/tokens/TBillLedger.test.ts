import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { INDEX_ONE, SHARE_CAP, YEAR, setup } from './fixtures.js';

const MILLION = 1_000_000_000_000n; // $1M in micro-USD
const paidAt = (cap: bigint, index: bigint) => (cap * (index - INDEX_ONE)) / INDEX_ONE;

async function deployLedger(cap = SHARE_CAP) {
  const env = await setup();
  const { viem, money, vault, usdc } = env;
  const ledger = await viem.deployContract('TBillLedger', [money.address, cap]);
  await ledger.write.setVault([vault.address]);
  await usdc.write.approve([ledger.address, 2n ** 255n]);
  const later = (seconds: number) => env.networkHelpers.time.increase(seconds);
  const received = async () => {
    const handle = (await money.read.confidentialBalanceOf([vault.address])) as `0x${string}`;
    return BigInt(handle) === 0n ? 0n : env.read(handle);
  };
  return { ...env, ledger, later, received };
}

void describe('TBillLedger', () => {
  void it('starts at index 1.0, not accruing while unfunded', async () => {
    const { ledger, later, received } = await deployLedger();
    await later(YEAR);
    await ledger.write.accrue();
    assert.equal(await ledger.read.index(), INDEX_ONE);
    assert.equal(await ledger.read.pendingIndex(), INDEX_ONE);
    assert.equal(await ledger.read.accruing(), false);
    assert.equal(await received(), 0n);
  });

  void it('compounds at 3.5% per year once funded', async () => {
    const { ledger, later } = await deployLedger();
    await ledger.write.fund([MILLION]); // 10% of the $10M cap
    assert.equal(await ledger.read.indexCeiling(), 1_100_000_000n);
    assert.equal(await ledger.read.accruing(), true);
    assert.ok((await ledger.read.pendingIndex()) - INDEX_ONE <= 2n);
    await later(YEAR);
    const one = await ledger.read.pendingIndex();
    assert.ok(one >= 1_034_999_990n && one <= 1_035_000_010n, `year 1: ${one}`);
    await later(YEAR);
    const two = await ledger.read.pendingIndex();
    assert.ok(two >= 1_071_224_990n && two <= 1_071_225_020n, `year 2: ${two}`);
  });

  void it('raises the index only together with paying the vault', async () => {
    const { ledger, later, received } = await deployLedger();
    await ledger.write.fund([MILLION]);
    await later(YEAR / 2);
    assert.equal(await ledger.read.index(), INDEX_ONE);
    assert.equal(await received(), 0n);
    await ledger.write.accrue();
    const first = await ledger.read.index();
    assert.ok(first > 1_017_000_000n);
    assert.equal(await received(), paidAt(SHARE_CAP, first));
    await later(YEAR / 4);
    await ledger.write.accrue();
    const second = await ledger.read.index();
    assert.ok(second > first);
    assert.equal(await received(), paidAt(SHARE_CAP, second));
  });

  void it('loses no unit to rounding over many small accruals', async () => {
    const { ledger, later, received } = await deployLedger(1_000_000_007n);
    await ledger.write.fund([100_000_000n]);
    for (const seconds of [1, 2, 3, 5, 8, 13, 1000, 100_003]) {
      await later(seconds);
      await ledger.write.accrue();
      assert.equal(await received(), paidAt(1_000_000_007n, await ledger.read.index()));
    }
  });

  void it('freezes at the funded ceiling, having paid no more than was funded', async () => {
    const { ledger, later, received, moneyOf } = await deployLedger(MILLION);
    await ledger.write.fund([10_000_000_000n]); // $10k for a $1M cap: ceiling 1.01
    await later(5 * YEAR);
    await ledger.write.accrue();
    assert.equal(await ledger.read.index(), 1_010_000_000n);
    assert.equal(await ledger.read.accruing(), false);
    assert.equal(await received(), 10_000_000_000n);
    assert.equal(await moneyOf(ledger.address), 0n);
    await ledger.write.accrue();
    assert.equal(await received(), 10_000_000_000n);
  });

  void it('gives no growth for the time it was unfunded, and resumes when funded again', async () => {
    const { ledger, later } = await deployLedger();
    await ledger.write.fund([10_000_000_000n]); // ceiling 1.001
    await later(2 * YEAR);
    assert.equal(await ledger.read.pendingIndex(), 1_001_000_000n);
    await ledger.write.fund([MILLION]);
    const resumed = await ledger.read.pendingIndex();
    assert.ok(resumed - 1_001_000_000n <= 2n, `jumped to ${resumed}`);
    await later(YEAR);
    assert.ok((await ledger.read.pendingIndex()) > 1_035_000_000n, 'did not resume');
  });

  void it('does not grow before the vault is set', async () => {
    const { viem, money, usdc, vault, networkHelpers } = await setup();
    const ledger = await viem.deployContract('TBillLedger', [money.address, SHARE_CAP]);
    await usdc.write.approve([ledger.address, 2n ** 255n]);
    await ledger.write.fund([MILLION]);
    await networkHelpers.time.increase(YEAR);
    assert.equal(await ledger.read.pendingIndex(), INDEX_ONE);
    await assert.rejects(ledger.write.accrue(), /VaultNotSet/);
    await ledger.write.setVault([vault.address]);
    assert.ok((await ledger.read.pendingIndex()) - INDEX_ONE <= 2n);
  });

  void it('takes the funder underlying and holds it as cUSDC', async () => {
    const { ledger, usdc, me, moneyOf } = await deployLedger();
    const before = (await usdc.read.balanceOf([me])) as bigint;
    await ledger.write.fund([5_000_000n]);
    assert.equal(before - ((await usdc.read.balanceOf([me])) as bigint), 5_000_000n);
    assert.equal(await moneyOf(ledger.address), 5_000_000n);
  });

  void it('keeps the index below 2.0 and refuses funding that changes nothing', async () => {
    const { ledger } = await deployLedger(MILLION);
    await assert.rejects(ledger.write.fund([0n]), /BadParameter/);
    await assert.rejects(ledger.write.fund([999n]), /BadParameter/); // under one index unit
    await assert.rejects(ledger.write.fund([MILLION]), /BadParameter/); // would reach 2.0
    await ledger.write.fund([MILLION - 1_000n]);
    assert.equal(await ledger.read.indexCeiling(), 1_999_999_999n);
  });

  void it('lets only the deployer set the vault, once', async () => {
    const { ledger, me, viem, money, other } = await deployLedger();
    await assert.rejects(ledger.write.setVault([me]), /VaultAlreadySet/);
    const fresh = await viem.deployContract('TBillLedger', [money.address, SHARE_CAP]);
    await assert.rejects(fresh.write.setVault([me], { account: other }), /OnlyDeployer/);
  });

  void it('stays inside the FHE limits', async () => {
    const { ledger, later, cost } = await deployLedger();
    await cost('ledger.fund', await ledger.write.fund([MILLION]));
    await later(YEAR);
    const { total, depth } = await cost('ledger.accrue', await ledger.write.accrue());
    assert.ok(total <= 20_000_000 && depth <= 5_000_000);
  });
});
