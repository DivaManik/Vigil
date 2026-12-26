// G4, final phase rules (docs/vault-spec.md section 4, D20-D26), on the cheaper arithmetic.
// Local FHEVM cleartext mock; HCU priced by the plugin and enforced by the mock HCULimit v0.5.0.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

type Step = 'tickAccrue' | 'tickDefend' | 'tickLockPlan' | 'tickPlans' | 'tickSettle';
type Scenario = { debt: bigint; savings?: bigint; price: bigint; strict?: boolean };

void describe('G4 tick HCU, phases of vault-spec', async () => {
  const { fhevm, viem, networkHelpers } = await network.create();

  async function deploy(s: Scenario) {
    const stockToken = await viem.deployContract('ProtoToken', ['pTSLAB']);
    const money = await viem.deployContract('ProtoToken', ['pUSDC']);
    const market = await viem.deployContract('ProtoMarket', [money.address]);
    const vault = await viem.deployContract('TickPhases', [stockToken.address, money.address, market.address]);
    await stockToken.write.mint([vault.address, 100_000_000n]);
    await money.write.mint([vault.address, 1_000_000_000_000n]);
    await money.write.mint([market.address, 1_000_000_000_000n]);
    await vault.write.seed([100_000_000n, s.debt, s.savings ?? 0n, 40_000n]);
    await vault.write.setMarket([s.price, true, false, true, s.strict ?? false]);
    await networkHelpers.time.increase(60);
    return vault;
  }
  type Vault = Awaited<ReturnType<typeof deploy>>;

  async function run(vault: Vault, steps: readonly Step[], label?: string) {
    for (const step of steps) {
      const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(await vault.write[step]());
      const margin = (used: number, limit: number) => 100 * (1 - used / limit);
      if (label) {
        console.log(
          `HCU ${label} ${step.padEnd(13)} total=${globalHCU} (margin ${margin(globalHCU, 20e6).toFixed(1)}%) ` +
            `depth=${maxHCUDepth} (margin ${margin(maxHCUDepth, 5e6).toFixed(1)}%)`,
        );
        assert.ok(margin(globalHCU, 20e6) >= 15 && margin(maxHCUDepth, 5e6) >= 15, `${label} ${step} margin`);
      }
    }
  }

  async function position(vault: Vault) {
    const u64 = async (handle: `0x${string}`) => fhevm.cleartextDb.readUint64({ euint64: handle });
    return {
      debt: await u64(await vault.read.debt()),
      stock: await u64(await vault.read.stock()),
      savings: await u64(await vault.read.savingsShares()),
      action: await fhevm.cleartextDb.readUint8({ euint8: await vault.read.lastAction() }),
    };
  }

  const FOUR: readonly Step[] = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSettle'];
  const THREE: readonly Step[] = ['tickAccrue', 'tickPlans', 'tickSettle'];
  const DEFEND: Scenario = { debt: 20_000_000_000n, savings: 1_000_000_000n, price: 28_000n };

  void it('four transactions, last phase as one', async () => {
    await run(await deploy({ ...DEFEND, strict: true }), FOUR, 'four');
  });

  void it('three transactions (defend and lock plan together)', async () => {
    await run(await deploy({ ...DEFEND, strict: true }), THREE, 'three');
  });

  void it('measures one ERC-7984 transfer of a computed amount, for the custody question', async () => {
    const [alice, bob] = await viem.getWalletClients();
    const token = await viem.deployContract('ProtoToken', ['pUSDC']);
    await token.write.mint([alice!.account.address, 1_000_000n]);
    await token.write.mint([bob!.account.address, 1n]);
    const input = await fhevm.helpers.encryptUint64({ value: 5n, contractAddress: token.address, userAddress: alice!.account.address });
    const hash = await token.write.confidentialTransfer([bob!.account.address, input.externalEuint64, input.inputProof]);
    const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
    console.log(`HCU one ERC-7984 transfer total=${globalHCU} depth=${maxHCUDepth}`);
  });

  void it('behaves as decided', async () => {
    const defend = await deploy(DEFEND);
    await run(defend, THREE);
    const a = await position(defend);
    const health = (Number(a.stock) * 280 * 0.7) / Number(a.debt);
    console.log('defend', a, `health=${health.toFixed(4)}`);
    assert.equal(a.action, 5);
    assert.ok(Math.abs(health - 1.7) < 0.001);

    const slice = await deploy({ debt: 20_000_000_000n, price: 36_000n });
    await run(slice, FOUR);
    assert.equal((await position(slice)).action, 4);
    await run(slice, FOUR);
    assert.equal((await position(slice)).action, 7); // unsafe, cooling down

    const lock = await deploy({ debt: 10_000_000_000n, price: 50_000n });
    await run(lock, THREE, 'lock-path');
    const c = await position(lock);
    console.log('lock', c);
    assert.equal(c.action, 1);
    assert.ok(c.stock >= 94_000_000n && c.stock < 94_000_100n);
  });
});
