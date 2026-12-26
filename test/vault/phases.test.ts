// Part 2: the five steps and what may happen between them. vault-spec 4.6 (D20, D25, D27, D35), views of
// 5.1, and the attacks: owner spam, two keepers, interruption after every step, changes between steps,
// reentrancy and unsolicited tokens.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { encodeFunctionData } from 'viem';

import { SHARE, USD, connect, setup, type Env, type Hex } from './fixtures.js';
import { checkInvariants, poolValues, price, setRunCount, setRuns, start, withSavings } from './scenarios.js';

const net = await connect();
const FIVE_PERCENT = 499_992n; // 5% of 10 shares, rounded down

type Step = Env['STEPS'][number];
const STEPS: readonly Step[] = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish'];

const phaseOf = (env: Env) => env.vault.read.phaseOf([env.alice.account.address]);

async function run(env: Env, steps: readonly Step[], by = env.keeper) {
  for (const name of steps) await env.step(name, env.alice, by);
}

/** Alice owes $1,600 and the price fell to `cents`: without savings, shares must be sold. */
async function unsafe(cents = 28_000n, o: Parameters<typeof start>[1] = {}) {
  const env = await start(net, { debt: 1_600n, yieldFunding: 0n, ...o });
  await price(env, cents);
  return env;
}

const owner = (env: Env) => ({ account: env.alice.account });

/** Every owner call, with amounts that change next to nothing. */
const SPAM = {
  repay: (env: Env) => env.call(env.alice, 'repay', 1n),
  deposit: (env: Env) => env.call(env.alice, 'deposit', 1n),
  borrow: (env: Env) => env.call(env.alice, 'borrow', 1n),
  withdrawStock: (env: Env) => env.call(env.alice, 'withdrawStock', 1n),
  withdrawSavings: (env: Env) => env.call(env.alice, 'withdrawSavings', 1n),
  choices: async (env: Env) => env.vault.write.setChoices(await env.choices(env.alice, {}), owner(env)),
};

void describe('owner calls between steps (D20)', () => {
  for (const [name, spam] of Object.entries(SPAM)) {
    void it(`${name} after every step, several times, does not stop the sale`, async () => {
      const env = await unsafe();
      for (const step of STEPS) {
        await env.step(step, env.alice);
        for (let i = 0; i < 3; ++i) await spam(env);
      }
      const v = await env.view(env.alice);
      const sold = 10n * SHARE - v.stock;
      assert.equal(v.action, 4);
      // 5% of the stock. The spam itself moved up to 15 millionths of a share in or out.
      assert.ok(sold >= FIVE_PERCENT - 20n && sold <= FIVE_PERCENT + 20n, `sold ${sold}`);
    });
  }

  void it('sells nothing when the owner made the vault safe before the sale', async () => {
    const env = await unsafe();
    await run(env, STEPS.slice(0, 3));
    await env.call(env.alice, 'repay', 500n * USD);
    await run(env, STEPS.slice(3));
    const v = await env.view(env.alice);
    assert.deepEqual([v.action, v.stock, v.lastSellAt], [0, 10n * SHARE, 0n]);
  });

  void it('never sells more than planned, however much more the owner takes on', async () => {
    const env = await unsafe(20_000n);
    await run(env, STEPS.slice(0, 3));
    await env.call(env.alice, 'deposit', 50n * SHARE);
    await env.call(env.alice, 'borrow', 100_000n * USD);
    assert.equal(await env.moved(env.alice), 0n);
    await run(env, STEPS.slice(3));
    const v = await env.view(env.alice);
    // The plan was for 10 shares held; 60 are held now and the debt fits.
    assert.ok(60n * SHARE - v.stock <= 6_700_000n, `sold ${60n * SHARE - v.stock}`);
  });

  void it('caps an emergency sale once the owner lifts health above 1.05', async () => {
    const env = await unsafe(20_000n); // health 0.875
    await run(env, STEPS.slice(0, 3));
    await env.call(env.alice, 'repay', 350n * USD); // health 1.12
    await run(env, STEPS.slice(3));
    const v = await env.view(env.alice);
    assert.deepEqual([v.action, v.stock], [4, 10n * SHARE - FIVE_PERCENT]);
  });

  void it('sells 0 and records code 7 when the lifted emergency is inside the cooldown', async () => {
    const env = await unsafe();
    await env.tick(env.alice); // a capped sale starts the cooldown
    const after = (await env.view(env.alice)).stock;
    await price(env, 18_000n);
    await run(env, STEPS.slice(0, 3));
    await env.call(env.alice, 'repay', 350n * USD);
    await run(env, STEPS.slice(3));
    const v = await env.view(env.alice);
    assert.deepEqual([v.action, v.stock], [7, after]);
  });

  for (const [name, spam] of Object.entries(SPAM)) {
    void it(`${name} cancels a pending lock`, async () => {
      const env = await start(net, { debt: 1_500n, share: 2, yieldFunding: 0n });
      await price(env, 50_000n);
      await run(env, STEPS.slice(0, 3));
      await spam(env);
      await run(env, STEPS.slice(3));
      const v = await env.view(env.alice);
      assert.equal(v.action, 0);
      assert.ok(10n * SHARE - v.stock <= 1n, `${v.stock}`);
    });
  }

  void it('cancels a pending lock when the price is lower at the sale', async () => {
    const env = await start(net, { debt: 1_500n, share: 2 });
    await price(env, 50_000n);
    await run(env, STEPS.slice(0, 3));
    await price(env, 49_999n);
    await run(env, STEPS.slice(3));
    const v = await env.view(env.alice);
    assert.deepEqual([v.action, v.stock], [0, 10n * SHARE]);
  });
});

void describe('keepers and interruptions', () => {
  async function finished(env: Env) {
    const v = await env.view(env.alice);
    return [v.stock, v.savings, v.action, v.anchor];
  }

  void it('gives the same result when a different keeper continues after any step', async () => {
    const straight = await unsafe();
    await straight.tick(straight.alice);
    const expected = await finished(straight);
    for (let cut = 1; cut < STEPS.length; ++cut) {
      const env = await unsafe();
      await run(env, STEPS.slice(0, cut), env.keeper);
      await run(env, STEPS.slice(cut), env.keeper2);
      assert.deepEqual(await finished(env), expected, `after ${cut}`);
    }
  });

  void it('lets no step run twice and no fresh plan restart', async () => {
    const env = await unsafe();
    for (let done = 1; done <= STEPS.length; ++done) {
      await env.step(STEPS[done - 1] as Step, env.alice);
      for (const [i, step] of STEPS.entries()) {
        const next = done % STEPS.length;
        if (i === next) continue;
        const error = step !== 'tickAccrue' ? 'TickOutOfOrder' : done === 4 ? 'TickOutOfOrder' : 'PlanStillFresh';
        await env.reverts(env.step(step, env.alice, env.keeper2), error);
      }
    }
  });

  void it('expires a plan after 121 s at any step before the sale, and sells nothing', async () => {
    for (let cut = 1; cut <= 3; ++cut) {
      const env = await unsafe();
      await run(env, STEPS.slice(0, cut));
      await env.networkHelpers.time.increase(121);
      assert.equal(await env.vault.read.planStale([env.alice.account.address]), true);
      await env.reverts(env.step(STEPS[cut] as Step, env.alice), 'PlanExpired');
      assert.equal((await env.view(env.alice)).stock, 10n * SHARE);
      await run(env, STEPS, env.keeper2);
      assert.equal((await env.view(env.alice)).stock, 10n * SHARE - FIVE_PERCENT, `after ${cut}`);
    }
  });

  void it('does not use savings twice when a plan restarts after layer 1', async () => {
    const env = await withSavings(net);
    await price(env, 28_000n);
    await run(env, ['tickAccrue', 'tickDefend']);
    const once = await env.view(env.alice);
    await env.networkHelpers.time.increase(121);
    await env.tick(env.alice);
    const v = await env.view(env.alice);
    assert.equal(v.action, 2, 'the code still tells that savings were used');
    assert.ok(once.savings - v.savings < USD / 100n, `${once.savings} -> ${v.savings}`);
  });
});

void describe('changes between steps (D25)', () => {
  type Change = [string, (env: Env) => Promise<unknown>, (env: Env) => Promise<unknown>];
  const nothing = () => Promise.resolve();
  const CHANGES: Change[] = [
    ['an unusable price', nothing, (e) => e.price.write.setFlags([false, false, false])],
    ['an unconfirmed price', nothing, (e) => e.price.write.setFlags([true, false, false])],
    [
      'a price confirmed again',
      (e) => e.price.write.setFlags([true, false, false]),
      (e) => e.price.write.setFlags([true, true, false]),
    ],
    ['a move of 201 bps up', nothing, (e) => price(e, 28_563n)],
    ['a move of 201 bps down', nothing, (e) => price(e, 27_437n)],
    ['the market closing', nothing, (e) => e.calendar.write.set([false, false, false])],
    [
      'the market opening',
      (e) => e.calendar.write.set([false, false, false]),
      (e) => e.calendar.write.set([true, false, false]),
    ],
    ['the strict target starting', nothing, (e) => e.calendar.write.set([true, true, true])],
    ['a possibly stale price', nothing, (e) => e.price.write.setFlags([true, true, true])],
  ];

  for (const [name, before, change] of CHANGES) {
    void it(`${name} expires the plan`, async () => {
      for (let cut = 1; cut <= 3; ++cut) {
        const env = await unsafe();
        await before(env);
        await run(env, STEPS.slice(0, cut));
        await change(env);
        await env.reverts(env.step(STEPS[cut] as Step, env.alice), 'PlanExpired');
        await env.step('tickAccrue', env.alice); // and anyone may start again
      }
    });
  }

  void it('allows a move of exactly 200 bps', async () => {
    for (const cents of [28_560n, 27_440n]) {
      const env = await unsafe();
      await run(env, STEPS.slice(0, 3));
      await price(env, cents);
      await run(env, STEPS.slice(3));
      assert.equal((await env.view(env.alice)).action, 4);
    }
  });
});

void describe('the last step can always run (phase 4)', () => {
  async function atPhase4(o: Parameters<typeof start>[1] = {}) {
    const env = await unsafe(28_000n, o);
    await run(env, STEPS.slice(0, 4));
    assert.equal(await phaseOf(env), 4);
    return env;
  }

  async function finishes(env: Env, by = env.keeper) {
    await env.reverts(env.step('tickAccrue', env.alice), 'TickOutOfOrder');
    await env.step('tickFinish', env.alice, by);
    assert.equal(await phaseOf(env), 0);
    assert.equal((await env.view(env.alice)).action, 4);
  }

  const CASES: [string, (env: Env) => Promise<unknown>][] = [
    ['with an unusable price', (e) => e.price.write.setFlags([false, false, false])],
    ['with a price of zero', (e) => price(e, 0n)],
    ['with a price above the limit', (e) => price(e, 2n ** 64n - 1n)],
    ['with the market closed', (e) => e.calendar.write.set([false, true, true])],
    ['while paused', (e) => e.vault.write.pause()],
    ['long after the plan expired', (e) => e.networkHelpers.time.increase(30 * 86_400)],
    ['past the daily limit', (e) => setRuns(e, net, e.keeper.account.address, 10_000n, 10_000n)],
  ];
  for (const [name, change] of CASES) {
    void it(name, async () => {
      const env = await atPhase4();
      await change(env);
      await finishes(env);
    });
  }

  void it('with a keeper fund, and pays whoever finishes', async () => {
    const env = await atPhase4({ demoMode: true });
    await env.fund(env.carol);
    await env.call(env.carol, 'seedKeeperFund', USD);
    await finishes(env, env.keeper2);
    assert.equal(await env.moneyOf(env.keeper2.account.address), 20_000n);
  });

  void it('when the keeper is a contract that can receive nothing', async () => {
    const env = await atPhase4({ demoMode: true });
    await env.fund(env.carol);
    await env.call(env.carol, 'seedKeeperFund', USD);
    const mute = await env.viem.deployContract('MuteKeeper');
    await mute.write.finish([env.vault.address, env.alice.account.address]);
    assert.equal(await phaseOf(env), 0);
    assert.equal(await env.moneyOf(mute.address), 20_000n);
  });

  void it('leaves every owner and lender call working meanwhile', async () => {
    const env = await atPhase4();
    for (const spam of Object.values(SPAM)) await spam(env);
    await env.call(env.bob, 'supply', USD);
    assert.equal(await env.moved(env.bob), USD);
    await env.call(env.bob, 'withdrawSupply', USD);
    assert.equal(await env.moved(env.bob), USD);
    await env.step('accrueLender', env.bob);
    await env.call(env.alice, 'repay', 10n * USD);
    assert.equal(await env.moved(env.alice), 10n * USD);
    assert.equal(await phaseOf(env), 4);
    await checkInvariants(env, [env.alice], [env.bob]);
  });
});

void describe('withdrawSavings during a tick (D27)', () => {
  const take = async (env: Env) => {
    await env.call(env.alice, 'withdrawSavings', USD);
    return env.moved(env.alice);
  };

  void it('gives 0 below the target and pays at it', async () => {
    const env = await withSavings(net);
    assert.equal(await take(env), USD);
    await price(env, 28_000n);
    assert.equal(await take(env), 0n);
  });

  void it('pays a debt-free owner on an unusable price, and nothing with a debt of 1', async () => {
    const env = await withSavings(net);
    await env.price.write.setFlags([false, false, false]);
    assert.equal(await take(env), 0n);
    await env.call(env.alice, 'repay', 10_000n * USD);
    assert.equal(await take(env), USD);
    await env.price.write.setFlags([true, true, false]);
    await env.call(env.alice, 'borrow', 1n);
    await env.price.write.setFlags([false, false, false]);
    assert.equal(await take(env), 0n);
  });

  void it('works while paused', async () => {
    const env = await withSavings(net);
    await env.vault.write.pause();
    assert.equal(await take(env), USD);
  });

  void it('gives 0 between accrual and layer 1, also at a lower caution', async () => {
    const env = await withSavings(net, { caution: 2 });
    await run(env, ['tickAccrue']);
    assert.equal(await env.vault.read.layer1Pending([env.alice.account.address]), true);
    assert.equal(await take(env), 0n);
    await env.vault.write.setChoices(await env.choices(env.alice, { caution: 0 }), owner(env));
    assert.equal(await take(env), 0n);
    await run(env, ['tickDefend']);
    assert.equal(await env.vault.read.layer1Pending([env.alice.account.address]), false);
    assert.equal(await take(env), USD);
  });

  void it('pays again once the plan expired', async () => {
    const env = await withSavings(net);
    await run(env, ['tickAccrue']);
    await env.networkHelpers.time.increase(121);
    assert.equal(await env.vault.read.layer1Pending([env.alice.account.address]), false);
    assert.equal(await take(env), USD);
  });
});

void describe('what an observer sees', () => {
  /** The events of every step, without their data: coprocessor operations, permissions, token calls. */
  async function trace(env: Env) {
    const out: string[] = [];
    for (const hash of await env.tick(env.alice)) {
      const receipt = await env.publicClient.getTransactionReceipt({ hash });
      out.push(receipt.logs.map((l) => `${l.address} ${l.topics[0]}`).join('\n'));
    }
    return out;
  }

  void it('the same calls, events and token calls whether or not anything happens', async () => {
    const results: string[][] = [];
    const codes: number[] = [];
    for (const debt of [500n, 1_600n]) {
      const env = await start(net, { debt, yieldFunding: 0n });
      await price(env, 28_000n);
      const t = await trace(env);
      // Addresses differ between deployments; name each by where it first appears.
      const names = new Map<string, number>();
      results.push(
        t.map((step) =>
          step.replace(/^0x[0-9a-fA-F]{40}/gm, (a) => {
            if (!names.has(a)) names.set(a, names.size);
            return `#${names.get(a)}`;
          }),
        ),
      );
      codes.push((await env.view(env.alice)).action);
    }
    assert.deepEqual(codes, [0, 4]);
    assert.deepEqual(results[0], results[1]);
  });
});

void describe('views (vault-spec 5.1)', () => {
  const decrypt = async (env: Env, handle: Hex, wallet: Env['alice']) => {
    const now = Math.floor(Date.now() / 1000) + 1;
    if (now > (await env.networkHelpers.time.latest())) await env.networkHelpers.time.increaseTo(now);
    return env.fhevm.helpers.decryptUint8({
      euint8: handle,
      contractAddress: env.vault.address,
      userAddress: wallet.account.address,
    });
  };

  void it('keeps each history entry for its owner, newest first, and overwrites the oldest', async () => {
    const env = await unsafe();
    const alice = env.alice.account.address;
    await env.tick(env.alice);
    const [, first] = await env.vault.read.historyAt([alice, 0n]);
    assert.equal(await decrypt(env, first, env.alice), 4);
    await assert.rejects(decrypt(env, first, env.stranger));
    await env.reverts(env.vault.read.historyAt([alice, 1n]), 'BadParameter');

    await setRunCount(env, net, alice, 288n);
    await env.tick(env.alice); // run 289 writes over the first entry
    assert.equal(await env.vault.read.runCount([alice]), 289n);
    const [, newest] = await env.vault.read.historyAt([alice, 0n]);
    assert.equal(await env.read8(newest), 7);
    await env.reverts(env.vault.read.historyAt([alice, 288n]), 'BadParameter');
    const [at] = await env.vault.read.historyAt([alice, 287n]);
    assert.equal(at, 0n); // the slot after the oldest was never written in this test
  });

  void it('shows the phase and plan times, and no pool handle to anyone', async () => {
    const env = await unsafe();
    const alice = env.alice.account.address;
    await env.step('tickAccrue', env.alice);
    assert.equal(await env.vault.read.planStartedAt([alice]), BigInt(await env.networkHelpers.time.latest()));
    assert.equal(await env.vault.read.planStale([alice]), false);
    await run(env, STEPS.slice(1, 4));
    await env.networkHelpers.time.increase(121);
    assert.equal(await env.vault.read.planStale([alice]), false);
    const pool = await poolValues(env);
    assert.ok(pool.totalDebt > 0n);
  });
});

void describe('attacks', () => {
  void it('a price source that calls back into the vault is stopped by the guard', async () => {
    const env = await setup(net, { priceContract: 'ReentrantPrice' });
    const source = await env.viem.getContractAt('ReentrantPrice', await env.vault.read.priceSource());
    await env.lender(env.bob);
    await env.position(env.alice);
    const payload = env.vault.abi;
    for (const functionName of ['tickAccrue', 'tickFinish', 'accrueLender'] as const) {
      await source.write.arm([
        env.vault.address,
        encodeFunctionData({ abi: payload, functionName, args: [env.alice.account.address] }),
      ]);
      await env.reverts(env.step('tickAccrue', env.alice), 'ReentrancyGuardReentrantCall');
      await env.reverts(env.call(env.alice, 'borrow', USD), 'ReentrancyGuardReentrantCall');
      await env.reverts(env.call(env.alice, 'deposit', SHARE), 'ReentrancyGuardReentrantCall');
      await env.reverts(env.call(env.alice, 'withdrawStock', SHARE), 'ReentrancyGuardReentrantCall');
      await env.reverts(env.call(env.alice, 'withdrawSavings', USD), 'ReentrancyGuardReentrantCall');
    }
  });

  void it('tokens sent to the vault unasked change no position and no pool value', async () => {
    const env = await unsafe();
    await env.fund(env.stranger);
    const before = [await env.view(env.alice), await poolValues(env)];
    for (const [token, amount] of [
      [env.stock, 5n * SHARE],
      [env.money, 5_000n * USD],
    ] as const) {
      const input = await env.fhevm.helpers.encryptUint64({
        value: amount,
        contractAddress: token.address,
        userAddress: env.stranger.account.address,
      });
      // Both are ERC-7984 wrappers; viem cannot call the union of their types.
      await (token as typeof env.stock).write.confidentialTransfer(
        [env.vault.address, input.externalEuint64, input.inputProof],
        {
          account: env.stranger.account,
        },
      );
    }
    assert.deepEqual([await env.view(env.alice), await poolValues(env)], before);
    await env.tick(env.alice);
    assert.equal((await env.view(env.alice)).stock, 10n * SHARE - FIVE_PERCENT);
  });

  void it('tick calls for an address with no vault do nothing', async () => {
    const env = await setup(net);
    const user = env.stranger.account.address;
    await env.reverts(env.vault.write.tickAccrue([user]), 'VaultNotOpen');
    for (const name of ['tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish'] as const) {
      await env.reverts(env.vault.write[name]([user]), 'TickOutOfOrder');
    }
  });
});
