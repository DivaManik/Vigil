// G1, local part only: counter add + user-decrypt on the FHEVM cleartext mock (chain 31337).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

void describe('G1 counter (local mock)', async () => {
  const { fhevm, viem, networkHelpers } = await network.create();
  const [alice, stranger] = await viem.getWalletClients();

  void it('adds an encrypted value and lets only the caller user-decrypt it', async () => {
    const counter = await viem.deployContract('GateCounter');
    for (const value of [5, 2]) {
      const input = await fhevm.helpers.encryptUint32({
        value,
        contractAddress: counter.address,
        userAddress: alice!.account.address,
      });
      await counter.write.increment([input.externalEuint32, input.inputProof]);
    }
    // Permits start at wall clock - 3 s but are checked against the latest block, which lags on slow disks.
    // Each block is at least 1 s after the one before, so the chain can already be ahead of the wall clock.
    const now = Math.floor(Date.now() / 1000) + 1;
    if (now > (await networkHelpers.time.latest())) await networkHelpers.time.increaseTo(now);
    const handle = await counter.read.getCount();
    const clear = await fhevm.helpers.decryptUint32({
      euint32: handle,
      contractAddress: counter.address,
      userAddress: alice!.account.address,
    });
    assert.equal(clear, 7);
    await assert.rejects(
      fhevm.helpers.decryptUint32({
        euint32: handle,
        contractAddress: counter.address,
        userAddress: stranger!.account.address,
      }),
    );
    console.log(`G1 local: decrypted=${clear}, stranger rejected`);
  });
});
