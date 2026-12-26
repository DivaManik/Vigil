// G4: the settle transaction with the real DemoMarketMaker.sell (stock in, payment, refund).
// Local FHEVM cleartext mock; HCU priced by the plugin and enforced by the mock HCULimit v0.5.0.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

type Variant = 'base' | 'shift' | 'split';

void describe('G4 settle HCU with the real buyer', async () => {
  const { fhevm, viem, networkHelpers } = await network.create();

  async function scenario(label: string, price: bigint, debt: bigint, funded: boolean, strict: boolean, v: Variant = 'base') {
    const stockToken = await viem.deployContract('ProtoToken', ['pTSLAB']);
    const money = await viem.deployContract('ProtoMoney');
    const market = await viem.deployContract('ProtoMarket', [money.address]);
    const oracle = await viem.deployContract('ProtoPrice');
    await oracle.write.set([price]);
    const buyer = await viem.deployContract((v === 'shift' ? 'ProtoBuyerShift' : 'DemoMarketMaker') as 'DemoMarketMaker', [stockToken.address, money.address, oracle.address, 50]);
    const vault = await viem.deployContract((v === 'split' ? 'TickPhasesBuyerSplit' : 'TickPhasesBuyer') as 'TickPhasesBuyer', [stockToken.address, money.address, market.address]);
    await buyer.write.setVault([vault.address]);
    await vault.write.setBuyer([buyer.address]);
    await stockToken.write.mint([vault.address, 100_000_000n]);
    await money.write.mint([vault.address, 1_000_000_000_000n]);
    if (funded) await money.write.mint([buyer.address, 1_000_000_000_000n]);
    await vault.write.seed([100_000_000n, debt, 0n, 40_000n]);
    await vault.write.setMarket([price, true, false, true, strict]);
    await networkHelpers.time.increase(60);
    await vault.write.tickAccrue();
    await vault.write.tickPlans();
    const steps =
      v === 'split'
        ? (['tickSell', 'tickFinish'] as const)
        : (['tickSettle'] as const);
    for (const step of steps) {
      const hash = await (vault.write as unknown as Record<string, () => Promise<`0x${string}`>>)[step]!();
      const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
      console.log(
        `HCU ${label} ${step} total=${globalHCU} (margin ${(100 - globalHCU / 2e5).toFixed(1)}%) ` +
          `depth=${maxHCUDepth} (margin ${(100 - maxHCUDepth / 5e4).toFixed(1)}%)`,
      );
    }
    const u64 = async (handle: `0x${string}`) => fhevm.cleartextDb.readUint64({ euint64: handle });
    return { stock: await u64(await vault.read.stock()), debt: await u64(await vault.read.debt()) };
  }

  void it('sale, funded buyer', async () => {
    const r = await scenario('sale funded  ', 28_000n, 20_000_000_000n, true, true);
    assert.ok(r.stock < 100_000_000n && r.debt < 20_000_000_000n);
  });

  void it('sale, unfunded buyer: shares come back', async () => {
    const r = await scenario('sale unfunded', 28_000n, 20_000_000_000n, false, true);
    assert.equal(r.stock, 100_000_000n);
    assert.ok(r.debt >= 20_000_000_000n);
  });

  void it('lock path, funded buyer', async () => {
    const r = await scenario('lock funded  ', 50_000n, 10_000_000_000n, true, false);
    assert.ok(r.stock < 100_000_000n);
  });
  void it('variant: buyer quote as multiply and shift', async () => {
    const r = await scenario('shift-quote  ', 28_000n, 20_000_000_000n, true, true, 'shift');
    assert.ok(r.stock < 100_000_000n && r.debt < 20_000_000_000n);
  });

  void it('variant: sale and bookkeeping in two transactions', async () => {
    const r = await scenario('split        ', 28_000n, 20_000_000_000n, true, true, 'split');
    assert.ok(r.stock < 100_000_000n && r.debt < 20_000_000_000n);
  });
});
