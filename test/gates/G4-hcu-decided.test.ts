// G4, second measurement: the prototype tick with the decided rules (D7, D12, D13, D15-D18, price flags).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

type Step = 'tickAccrue' | 'tickDefend' | 'tickLockPlan' | 'tickExecute' | 'tickFinish' | 'tickPlan' | 'tickSettle';
type Scenario = {
  debt: bigint;
  savings?: bigint;
  price: bigint;
  confirmed?: boolean;
  stale?: boolean;
  open?: boolean;
  strict?: boolean;
};

void describe('G4 tick HCU with the decided rules', async () => {
  const { fhevm, viem, networkHelpers } = await network.create();
  const client = await viem.getPublicClient();

  // 100 shares, anchor price $400.
  async function deploy(s: Scenario) {
    const stockToken = await viem.deployContract('ProtoToken', ['pTSLAB']);
    const money = await viem.deployContract('ProtoToken', ['pUSDC']);
    const market = await viem.deployContract('ProtoMarket', [money.address]);
    const vault = await viem.deployContract('TickDecided', [stockToken.address, money.address, market.address]);
    await stockToken.write.mint([vault.address, 100_000_000n]);
    await money.write.mint([vault.address, 1_000_000_000_000n]);
    await money.write.mint([market.address, 1_000_000_000_000n]);
    await vault.write.seed([100_000_000n, s.debt, s.savings ?? 0n, 40_000n]);
    await vault.write.setMarket([s.price, s.confirmed ?? true, s.stale ?? false, s.open ?? true, s.strict ?? false]);
    await networkHelpers.time.increase(300);
    return vault;
  }
  type Vault = Awaited<ReturnType<typeof deploy>>;

  async function run(vault: Vault, steps: readonly Step[], label?: string) {
    const results = [];
    for (const step of steps) {
      const hash = await vault.write[step]();
      const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
      if (label) console.log(`HCU ${label} ${step.padEnd(13)} total=${globalHCU} depth=${maxHCUDepth}`);
      assert.ok(globalHCU <= 20_000_000 && maxHCUDepth <= 5_000_000);
      results.push(globalHCU);
    }
    if (label) console.log(`HCU ${label} sum=${results.reduce((a, b) => a + b, 0)} over ${steps.length} transactions`);
  }

  async function position(vault: Vault) {
    const u64 = async (handle: `0x${string}`) => fhevm.cleartextDb.readUint64({ euint64: handle });
    return {
      debt: await u64(await vault.read.debt()),
      stock: await u64(await vault.read.stock()),
      savings: await u64(await vault.read.savingsShares()),
      anchor: await u64(await vault.read.anchorPrice()),
      action: await fhevm.cleartextDb.readUint8({ euint8: await vault.read.lastAction() }),
    };
  }
  const health = (p: { stock: bigint; debt: bigint }, dollars: number) => (Number(p.stock) * dollars * 0.7) / Number(p.debt);

  const SINGLE: readonly Step[] = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickExecute', 'tickFinish'];
  const DEFEND: Scenario = { debt: 20_000_000_000n, savings: 1_000_000_000n, price: 28_000n };

  void it('fits one step per transaction, on the heaviest path (strict target, open, confirmed)', async () => {
    const vault = await deploy({ ...DEFEND, strict: true });
    await run(vault, SINGLE, 'single');
  });

  void it('records which groupings break the limits', async () => {
    for (const step of ['tickPlan', 'tickSettle'] as const) {
      const vault = await deploy({ ...DEFEND, strict: true });
      await run(vault, ['tickAccrue']);
      if (step === 'tickSettle') await run(vault, ['tickDefend', 'tickLockPlan']);
      try {
        await run(vault, [step], 'group');
      } catch (error) {
        const reason = /HCU[A-Za-z]*Exceeded/.exec((error as Error).message)?.[0];
        assert.ok(reason, (error as Error).message);
        console.log(`${step} at real limits: ${reason}`);
      }
    }
  });

  void it('D12: emergency sale lands on the target health (code 5)', async () => {
    const vault = await deploy(DEFEND);
    await run(vault, SINGLE);
    const after = await position(vault);
    console.log('defend', after, `health=${health(after, 280).toFixed(4)}`);
    assert.equal(after.action, 5);
    assert.equal(after.savings, 0n);
    assert.ok(Math.abs(health(after, 280) - 1.7) < 0.001);
  });

  void it('D13: layer 2 sells at most 5%, then waits 30 minutes (codes 4 and 6)', async () => {
    const vault = await deploy({ debt: 20_000_000_000n, price: 36_000n });
    await run(vault, SINGLE);
    const first = await position(vault);
    assert.equal(first.stock, 95_000_000n);
    assert.equal(first.action, 4);

    await run(vault, SINGLE);
    const second = await position(vault);
    assert.equal(second.stock, 95_000_000n);
    assert.equal(second.action, 6);

    await networkHelpers.time.increase(1800);
    await run(vault, SINGLE);
    assert.equal((await position(vault)).stock, 90_250_000n);
    console.log('cooldown: sold, held for the cooldown, sold again');
  });

  void it('D2 and D4: unconfirmed price sells nothing, stale price caps layer 3 at 5% (code 4)', async () => {
    const unconfirmed = await deploy({ ...DEFEND, confirmed: false });
    await run(unconfirmed, SINGLE, 'unconfirmed');
    const a = await position(unconfirmed);
    assert.equal(a.stock, 100_000_000n);
    assert.equal(a.savings, 0n); // layer 1 still acts

    const stale = await deploy({ ...DEFEND, stale: true });
    await run(stale, SINGLE, 'stale');
    const b = await position(stale);
    assert.equal(b.stock, 95_000_000n);
    assert.equal(b.action, 4);
  });

  void it('D15 and D16: a rise locks part of the gain and moves the anchor price (code 1)', async () => {
    const vault = await deploy({ debt: 10_000_000_000n, savings: 1_000_000_000n, price: 50_000n });
    await run(vault, SINGLE, 'lock-path');
    const after = await position(vault);
    console.log('lock', after);
    assert.equal(after.stock, 94_000_000n);
    assert.equal(after.anchor, 50_000n);
    assert.equal(after.action, 1);
  });

  void it('compares three rate tiers with two', async () => {
    const vault = await deploy(DEFEND);
    for (const name of ['refreshThreeTiers', 'refreshTwoTiers'] as const) {
      const hash = await vault.write[name]();
      const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
      const { gasUsed } = await client.getTransactionReceipt({ hash });
      console.log(`HCU ${name.padEnd(18)} total=${globalHCU} depth=${maxHCUDepth} gas=${gasUsed}`);
    }
  });
});
