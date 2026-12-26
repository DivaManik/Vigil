// G4: HCU of a prototype tick with the operation mix of spec 6.6/6.7 (local FHEVM cleartext mock).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseAbi } from 'viem';

// Local (chain 31337) addresses from @fhevm/solidity ZamaConfig.
const ACL = '0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D';
const EXECUTOR = '0xe3a9105a3a932253A70F126eb1E3b589C643dD24';

const hostAbi = parseAbi([
  'function owner() view returns (address)',
  'function getVersion() view returns (string)',
  'function getHCULimitAddress() view returns (address)',
  'function getMaxHCUPerTx() view returns (uint48)',
  'function getMaxHCUDepthPerTx() view returns (uint48)',
  'function setMaxHCUPerTx(uint48)',
  'function setMaxHCUDepthPerTx(uint48)',
  'error HCUTransactionLimitExceeded()',
  'error HCUTransactionDepthLimitExceeded()',
]);

const PHASES = ['tickAccrue', 'tickSplit', 'tickGuard', 'tickSell', 'tickLock'] as const;

void describe('G4 tick HCU', async () => {
  // prague: the default hardfork caps one transaction at 16,777,216 gas, below the unsplit tick.
  const connection = await network.create({ override: { hardfork: 'prague' } });
  const { fhevm, viem, provider, networkHelpers } = connection;
  const client = await viem.getPublicClient();
  const [wallet] = await viem.getWalletClients();

  const hcuLimit = await client.readContract({ address: EXECUTOR, abi: hostAbi, functionName: 'getHCULimitAddress' });
  const read = (functionName: 'getMaxHCUPerTx' | 'getMaxHCUDepthPerTx') =>
    client.readContract({ address: hcuLimit, abi: hostAbi, functionName });

  async function setLimits(perTx: number, depth: number) {
    const owner = await client.readContract({ address: ACL, abi: hostAbi, functionName: 'owner' });
    await provider.request({ method: 'hardhat_impersonateAccount', params: [owner] });
    await networkHelpers.setBalance(owner, 10n ** 20n);
    const asOwner = await viem.getWalletClient(owner);
    for (const [functionName, value] of [
      ['setMaxHCUPerTx', perTx],
      ['setMaxHCUDepthPerTx', depth],
    ] as const) {
      await asOwner.writeContract({ address: hcuLimit, abi: hostAbi, functionName, args: [value] });
    }
  }

  // 100 shares and $1,000 savings. Defend case: $20,000 debt and the price falls to $280, so all three
  // layers have work. Lock case: $10,000 debt and the price rises to $500.
  async function deploy(name: 'TickPrototype' | 'TickOptimized', debt = 20_000_000_000n, price = 28_000n) {
    const stockToken = await viem.deployContract('ProtoToken', ['pTSLAB']);
    const money = await viem.deployContract('ProtoToken', ['pUSDC']);
    const market = await viem.deployContract('ProtoMarket', [money.address]);
    // TickOptimized extends TickPrototype, so the base ABI plus its two extra calls covers both.
    const vault = await viem.deployContract(name as 'TickPrototype', [stockToken.address, money.address, market.address]);
    await stockToken.write.mint([vault.address, 100_000_000n]);
    await money.write.mint([vault.address, 1_000_000_000_000n]);
    await money.write.mint([market.address, 1_000_000_000_000n]);
    await vault.write.seed([100_000_000n, debt, 1_000_000_000n, 40_000_000_000n, 0]);
    await vault.write.setMarket([price, true, false]);
    await networkHelpers.time.increase(300);
    return vault;
  }

  const optimizedAt = (address: `0x${string}`) => viem.getContractAt('TickOptimized', address);

  async function measure(label: string, hash: `0x${string}`) {
    const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
    const receipt = await client.getTransactionReceipt({ hash });
    console.log(`HCU ${label.padEnd(18)} total=${globalHCU} depth=${maxHCUDepth} gas=${receipt.gasUsed}`);
    return { globalHCU, maxHCUDepth };
  }

  async function rejectedFor(label: string, call: () => Promise<unknown>, expected: string) {
    await assert.rejects(call(), (error: Error) => {
      const reason = /HCU[A-Za-z]*Exceeded/.exec(error.message)?.[0] ?? error.message;
      console.log(`${label} at real limits: ${reason}`);
      return reason === expected;
    });
  }

  async function position(vault: Awaited<ReturnType<typeof deploy>>) {
    const db = fhevm.cleartextDb;
    return {
      debt: await db.readUint64({ euint64: await vault.read.debt() }),
      stock: await db.readUint64({ euint64: await vault.read.stock() }),
      savings: await db.readUint64({ euint64: await vault.read.savingsShares() }),
      action: await db.readUint8({ euint8: await vault.read.lastAction() }),
    };
  }

  void it('runs the mock with the same HCULimit release and limits as BSC testnet', async () => {
    const version = await client.readContract({ address: hcuLimit, abi: hostAbi, functionName: 'getVersion' });
    const perTx = await read('getMaxHCUPerTx');
    const depth = await read('getMaxHCUDepthPerTx');
    console.log(`HCU limits (mock): ${version} perTx=${perTx} depth=${depth}`);
    assert.equal(version, 'HCULimit v0.5.0');
    assert.equal(perTx, 20_000_000);
    assert.equal(depth, 5_000_000);
  });

  void it('rejects the spec-literal tick, whole or split in three, at the real limits', async () => {
    const depthError = 'HCUTransactionDepthLimitExceeded';
    const vault = await deploy('TickPrototype');
    await rejectedFor('tickAll', () => vault.write.tickAll(), depthError);
    await rejectedFor('accrueAsWritten', () => vault.write.accrueAsWritten(), depthError);
    await measure('tickAccrue', await vault.write.tickAccrue());
    await measure('tickSplit', await vault.write.tickSplit());
    await rejectedFor('tickGuard', () => vault.write.tickGuard(), depthError);
  });

  void it('runs the rearranged tick in three transactions under the real limits (defend path)', async () => {
    const vault = await deploy('TickOptimized');
    const optimized = await optimizedAt(vault.address);
    const results = [
      await measure('tickAccrue', await optimized.write.tickAccrue()),
      await measure('tickGuardOpt', await optimized.write.tickGuardOpt()),
      await measure('tickExecuteOpt', await optimized.write.tickExecuteOpt()),
      await measure('tickSplit', await optimized.write.tickSplit()),
    ];
    for (const r of results) assert.ok(r.globalHCU <= 20_000_000 && r.maxHCUDepth <= 5_000_000);
    console.log(`HCU rearranged sum=${results.reduce((a, r) => a + r.globalHCU, 0)}`);

    const after = await position(vault);
    console.log('defend path result', after);
    // $1,000 from savings, then enough shares sold to get back near health 1.7.
    assert.equal(after.savings, 0n);
    assert.equal(after.action, 5);
    const health = (Number(after.stock) * 280 * 0.7) / Number(after.debt);
    assert.ok(health > 1.65 && health < 1.71, `health ${health}`);
  });

  void it('rearranged tick locks a gain (lock path)', async () => {
    const vault = await deploy('TickOptimized', 10_000_000_000n, 50_000n);
    const optimized = await optimizedAt(vault.address);
    await optimized.write.tickAccrue();
    await measure('tickGuardOpt(lock)', await optimized.write.tickGuardOpt());
    await measure('tickExecute(lock)', await optimized.write.tickExecuteOpt());
    const after = await position(vault);
    console.log('lock path result', after);
    // 30% of the $10,000 gain = $3,000 = 6 shares, sold 0.5% below oracle into savings.
    assert.equal(after.stock, 94_000_000n);
    assert.equal(after.action, 1);
    assert.equal(after.savings, 3_985_000_000n);
  });

  void it('measures the spec-literal tick with limits raised (measurement only, not a pass)', async () => {
    await setLimits(200_000_000, 100_000_000);
    await measure('tickAll', await (await deploy('TickPrototype')).write.tickAll());
    await measure('accrueAsWritten', await (await deploy('TickPrototype')).write.accrueAsWritten());
    const vault = await deploy('TickPrototype');
    for (const phase of PHASES) await measure(`literal ${phase}`, await vault.write[phase]());
  });
});
