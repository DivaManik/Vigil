// Proofs for docs/security-review.md (internal review, not an audit). Each test states the safe behaviour.
// A test marked `todo` is a finding that was not fixed: it fails, the failure is printed, and `npm test` stays green.
// The unmarked tests are findings that were fixed; they guard the fix. Local FHEVM cleartext mock only.
// Run with `npx hardhat test <this file>`: `hardhat test nodejs` (3.25) exits 1 on a failing `todo` test.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { USD, connect, setup, type Env, type Hex } from '../vault/fixtures.js';

const net = await connect();

async function decryptAs(env: Env, handle: Hex, wallet: Env['alice']) {
  // Permits are checked against the latest block, which can lag the wall clock.
  const now = Math.floor(Date.now() / 1000) + 1;
  if (now > (await env.networkHelpers.time.latest())) await env.networkHelpers.time.increaseTo(now);
  return env.fhevm.helpers.decryptUint64({
    euint64: handle,
    contractAddress: env.vault.address,
    userAddress: wallet.account.address,
  });
}

const CAP = 30_000n * USD; // a low share cap, so that a test can reach it

/** Bob lends $10,000 and Alice borrows $8,000 of it. */
async function capped() {
  const env = await setup(net, { cap: CAP });
  await env.lender(env.bob, 10_000n * USD);
  await env.position(env.alice, { shares: 100n, debt: 8_000n });
  await env.fund(env.dave, { money: 40_000n * USD });
  return env;
}

/** Alice repays everything, then Bob asks for his whole deposit. */
async function repayThenLenderLeaves(env: Env, beforeBobLeaves: () => Promise<unknown> = async () => {}) {
  await env.call(env.alice, 'repay', 9_000n * USD);
  assert.equal((await env.view(env.alice)).debt, 0n, 'the debt is cleared');
  await beforeBobLeaves();
  await env.call(env.bob, 'withdrawSupply', 10_000n * USD);
  // $1 of room for the rounding of F-4.
  const paid = await env.moved(env.bob);
  if (paid === 0n) assert.fail('the lender could not withdraw');
  assert.ok(paid >= 9_999n * USD, `the lender got ${paid} of ${10_000n * USD}`);
}

void describe('security review', () => {
  void it('F-1: deposits up to the share cap do not stop a lender being repaid', async () => {
    const env = await capped();
    // Dave supplies as much as the vault accepts, in halving steps.
    let filled = 0n;
    for (let step = 16_384n * USD; step >= 16n * USD; step /= 2n) {
      await env.call(env.dave, 'supply', step);
      filled += await env.moved(env.dave);
    }
    assert.ok(filled > 0n, 'something was accepted');
    await repayThenLenderLeaves(env, () => env.call(env.dave, 'withdrawSupply', filled));
  });

  void it('F-2: calls by a stranger do not take away a lender interest', async () => {
    const env = await setup(net);
    const { carol, dave, stranger } = env;
    await env.lender(carol, 900n * USD);
    await env.lender(dave, 900n * USD);
    for (let i = 0; i < 40; i++) {
      await env.networkHelpers.time.increaseTo((await env.networkHelpers.time.latest()) + 1);
      await env.step('accrueLender', carol, stranger);
    }
    await env.step('accrueLender', carol, stranger);
    await env.step('accrueLender', dave, stranger);
    const balance = async (w: Env['alice']) => env.read(await env.vault.read.lenderOf([w.account.address]));
    const [poked, left] = [await balance(carol), await balance(dave)];
    assert.ok(left > 900n * USD, `the untouched lender earned interest: ${left}`);
    // One unit of rounding either way is fine; a large part of the interest is not.
    assert.ok(poked + 2n >= left, `poked lender has ${poked}, untouched lender has ${left}`);
  });

  void it(
    'F-3: an address with no money in the vault cannot read the rate tier',
    { todo: 'F-3 accepted and disclosed (D36)' },
    async () => {
      const env = await setup(net);
      const { alice, bob, stranger } = env;
      await env.lender(bob);
      await env.position(alice, { shares: 100n, debt: 1_000n });
      await env.open(stranger); // an empty vault: gas only
      const [borrowApr] = await env.vault.read.currentRates();
      await assert.rejects(decryptAs(env, borrowApr, stranger));
    },
  );

  void it(
    'F-4: the only lender can withdraw the whole deposit at once',
    { todo: 'F-4 accepted (rounding, D33)' },
    async () => {
      const env = await setup(net);
      await env.lender(env.bob, 10_000n * USD);
      await env.call(env.bob, 'withdrawSupply', 10_000n * USD);
      assert.equal(await env.moved(env.bob), 10_000n * USD);
    },
  );

  void it('F-5: a pause does not outlive the owner', async () => {
    const env = await setup(net);
    await env.lender(env.bob);
    await env.vault.write.pause();
    await assert.rejects(env.vault.write.renounceOwnership());
  });
});
