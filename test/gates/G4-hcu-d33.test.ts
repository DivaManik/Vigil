// G4: the tick with the corrected D33 arithmetic (vault-spec 1.1, 4.4) and the real DemoMarketMaker.
// Local FHEVM cleartext mock; HCU priced by the plugin and enforced by the mock HCULimit v0.5.0.
// Worst case: the ledger index is taken to have moved, so every transaction updates yieldOwed.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

type Step = 'tickAccrue' | 'tickDefend' | 'tickLockPlan' | 'tickPlans' | 'tickSettle' | 'tickSell' | 'tickFinish' | 'tickP4a' | 'tickP4b';

void describe('G4 tick HCU, corrected D33 arithmetic', async () => {
  const { fhevm, viem, networkHelpers } = await network.create();

  async function scenario(label: string, price: bigint, debt: bigint, savings: bigint, strict: boolean, steps: readonly Step[]) {
    const stockToken = await viem.deployContract('ProtoToken', ['pTSLAB']);
    const money = await viem.deployContract('ProtoMoney');
    const market = await viem.deployContract('ProtoMarket', [money.address]);
    const oracle = await viem.deployContract('ProtoPrice');
    await oracle.write.set([price]);
    const buyer = await viem.deployContract('DemoMarketMaker', [stockToken.address, money.address, oracle.address, 50]);
    const vault = await viem.deployContract('TickD33', [stockToken.address, money.address, market.address]);
    await buyer.write.setVault([vault.address]);
    await vault.write.setBuyer([buyer.address]);
    await stockToken.write.mint([vault.address, 100_000_000n]);
    await money.write.mint([vault.address, 1_000_000_000_000n]);
    await money.write.mint([buyer.address, 1_000_000_000_000n]);
    await vault.write.seed([100_000_000n, debt, savings, 40_000n]);
    await vault.write.setMarket([price, true, false, true, strict]);
    await networkHelpers.time.increase(60);
    const costs: { total: number; depth: number }[] = [];
    for (const step of steps) {
      const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(await vault.write[step]());
      costs.push({ total: globalHCU, depth: maxHCUDepth });
      console.log(
        `HCU d33 ${label} ${step.padEnd(10)} total=${globalHCU} (margin ${(100 - globalHCU / 2e5).toFixed(1)}%) ` +
          `depth=${maxHCUDepth} (margin ${(100 - maxHCUDepth / 5e4).toFixed(1)}%)`,
      );
    }
    const u64 = async (handle: `0x${string}`) => fhevm.cleartextDb.readUint64({ euint64: handle });
    return { stock: await u64(await vault.read.stock()), debt: await u64(await vault.read.debt()), costs };
  }

  const THREE: Step[] = ['tickAccrue', 'tickPlans', 'tickSettle'];
  const FOUR: Step[] = ['tickAccrue', 'tickPlans', 'tickSell', 'tickFinish'];

  const FIVE: Step[] = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish'];

  const SPEC_FOUR: Step[] = ['tickAccrue', 'tickPlans', 'tickP4a', 'tickP4b'];
  const SPEC_FIVE: Step[] = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickP4a', 'tickP4b'];

  for (const [name, steps] of [['specfour', SPEC_FOUR], ['specfive', SPEC_FIVE]] as const) {
    void it(`${name}: sale and bookkeeping in one transaction`, async () => {
      const r = await scenario(`${name} sale`, 28_000n, 20_000_000_000n, 1_000_000_000n, true, steps);
      assert.ok(r.stock < 100_000_000n && r.debt < 20_000_000_000n);
    });
  }

  // Three transactions run since the buyer quotes with a multiply and a shift, but settle keeps less than the
  // 20% margin on both limits that fewer than five steps would need.
  void it('three transactions fit, with too little margin', async () => {
    const r = await scenario('three sale', 28_000n, 20_000_000_000n, 1_000_000_000n, true, THREE);
    const settle = r.costs[2];
    assert.ok(settle && settle.total > 16_000_000 && settle.depth > 4_000_000);
  });

  for (const [name, steps] of [['four', FOUR], ['five', FIVE]] as const) {
    void it(`${name} transactions, sale after savings`, async () => {
      const r = await scenario(`${name} sale`, 28_000n, 20_000_000_000n, 1_000_000_000n, true, steps);
      assert.ok(r.stock < 100_000_000n && r.debt < 20_000_000_000n);
    });

    void it(`${name} transactions, profit lock`, async () => {
      const r = await scenario(`${name} lock`, 50_000n, 10_000_000_000n, 0n, false, steps);
      assert.ok(r.stock < 100_000_000n);
    });
  }
});
