// The event-driven keeper against the real vault on the local FHEVM mock: waiting between public changes
// misses no capped sale, price confirmation, expired plan or strict target. Time is the chain's own.
// Nothing is sent to any network.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { PublicClient, WalletClient } from 'viem';

import { newState, runCycle } from '../../keeper/src/cycle.ts';
import { viemChain } from '../../keeper/src/viem-chain.ts';
import { connect, setup, type Env, type Hex, type Net } from '../../test/vault/fixtures.js';

const options = { logRange: 5_000n, lendersPerCycle: 0, heartbeat: 21_600, followUps: 15 };
const go = () => false;

function keeperFor(net: Net, env: Env) {
  const chain = viemChain(
    env.publicClient as unknown as PublicClient,
    env.keeper as unknown as WalletClient,
    env.vault.address,
  );
  const state = newState(0n);
  /** Waits, then reads public data once, as the running keeper does. */
  return async (wait = 60) => {
    await net.networkHelpers.time.increase(wait);
    const result = await runCycle(chain, state, options, go);
    assert.deepEqual(result.errors, []);
    return result.reasons;
  };
}

const stockOf = async (env: Env) => (await env.view(env.alice)).stock;

describe('the event-driven keeper on the real vault', () => {
  it('follows capped sales to the end in the worst case, then stays quiet', async () => {
    const net = await connect();
    const env = await setup(net, { demoMode: true });
    await env.lender(env.bob);
    // Very careful, borrowed to the limit (target health 2.3).
    await env.position(env.alice, { caution: 2, debt: 1_215n });
    const poll = keeperFor(net, env);
    assert.deepEqual(await poll(), ['new']);

    // Health 1.06: the lowest at which sales are still capped at 5%.
    await env.price.write.set([18_400n]);
    const reasons: string[] = [];
    const sales: bigint[] = [];
    let stock = await stockOf(env);
    for (let i = 0; i < 120; i++) {
      const why = await poll(30);
      reasons.push(...why);
      if (why.length === 0) continue;
      const now = await stockOf(env);
      if (now < stock) sales.push(stock - now);
      stock = now;
    }
    assert.equal(reasons[0], 'price');
    // The fall came within a cooldown of the first tick, so two chains of follow-ups can run side by side.
    const followUps = reasons.filter((r) => r === 'follow-up').length;
    assert.ok(followUps >= 15 && followUps <= 30, `${followUps} follow-ups`);
    assert.ok(sales.length >= 12 && sales.length <= 15, `${sales.length} sales`);
    assert.deepEqual(await poll(600), []);

    // Nothing was left over: another tick, long after the cooldown, sells nothing.
    await net.networkHelpers.time.increase(600);
    await env.tick(env.alice);
    assert.equal(await stockOf(env), stock);
    const { debt } = await env.view(env.alice);
    // Sales stop once health is back at the Very careful guard of 1.8 (in thousandths).
    const health = (stock * 18_400n * 7n) / debt;
    assert.ok(health >= 1_800n, `health ${health}`);
    console.log(`      ${sales.length} capped sales, ${followUps} follow-ups, health ${health} / 1000 at the end`);
  });

  it('acts when a price jump is confirmed, though nothing else changes then', async () => {
    const net = await connect();
    const oracle = await net.viem.deployContract('MockResilientOracle');
    const asset = await net.viem.deployContract('MockToken', [18]);
    const calendar = await net.viem.deployContract('MockCalendar');
    await oracle.write.setPrice([400n * 10n ** 18n]);
    const source = await net.viem.deployContract('VenusPriceSource', [
      oracle.address,
      asset.address,
      calendar.address,
      1_500n,
      600n,
      0n,
      true,
    ]);
    const env = await setup(net, { priceAt: source.address as Hex });
    await env.lender(env.bob);
    await env.position(env.alice, { debt: 1_400n });
    const poll = keeperFor(net, env);
    assert.deepEqual(await poll(), ['new']);
    const before = await stockOf(env);

    await oracle.write.setPrice([250n * 10n ** 18n]);
    assert.deepEqual(await poll(), ['price']);
    assert.equal(await stockOf(env), before, 'an unconfirmed price sells nothing');
    assert.deepEqual(await poll(300), []);
    assert.deepEqual(await poll(300), ['price']);
    assert.ok((await stockOf(env)) < before, 'sold once confirmed');
  });

  it('restarts a plan that expired between two looks', async () => {
    const net = await connect();
    const env = await setup(net);
    await env.lender(env.bob);
    await env.position(env.alice, { debt: 1_400n });
    const poll = keeperFor(net, env);
    assert.deepEqual(await poll(), ['new']);
    await env.step('tickAccrue', env.alice);
    await env.step('tickDefend', env.alice);
    assert.deepEqual(await poll(121), ['pending']);
    assert.equal(await env.vault.read.phaseOf([env.alice.account.address]), 0);
    assert.equal(await env.vault.read.runCount([env.alice.account.address]), 2n);
  });

  it('sells to the stricter target when the long pre-close window starts', async () => {
    const net = await connect();
    const env = await setup(net);
    await env.lender(env.bob);
    await env.position(env.alice, { debt: 1_400n });
    const poll = keeperFor(net, env);
    assert.deepEqual(await poll(), ['new']);
    // Health 1.5: above the ordinary guard of 1.4, below the strict one of 1.6.
    await env.price.write.set([30_000n]);
    const before = await stockOf(env);
    assert.deepEqual(await poll(), ['price']);
    assert.equal(await stockOf(env), before);
    await env.calendar.write.set([true, true, true]);
    assert.deepEqual(await poll(), ['session']);
    assert.ok((await stockOf(env)) < before);
  });
});
