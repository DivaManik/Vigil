// G4, cheaper variant: same decisions as TickDecided, without ciphertext division.
// Local FHEVM cleartext mock; HCU priced by the plugin and enforced by the mock HCULimit v0.5.0.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

type Step = 'tickAccrue' | 'tickPlan' | 'tickSettle' | 'tickFirst' | 'tickSecond';
type Scenario = { debt: bigint; savings?: bigint; price: bigint; confirmed?: boolean; stale?: boolean; strict?: boolean };

const LIMIT_TOTAL = 20_000_000;
const LIMIT_DEPTH = 5_000_000;

void describe('G4 tick HCU, cheaper variant', async () => {
  const { fhevm, viem, networkHelpers } = await network.create();

  async function deploy(s: Scenario) {
    const stockToken = await viem.deployContract('ProtoToken', ['pTSLAB']);
    const money = await viem.deployContract('ProtoToken', ['pUSDC']);
    const market = await viem.deployContract('ProtoMarket', [money.address]);
    const vault = await viem.deployContract('TickCheap', [stockToken.address, money.address, market.address]);
    await stockToken.write.mint([vault.address, 100_000_000n]);
    await money.write.mint([vault.address, 1_000_000_000_000n]);
    await money.write.mint([market.address, 1_000_000_000_000n]);
    await vault.write.seed([100_000_000n, s.debt, s.savings ?? 0n, 40_000n]);
    await vault.write.setMarket([s.price, s.confirmed ?? true, s.stale ?? false, true, s.strict ?? false]);
    await networkHelpers.time.increase(300);
    return vault;
  }
  type Vault = Awaited<ReturnType<typeof deploy>>;

  async function run(vault: Vault, steps: readonly Step[], label?: string) {
    const results = [];
    for (const step of steps) {
      const result = await fhevm.computeTransactionHCU(await vault.write[step]());
      results.push(result);
      const { globalHCU, maxHCUDepth } = result;
      if (label) {
        const margin = (used: number, limit: number) => `${(100 * (1 - used / limit)).toFixed(1)}%`;
        console.log(
          `HCU ${label} ${step.padEnd(14)} total=${globalHCU} (margin ${margin(globalHCU, LIMIT_TOTAL)}) ` +
            `depth=${maxHCUDepth} (margin ${margin(maxHCUDepth, LIMIT_DEPTH)})`,
        );
      }
    }
    return results;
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

  const TWO: readonly Step[] = ['tickFirst', 'tickSecond'];
  const THREE: readonly Step[] = ['tickAccrue', 'tickPlan', 'tickSettle'];
  const DEFEND: Scenario = { debt: 20_000_000_000n, savings: 1_000_000_000n, price: 28_000n };

  void it('fits in two transactions with at least 15% margin on both limits', async () => {
    for (const [label, scenario] of [
      ['heaviest', { ...DEFEND, strict: true }],
      ['lock-path', { debt: 10_000_000_000n, price: 50_000n }],
    ] as const) {
      const results = await run(await deploy(scenario), TWO, label);
      for (const r of results) {
        assert.ok(r.globalHCU <= LIMIT_TOTAL * 0.85 && r.maxHCUDepth <= LIMIT_DEPTH * 0.85);
      }
    }
    await run(await deploy({ ...DEFEND, strict: true }), THREE, 'three');
  });

  for (const [name, steps] of [['two', TWO], ['three', THREE]] as const) {
    void it(`reaches the same results as TickDecided in ${name} transactions`, async () => {
    const defend = await deploy(DEFEND);
    await run(defend, steps);
    const a = await position(defend);
    const health = (Number(a.stock) * 280 * 0.7) / Number(a.debt);
    console.log('defend', a, `health=${health.toFixed(4)}`);
    assert.equal(a.action, 5);
    assert.ok(Math.abs(health - 1.7) < 0.001);
    assert.ok(Math.abs(Number(a.debt - 6_254_073_437n)) < 2_000_000, `debt ${a.debt}`);

    const slice = await deploy({ debt: 20_000_000_000n, price: 36_000n });
    await run(slice, steps);
    const b = await position(slice);
    assert.equal(b.action, 4);
    assert.ok(b.stock >= 95_000_000n && b.stock < 95_000_200n, `stock ${b.stock}`);
    await run(slice, steps);
    assert.equal((await position(slice)).action, 6);

    const stale = await deploy({ ...DEFEND, stale: true });
    await run(stale, steps);
    assert.equal((await position(stale)).action, 4);

    const unconfirmed = await deploy({ ...DEFEND, confirmed: false });
    await run(unconfirmed, steps);
    assert.equal((await position(unconfirmed)).stock, 100_000_000n);

    const lock = await deploy({ debt: 10_000_000_000n, savings: 1_000_000_000n, price: 50_000n });
    await run(lock, steps);
    const c = await position(lock);
    console.log('lock', c);
    assert.equal(c.action, 1);
    assert.equal(c.anchor, 50_000n);
    assert.ok(c.stock >= 94_000_000n && c.stock < 94_000_100n, `stock ${c.stock}`);
    });
  }
});
