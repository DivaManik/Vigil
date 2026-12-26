// Shared setup for the token contract tests (local fhevm mock only).
import { network } from 'hardhat';

export const INDEX_ONE = 1_000_000_000n;
export const YEAR = 31_536_000;
export const SHARE_CAP = 10_000_000_000_000n; // $10M in micro-USD

type Handle = `0x${string}`;

export async function setup() {
  const { fhevm, viem, networkHelpers } = await network.create();
  const client = await viem.getPublicClient();
  const [wallet, other] = await viem.getWalletClients();
  const me = wallet.account.address;

  const usdc = await viem.deployContract('TestERC20', ['USDC', 6]);
  const tslab = await viem.deployContract('TestERC20', ['TSLAB', 18]);
  const money = await viem.deployContract('TestWrapper', [usdc.address]);
  const stock = await viem.deployContract('ConfidentialTSLAB', [tslab.address]);
  const vault = await viem.deployContract('VaultStandIn');
  await usdc.write.mint([me, 10n ** 18n]);
  await tslab.write.mint([me, 10n ** 30n]);
  await usdc.write.approve([money.address, 2n ** 255n]);
  await tslab.write.approve([stock.address, 2n ** 255n]);

  /** Gives `to` cUSDC (micro-USD). */
  const giveMoney = (to: Handle, amount: bigint) => money.write.wrap([to, amount]);
  /** Gives `to` cTSLAB (6 decimal units). */
  const giveStock = (to: Handle, units: bigint) => stock.write.wrap([to, units * 10n ** 12n]);

  const read = (handle: Handle) => fhevm.cleartextDb.readUint64({ euint64: handle });
  const moneyOf = async (who: Handle) => read((await money.read.confidentialBalanceOf([who])) as Handle);
  const stockOf = async (who: Handle) => read(await stock.read.confidentialBalanceOf([who]));

  async function cost(label: string, hash: Handle) {
    const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
    console.log(`HCU ${label.padEnd(34)} total=${globalHCU} depth=${maxHCUDepth}`);
    return { total: globalHCU, depth: maxHCUDepth };
  }

  /** Addresses that emitted an event in this transaction. */
  async function emitters(hash: Handle) {
    const receipt = await client.getTransactionReceipt({ hash });
    return receipt.logs.map((log) => log.address.toLowerCase());
  }

  return {
    fhevm,
    viem,
    networkHelpers,
    me,
    other: other.account,
    usdc,
    tslab,
    money,
    stock,
    vault,
    giveMoney,
    giveStock,
    read,
    moneyOf,
    stockOf,
    cost,
    emitters,
  };
}
