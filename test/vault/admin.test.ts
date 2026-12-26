// Part 4: what the admin can and cannot do. Pause (T-32), Ownable2Step (M-12), demo mode off (T-23, M-05),
// no access to pool values (D23), no public decryption and no amounts in events.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';

import { encodeFunctionData } from 'viem';

import { SHARE, USD, connect, setup, type Env, type Hex } from './fixtures.js';
import { poolHandles, price, withSavings } from './scenarios.js';

const net = await connect();

void describe('pause (T-32, M-05 invariant 12)', () => {
  void it('stops new borrowing and new supply only', async () => {
    const env = await withSavings(net);
    await env.vault.write.pause();
    assert.equal(await env.vault.read.paused(), true);
    await env.reverts(env.call(env.alice, 'borrow', USD), 'ActionPaused');
    await env.reverts(env.call(env.bob, 'supply', USD), 'ActionPaused');
    await env.fund(env.carol);
    await env.open(env.carol);
    await env.call(env.carol, 'deposit', SHARE);
    await env.vault.write.setChoices(await env.choices(env.carol, { caution: 2 }), { account: env.carol.account });

    for (const [name, amount] of [
      ['repay', USD],
      ['withdrawStock', 1_000n],
      ['withdrawSavings', USD],
    ] as const) {
      await env.call(env.alice, name, amount);
      assert.equal(await env.moved(env.alice), amount, name);
    }
    await env.call(env.bob, 'withdrawSupply', USD);
    assert.equal(await env.moved(env.bob), USD);
    await price(env, 28_000n);
    await env.tick(env.alice);
    assert.equal((await env.view(env.alice)).action, 2);

    await env.vault.write.unpause();
    await env.call(env.bob, 'supply', USD);
    assert.equal(await env.moved(env.bob), USD);
  });
});

void describe('ownership (M-12)', () => {
  void it('lets only the owner pause, and hands over in two steps', async () => {
    const env = await setup(net);
    const as = (w: Env['alice']) => ({ account: w.account });
    await env.reverts(env.vault.write.pause(as(env.stranger)), 'OwnableUnauthorizedAccount');
    await env.reverts(env.vault.write.unpause(as(env.stranger)), 'OwnableUnauthorizedAccount');
    await env.vault.write.transferOwnership([env.carol.account.address]);
    await env.reverts(env.vault.write.pause(as(env.carol)), 'OwnableUnauthorizedAccount');
    await env.reverts(env.vault.write.acceptOwnership(as(env.stranger)), 'OwnableUnauthorizedAccount');
    await env.vault.write.acceptOwnership(as(env.carol));
    assert.equal((await env.vault.read.owner()).toLowerCase(), env.carol.account.address);
    await env.reverts(env.vault.write.pause(), 'OwnableUnauthorizedAccount');
    await env.vault.write.pause(as(env.carol));
  });

  // D37: no admin-changeable parameters; nothing to delay. The only admin power is the limited pause, under
  // Ownable2Step. A stranger tries every state-changing call: these are the ones that answer "not yours".
  // `renounceOwnership` comes with OpenZeppelin's Ownable: it only gives the pause up.
  void it('gates only pause, unpause and the ownership calls by account', async () => {
    const env = await setup(net);
    const dummy = (type: string) =>
      type === 'address' ? env.stranger.account.address : type === 'bytes' ? '0x' : `0x${'0'.repeat(64)}`;
    const gated: string[] = [];
    for (const item of env.vault.abi) {
      if (item.type !== 'function' || item.stateMutability === 'view') continue;
      const { name, inputs } = item as { name: string; inputs: readonly { type: string }[] };
      try {
        await env.publicClient.simulateContract({
          address: env.vault.address,
          abi: env.vault.abi,
          functionName: name as 'pause',
          args: inputs.map((i) => dummy(i.type)) as unknown as [],
          account: env.stranger.account,
        });
      } catch (e) {
        if ((e as Error).message.includes('OwnableUnauthorizedAccount')) gated.push(name);
      }
    }
    assert.deepEqual(gated.sort(), [
      'acceptOwnership', // the pending owner only
      'pause',
      'renounceOwnership',
      'transferOwnership',
      'unpause',
    ]);
  });

  // There is nothing for a timelock to delay: every rate, limit and address is fixed at deployment, and
  // there is no upgrade path. This list is every call that changes anything.
  void it('has no call that changes a constant, a rate or an address', async () => {
    const env = await setup(net);
    const writes = env.vault.abi
      .filter((x) => x.type === 'function' && x.stateMutability !== 'view')
      .map((x) => (x as { name: string }).name)
      .sort();
    assert.deepEqual(writes, [
      'acceptOwnership',
      'accrueLender',
      'borrow',
      'deposit',
      'openVault',
      'pause',
      'renounceOwnership',
      'repay',
      'seedKeeperFund',
      'setChoices',
      'supply',
      'tickAccrue',
      'tickDefend',
      'tickFinish',
      'tickLockPlan',
      'tickSell',
      'transferOwnership',
      'unpause',
      'withdrawSavings',
      'withdrawStock',
      'withdrawSupply',
    ]);
  });
});

void describe('privacy of the pool and of events (D23)', () => {
  void it('lets nobody decrypt a pool value, the admin included', async () => {
    const env = await withSavings(net);
    for (const [name, handle] of Object.entries(await poolHandles(env))) {
      if (BigInt(handle) === 0n) continue;
      for (const wallet of [env.admin, env.alice, env.bob, env.keeper]) {
        const now = Math.floor(Date.now() / 1000) + 1;
        if (now > (await env.networkHelpers.time.latest())) await env.networkHelpers.time.increaseTo(now);
        await assert.rejects(
          env.fhevm.helpers.decryptUint64({
            euint64: handle,
            contractAddress: env.vault.address,
            userAddress: wallet.account.address,
          }),
          `${name} is readable`,
        );
      }
    }
  });

  void it('never marks a value publicly decryptable', () => {
    const files = ['contracts/VigilVault.sol', ...readdirSync('contracts/vault').map((f) => `contracts/vault/${f}`)];
    for (const file of files) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), /makePubliclyDecryptable/, file);
    }
  });

  void it('puts no amount in any event', async () => {
    const env = await setup(net);
    const own = ['VaultOpened', 'ChoicesUpdated', 'Deposited', 'Borrowed', 'Repaid', 'Withdrawn'];
    for (const event of env.vault.abi.filter((x) => x.type === 'event')) {
      const inputs = event.inputs.map((i) => `${i.type} ${i.name}`);
      const allowed = event.name === 'Ticked' ? ['address user', 'uint64 timestamp'] : null;
      if (allowed) assert.deepEqual(inputs, allowed);
      else for (const input of inputs) assert.match(input, /^address /, `${event.name}: ${input}`);
    }
    assert.ok(own.every((name) => env.vault.abi.some((x) => x.type === 'event' && x.name === name)));
  });
});

void describe('demo mode off (T-23, M-05)', () => {
  void it('refuses every demo override and the demo seed', async () => {
    const { viem } = net;
    const oracle = await viem.deployContract('MockResilientOracle');
    await oracle.write.setPrice([400n * 10n ** 18n]);
    const asset = await viem.deployContract('MockToken', [18]);
    const calendar = await viem.deployContract('UsEquityCalendar', [1n, 4n, false]);
    const source = await viem.deployContract('VenusPriceSource', [
      oracle.address,
      asset.address,
      calendar.address,
      1_500n,
      600n,
      0n,
      false,
    ]);
    const env = await setup(net, { priceAt: source.address as Hex, calendarAt: calendar.address as Hex });
    assert.equal(await env.vault.read.demoMode(), false);
    await assert.rejects(source.write.setPriceOverride([7_000n]), /DemoDisabled/);
    await assert.rejects(source.write.endScenario(), /DemoDisabled/);
    await assert.rejects(calendar.write.forceSession([1]), /DemoDisabled/);
    await assert.rejects(calendar.write.endScenario(), /DemoDisabled/);
    await env.fund(env.carol);
    await env.reverts(env.call(env.carol, 'seedKeeperFund', USD), 'DemoOnly');
  });
});

void describe('views and deployment checks', () => {
  void it('answers every view, also as part of a transaction', async () => {
    const env = await withSavings(net);
    const user = env.alice.account.address;
    const today = BigInt(await env.networkHelpers.time.latest()) / 86_400n;
    const calls = env.vault.abi.filter((x) => x.type === 'function' && x.stateMutability === 'view') as {
      name: string;
      inputs: readonly { type: string; name: string }[];
    }[];
    assert.ok(calls.length >= 20, `${calls.length}`);
    for (const { name, inputs } of calls) {
      const args = inputs.map((i) => (i.type === 'address' ? user : i.name === 'day' ? today : 0n));
      // A mined call, so that the coverage report sees the view run.
      await env.admin.sendTransaction({
        to: env.vault.address,
        data: encodeFunctionData({ abi: env.vault.abi, functionName: name as 'paused', args: args as [] }),
      });
    }
    assert.equal(await env.vault.read.phaseOf([user]), 0);
    assert.equal(await env.vault.read.runCount([user]), 1n);
    assert.equal(await env.vault.read.lenderPaused(), false);
    assert.equal((await env.vault.read.stockToken()).toLowerCase(), env.stock.address.toLowerCase());
    assert.equal((await env.vault.read.moneyToken()).toLowerCase(), env.money.address.toLowerCase());
    assert.equal((await env.vault.read.ledger()).toLowerCase(), env.ledger.address.toLowerCase());
    assert.equal((await env.vault.read.marketMaker()).toLowerCase(), env.market.address.toLowerCase());
    assert.equal((await env.vault.read.calendar()).toLowerCase(), env.calendar.address.toLowerCase());
    assert.equal((await env.vault.read.pendingOwner()).toLowerCase(), `0x${'0'.repeat(40)}`);
  });

  void it('refuses a ledger whose share cap the arithmetic cannot hold', async () => {
    await assert.rejects(setup(net, { cap: 10n ** 18n + 1n, yieldFunding: 0n }), /BadParameter/);
  });
});
