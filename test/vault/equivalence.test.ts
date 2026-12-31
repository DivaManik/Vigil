// T-24: the plaintext model in sim/ and the vault, driven by the same calls, agree to the exact unit on
// every position value, every moved amount and every action code. Local FHEVM cleartext mock only; the
// pool stays below 50% utilisation, so the borrower rate is 5% throughout.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as sim from '../../sim/src/vigil.ts';
import { PRICE, SHARE, USD, connect, setup } from './fixtures.js';
import { poolValues } from './scenarios.js';

const net = await connect();
const RULES: sim.Rules = { ...sim.DEFAULT_RULES, borrowAprBps: 500n };

type Owner =
  ['borrow' | 'repay' | 'withdrawSavings', number] | ['deposit' | 'withdrawStock', number] | ['caution', sim.Choice];
type Action =
  | Owner
  | ['price', bigint]
  | ['session', 'open' | 'closed' | 'strict' | 'closedStrict']
  | ['flags', 'good' | 'unconfirmed' | 'stale' | 'invalid']
  | ['wait', number]
  | ['tick']
  /** A tick with owner calls after the step of that number (1 to 4). */
  | ['tick', Record<number, Owner[]>];

interface Start {
  trigger?: sim.Choice;
  share?: sim.Choice;
  caution?: sim.Choice;
}

async function run(start: Start, actions: Action[]) {
  const env = await setup(net);
  const alice = env.alice.account.address;
  await env.lender(env.bob);
  await env.position(env.alice, start);

  const v = sim.openVault({ stock: 10n * SHARE, debt: 0n, priceCents: PRICE });
  Object.assign(v, { trigger: start.trigger ?? 1, share: start.share ?? 1, caution: start.caution ?? 0 });
  let code = 0;
  const now = async () => BigInt(await env.networkHelpers.time.latest());
  let accruedAt = await now();

  const market = { priceCents: PRICE, valid: true, confirmed: true, possiblyStale: false, open: true, strict: false };
  const seen = async (dt: bigint, reserve = 0n): Promise<sim.Market> => ({
    ...market,
    // The harness turns the pre-close window on with the strict target, and keeps one closing price.
    preClose: market.open && market.strict,
    closePriceCents: PRICE,
    now: await now(),
    dt,
    savingsIndex: await env.ledger.read.index(),
    reserve,
  });

  /** Seconds of interest the vault books in the call just made. */
  async function booked() {
    const at = await now();
    const dt = at - accruedAt;
    accruedAt = at;
    return dt;
  }
  async function accrue() {
    const dt = await booked();
    sim.startTick(v, await seen(dt), RULES);
    v.awaitingLayer1 = null;
  }

  async function compare(where: string) {
    const c = await env.view(env.alice);
    assert.deepEqual(
      [c.stock, c.debt, c.savings, c.anchor, c.lastSellAt, c.action],
      [v.stock, v.debt, v.savingsShares, v.anchorPriceCents, v.lastSellAt, code],
      `${where}: [stock, debt, savings, anchor, lastSellAt, code] vault against sim`,
    );
  }

  async function owner([name, value]: Owner, where: string) {
    if (name === 'caution') {
      await env.vault.write.setChoices(await env.choices(env.alice, { ...start, caution: value }), {
        account: env.alice.account,
      });
      await accrue();
      sim.setCaution(v, value);
      return;
    }
    const unit = name === 'deposit' || name === 'withdrawStock' ? SHARE / 1_000n : USD;
    const amount = BigInt(value) * unit; // shares are given in thousandths
    await env.call(env.alice, name, amount);
    await accrue();
    const m = await seen(0n);
    if (name === 'deposit') {
      sim.deposit(v, amount, m);
      assert.equal(await env.moved(env.alice), amount, `${where}: moved`);
      return;
    }
    const moved =
      name === 'borrow'
        ? sim.borrow(v, amount, m)
        : name === 'repay'
          ? sim.repay(v, amount)
          : name === 'withdrawStock'
            ? sim.withdrawStock(v, amount, m)
            : sim.withdrawSavings(v, amount, m);
    assert.equal(await env.moved(env.alice), moved, `${where}: moved`);
  }

  async function tick(between: Record<number, Owner[]>, where: string) {
    const calls = async (step: number) => {
      for (const call of between[step] ?? []) await owner(call, `${where} after step ${step}`);
    };
    await env.step('tickAccrue', env.alice);
    const first = await seen(await booked());
    if (!market.valid) {
      sim.tick(v, first, RULES);
      code = 0;
      return;
    }
    sim.startTick(v, first, RULES);
    await calls(1);
    await env.step('tickDefend', env.alice);
    const plan = sim.planTick(v, await seen(0n), RULES);
    await calls(2);
    await env.step('tickLockPlan', env.alice);
    await calls(3);
    await env.step('tickSell', env.alice);
    const sale = await seen(0n);
    await calls(4);
    const { reserveFund } = await poolValues(env);
    await env.step('tickFinish', env.alice);
    // The model records the code with the sale; calls made after it could change the vault's code, so the
    // scenarios make none after step 4 that would.
    code = sim.settleTick(v, plan, { ...sale, reserve: reserveFund }, RULES).code;
    assert.equal((await env.vault.read.phaseOf([alice])) as number, 0);
  }

  await compare('at the start');
  for (const [i, action] of actions.entries()) {
    const where = `action ${i} ${action[0]}`;
    switch (action[0]) {
      case 'price':
        await env.price.write.set([action[1]]);
        market.priceCents = action[1];
        break;
      case 'session': {
        market.open = action[1] === 'open' || action[1] === 'strict';
        market.strict = action[1] === 'strict' || action[1] === 'closedStrict';
        await env.calendar.write.set([market.open, market.strict, market.strict]);
        break;
      }
      case 'flags':
        market.valid = action[1] !== 'invalid';
        market.confirmed = action[1] !== 'unconfirmed';
        market.possiblyStale = action[1] === 'stale';
        await env.price.write.setFlags([market.valid, market.confirmed, market.possiblyStale]);
        break;
      case 'wait':
        await env.networkHelpers.time.increase(action[1]);
        break;
      case 'tick':
        await tick((action[1] ?? {}) as Record<number, Owner[]>, where);
        break;
      default:
        await owner(action as Owner, where);
    }
    await compare(where);
  }
}

const borrow: Action = ['borrow', 1_600];
const fall: Action = ['price', 28_000n];
const crash: Action = ['price', 20_000n];
const rise: Action = ['price', 50_000n];
const lock: Action[] = [['borrow', 1_500], rise, ['tick']];
const year = 365 * 86_400;

const SCENARIOS: [string, Start, Action[]][] = [
  ['a quiet vault over a year', {}, [borrow, ['wait', year], ['tick'], ['wait', year], ['tick']]],
  ['a lock at +25%', { share: 2 }, [...lock]],
  ['a lock at every trigger and share', { trigger: 0, share: 0 }, [rise, ['tick'], ['price', 61_234n], ['tick']]],
  [
    'a lock that debt leaves little room for',
    { trigger: 0, share: 2 },
    [['borrow', 1_640], ['price', 44_111n], ['tick']],
  ],
  ['no lock under the trigger', { trigger: 2 }, [['price', 51_999n], ['tick'], ['price', 52_000n], ['tick']]],
  ['savings repay after a fall', { share: 2 }, [...lock, fall, ['tick'], ['tick']]],
  [
    'the strict target, from savings',
    { share: 2 },
    [...lock, ['price', 34_000n], ['tick'], ['session', 'strict'], ['tick']],
  ],
  ['savings run out, then a sale', { share: 0 }, [...lock, ['price', 26_543n], ['tick']]],
  ['a capped sale, the cooldown, a second sale', {}, [borrow, fall, ['tick'], ['tick'], ['wait', 1_800], ['tick']]],
  ['an emergency sale', {}, [borrow, crash, ['tick']]],
  ['an emergency sale for a very careful owner', { caution: 2 }, [['borrow', 1_200], ['price', 17_777n], ['tick']]],
  ['a careful owner', { caution: 1 }, [['borrow', 1_400], ['price', 31_415n], ['tick'], ['tick']]],
  [
    'a fall while closed, then the open',
    {},
    [borrow, ['session', 'closed'], fall, ['tick'], ['session', 'open'], ['tick']],
  ],
  ['a closed strict target', {}, [borrow, ['session', 'closedStrict'], ['price', 34_000n], ['tick']]],
  ['an unconfirmed price', {}, [borrow, ['flags', 'unconfirmed'], crash, ['tick'], ['flags', 'good'], ['tick']]],
  ['a possibly stale price in an emergency', {}, [borrow, ['flags', 'stale'], crash, ['tick']]],
  ['an unusable price', {}, [borrow, ['flags', 'invalid'], ['wait', 3_600], ['tick'], ['flags', 'good'], ['tick']]],
  ['a sale of everything, and bad debt', {}, [borrow, ['wait', year], ['price', 9_000n], ['tick'], ['tick']]],
  ['a repayment before the sale', {}, [borrow, fall, ['tick', { 3: [['repay', 500]] }]]],
  [
    'small repayments between all steps',
    {},
    [borrow, fall, ['tick', { 1: [['repay', 1]], 2: [['repay', 1]], 3: [['repay', 1]] }]],
  ],
  ['a deposit that cancels a lock', { share: 2 }, [rise, ['tick', { 3: [['deposit', 1]] }], ['tick']]],
  [
    'a higher caution between the steps',
    {},
    [['borrow', 1_300], ['price', 30_000n], ['tick', { 2: [['caution', 2]] }], ['tick']],
  ],
  [
    'loans and withdrawals while closed, under and over the closing price',
    {},
    [
      ['session', 'closed'],
      ['price', 46_000n],
      ['borrow', 1_201],
      ['borrow', 1_200],
      ['withdrawStock', 1],
      ['price', 36_000n],
      ['repay', 200],
      ['borrow', 81],
      ['borrow', 80],
      ['withdrawStock', 1],
      ['repay', 2_000],
      ['withdrawStock', 1_000],
    ],
  ],
  [
    'loans and withdrawals in a pre-close window',
    { caution: 1 },
    [
      ['session', 'strict'],
      ['borrow', 1_201],
      ['borrow', 1_200],
      ['withdrawStock', 1],
      ['price', 44_000n],
      ['withdrawStock', 909],
      ['withdrawStock', 910],
      ['session', 'open'],
      ['borrow', 100],
    ],
  ],
  [
    'savings taken out while closed',
    { share: 2 },
    [
      ...lock,
      ['session', 'closed'],
      ['price', 34_000n],
      ['withdrawSavings', 100],
      ['price', 90_000n],
      ['withdrawSavings', 100],
      ['session', 'open'],
    ],
  ],
  [
    'owner calls with refusals',
    {},
    [
      ['borrow', 5_000],
      ['borrow', 1_000],
      ['withdrawStock', 6_000],
      ['withdrawStock', 2_000],
      ['deposit', 500],
      ['repay', 5_000],
      ['withdrawStock', 8_500],
    ],
  ],
  [
    'savings taken out, in part and in full',
    { share: 2 },
    [...lock, ['withdrawSavings', 100], ['repay', 2_000], ['withdrawSavings', 1_000]],
  ],
  [
    'a long story',
    { share: 2 },
    [
      ...lock,
      ['wait', 86_400],
      fall,
      ['tick'],
      rise,
      ['tick'],
      ['wait', 86_400],
      crash,
      ['tick'],
      ['price', 45_000n],
      ['deposit', 2_000],
      ['tick'],
    ],
  ],
];

void describe('the sim and the vault agree (T-24)', () => {
  assert.ok(SCENARIOS.length >= 20);
  for (const [name, start, actions] of SCENARIOS) {
    void it(name, { timeout: 300_000 }, () => run(start, actions));
  }
});
