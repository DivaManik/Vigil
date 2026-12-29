// G2/G3 simulation: the real BSC testnet token bytecode on a local fork. Nothing is sent to any network.
// The FHEVM side is the local cleartext mock, so wrap -> decrypt -> unwrap can be run end to end.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseAbi } from 'viem';

const RPC = 'https://bsc-testnet-rpc.publicnode.com';
const TSLAB = '0x10d63B1203E5A0719AbbE927C8BFc87135b2F129';
const USDC_MOCK = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const REGISTRY = '0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43';

const erc20 = parseAbi([
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function faucet(uint256)',
  'function mint(address,uint256)',
  'error MintAmountExceedsMax(uint256,uint256)',
]);
const officialAbi = parseAbi([
  'function underlying() view returns (address)',
  'function rate() view returns (uint256)',
  'function wrap(address,uint256) returns (bytes32)',
  'function confidentialBalanceOf(address) view returns (bytes32)',
  'function isConfidentialTokenValid(address) view returns (bool)',
]);

void describe('G2/G3 wrap on a BSC testnet fork', async () => {
  const block = Number(process.env.FORK_BLOCK ?? 0);
  const { fhevm, viem, networkHelpers } = await network.create({
    override: { chainId: 31337, forking: { url: RPC, ...(block ? { blockNumber: block } : {}) } },
  });
  const client = await viem.getPublicClient();
  console.log(`fork block ${await client.getBlockNumber()}`);
  const [user, other] = await viem.getWalletClients();
  const me = user!.account.address;

  const balanceOf = (token: `0x${string}`, who: `0x${string}`) =>
    client.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [who] });

  async function roundTrip(label: string, token: `0x${string}`, amount: bigint) {
    const wrapper = await viem.deployContract('GateWrapper', [token]);
    const [decimals, wrappedDecimals, rate] = [
      await client.readContract({ address: token, abi: erc20, functionName: 'decimals' }),
      await wrapper.read.decimals(),
      await wrapper.read.rate(),
    ];
    console.log(`${label}: decimals=${decimals} wrapper decimals=${wrappedDecimals} rate=${rate}`);

    const before = await balanceOf(token, me);
    await user!.writeContract({ address: token, abi: erc20, functionName: 'approve', args: [wrapper.address, amount] });
    await wrapper.write.wrap([me, amount]);
    // Permits start at wall clock - 3 s but are checked against the latest block, which lags on slow disks.
    // Each block is at least 1 s after the one before, so the chain can already be ahead of the wall clock.
    const now = Math.floor(Date.now() / 1000) + 1;
    if (now > (await networkHelpers.time.latest())) await networkHelpers.time.increaseTo(now);
    const wrapped = await fhevm.helpers.decryptUint64({
      euint64: await wrapper.read.confidentialBalanceOf([me]),
      contractAddress: wrapper.address,
      userAddress: me,
    });
    assert.equal(wrapped, amount / rate);
    assert.equal(before - (await balanceOf(token, me)), amount);

    // Unwrap half: burn, public-decrypt the burnt amount, finalize with the KMS proof.
    const half = wrapped / 2n;
    const input = await fhevm.helpers.encryptUint64({ value: half, contractAddress: wrapper.address, userAddress: me });
    await wrapper.write.unwrap([me, me, input.externalEuint64, input.inputProof]);
    const [event] = await wrapper.getEvents.UnwrapRequested();
    const requestId = event!.args.unwrapRequestId!;
    const revealed = await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: requestId });
    await wrapper.write.finalizeUnwrap([requestId, revealed.clearValue, revealed.checkSignaturesArgs.decryptionProof]);
    assert.equal(before - (await balanceOf(token, me)), amount - half * rate);
    console.log(`${label}: wrapped=${wrapped} unwrapped=${revealed.clearValue}`);
    return { decimals, rate };
  }

  void it('G2: any address can call the TSLAB faucet, and TSLAB wraps and unwraps', async () => {
    for (const caller of [user!, other!]) {
      const who = caller.account.address;
      const before = await balanceOf(TSLAB, who);
      await caller.writeContract({ address: TSLAB, abi: erc20, functionName: 'faucet', args: [100n * 10n ** 18n] });
      assert.equal((await balanceOf(TSLAB, who)) - before, 100n * 10n ** 18n);
    }
    const { decimals, rate } = await roundTrip('TSLAB', TSLAB, 10n * 10n ** 18n);
    assert.equal(decimals, 18);
    assert.equal(rate, 10n ** 12n);
  });

  void it('G3: USDCMock mints (capped per call) and wraps', async () => {
    const mint = (amount: bigint) =>
      user!.writeContract({ address: USDC_MOCK, abi: erc20, functionName: 'mint', args: [me, amount] });
    await mint(1_000_000n * 10n ** 6n);
    await assert.rejects(mint(1_000_000n * 10n ** 6n + 1n), /MintAmountExceedsMax/);
    const { decimals, rate } = await roundTrip('USDCMock', USDC_MOCK, 1_000n * 10n ** 6n);
    assert.equal(decimals, 6);
    assert.equal(rate, 1n);
  });

  void it('G3: the official cUSDCMock is registered and accepts a wrap (balance not decryptable on a fork)', async () => {
    const read = (functionName: 'underlying' | 'rate') =>
      client.readContract({ address: CUSDC_MOCK, abi: officialAbi, functionName });
    assert.equal(await read('underlying'), USDC_MOCK);
    assert.equal(await read('rate'), 1n);
    const valid = await client.readContract({
      address: REGISTRY,
      abi: officialAbi,
      functionName: 'isConfidentialTokenValid',
      args: [CUSDC_MOCK],
    });
    assert.equal(valid, true);

    const amount = 1_000n * 10n ** 6n;
    await user!.writeContract({ address: USDC_MOCK, abi: erc20, functionName: 'mint', args: [me, amount] });
    await user!.writeContract({ address: USDC_MOCK, abi: erc20, functionName: 'approve', args: [CUSDC_MOCK, amount] });
    const before = await balanceOf(USDC_MOCK, me);
    await user!.writeContract({ address: CUSDC_MOCK, abi: officialAbi, functionName: 'wrap', args: [me, amount] });
    assert.equal(before - (await balanceOf(USDC_MOCK, me)), amount);
    const handle = await client.readContract({
      address: CUSDC_MOCK,
      abi: officialAbi,
      functionName: 'confidentialBalanceOf',
      args: [me],
    });
    assert.notEqual(BigInt(handle), 0n);
    console.log(`cUSDCMock: underlying=USDCMock rate=1 registry valid=${valid}, wrap took ${amount} units, balance handle set`);
  });
});
