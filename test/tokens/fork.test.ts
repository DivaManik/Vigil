// Local fork of BSC testnet: wraps the real TSLAB and reads the official cUSDCMock. Nothing is sent
// to testnet. No confidential transfer of the official token is tried: its FHE setup is the chain 97
// one, which the local mock does not provide.
// Run with VIGIL_FORK=1.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseAbi } from 'viem';

const RPC = 'https://bsc-testnet-rpc.publicnode.com';
const TSLAB = '0x10d63B1203E5A0719AbbE927C8BFc87135b2F129';
const CUSDC = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const abi = parseAbi([
  'function decimals() view returns (uint8)',
  'function faucet(uint256)',
  'function approve(address,uint256) returns (bool)',
  'function rate() view returns (uint256)',
]);

void describe('token contracts on a BSC testnet fork', { skip: process.env.VIGIL_FORK !== '1' }, () => {
  void it('wraps the real TSLAB and reads the official cUSDCMock', async () => {
    const { fhevm, viem } = await network.create({ override: { chainId: 31337, forking: { url: RPC } } });
    const client = await viem.getPublicClient();
    const [wallet] = await viem.getWalletClients();
    const me = wallet.account.address;
    const send = async (address: `0x${string}`, functionName: string, args: readonly unknown[]) => {
      const hash = await wallet.writeContract({ address, abi, functionName, args } as never);
      await client.waitForTransactionReceipt({ hash });
    };
    const view = <T>(address: `0x${string}`, functionName: 'decimals' | 'rate') =>
      client.readContract({ address, abi, functionName }) as Promise<T>;

    assert.equal(await view<number>(TSLAB, 'decimals'), 18);
    const stock = await viem.deployContract('ConfidentialTSLAB', [TSLAB]);
    assert.equal(await stock.read.decimals(), 6);
    assert.equal(await stock.read.rate(), 10n ** 12n);
    const moneyDecimals = await view<number>(CUSDC, 'decimals');
    const moneyRate = await view<bigint>(CUSDC, 'rate');
    console.log(`cTSLAB decimals=6 rate=1e12; cUSDCMock decimals=${moneyDecimals} rate=${moneyRate}`);
    assert.equal(moneyDecimals, 6);
    assert.equal(moneyRate, 1n);

    await send(TSLAB, 'faucet', [10n * 10n ** 18n]);
    await send(TSLAB, 'approve', [stock.address, 10n * 10n ** 18n]);
    await stock.write.wrap([me, 10n * 10n ** 18n]);
    const balance = await stock.read.confidentialBalanceOf([me]);
    assert.equal(await fhevm.cleartextDb.readUint64({ euint64: balance }), 10_000_000n);
  });
});
