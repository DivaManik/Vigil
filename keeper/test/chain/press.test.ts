// A press of the test price, through the real viem chain: whose vault is checked, and from which budget.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { network } from 'hardhat';
import { getAddress, type PublicClient, type WalletClient } from 'viem';
import type { Address, Chain } from '../../src/chain.ts';
import { newState, runCycle } from '../../src/cycle.ts';
import { viemChain } from '../../src/viem-chain.ts';

const options = {
  logRange: 5_000n,
  lendersPerCycle: 0,
  heartbeat: 21_600,
  followUps: 15,
  safe: { routine: 259_200, interval: 60 },
};

/** Two borrowers with vaults; then one wallet presses the test price down. Says who was ticked. */
async function press(presser: 'borrower' | 'stranger', lostTransaction = false) {
  const { viem, networkHelpers } = await network.create();
  const real = (await viem.getPublicClient()) as unknown as PublicClient;
  const client: PublicClient = lostTransaction
    ? { ...real, getTransaction: () => Promise.reject(new Error('transaction not found')) }
    : real;
  const [keeper, one, two, stranger] = await viem.getWalletClients();
  const ledger = await viem.deployContract('StubLedger');
  const vault = await viem.deployContract('StubVault', [ledger.address]);
  // As the events and the server's records spell them.
  const borrowers = [one!, two!].map((w) => getAddress(w.account.address));
  const state = newState(0n);
  const ticked = [] as { who: Address; test: boolean }[];
  const inner = viemChain(client, keeper as unknown as WalletClient, vault.address);
  const chain: Chain = {
    ...inner,
    tick: async (step, who) => {
      if (step === 'tickFinish') ticked.push({ who: getAddress(who), test: state.charging });
      return inner.tick(step, who);
    },
  };
  const cycle = async () => {
    await networkHelpers.time.increase(60);
    const result = await runCycle(chain, state, options, () => false);
    assert.deepEqual(result.errors, []);
  };
  await cycle();
  for (const who of borrowers) {
    await vault.write.open([who]);
    await vault.write.borrow([who]);
  }
  await cycle();
  assert.equal(state.records.size, 2);
  // Past the time an owner is given for a run of their own.
  await networkHelpers.time.increase(300);
  await cycle();
  assert.equal(ticked.length, 0);
  const by = presser === 'borrower' ? two! : stranger!;
  await vault.write.setTestPrice([20_000n], { account: by.account });
  await cycle();
  await networkHelpers.time.increase(300);
  await cycle();
  return { ticked, borrowers };
}

describe('a press of the test price on a local chain', () => {
  it('ticks the vault of the wallet that pressed, and only it, from the test budget', async () => {
    const { ticked, borrowers } = await press('borrower');
    assert.deepEqual(ticked, [{ who: borrowers[1], test: true }]);
  });

  it('ticks every owner who was just active when the node does not return the transaction', async () => {
    const { ticked, borrowers } = await press('borrower', true);
    assert.deepEqual(ticked.map((t) => t.who).sort(), [...borrowers].sort());
  });

  it('ticks nobody when the wallet that pressed has no vault', async () => {
    const { ticked } = await press('stranger');
    assert.equal(ticked.length, 0);
  });
});
