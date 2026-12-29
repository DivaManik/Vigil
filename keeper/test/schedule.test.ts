import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { completed, due, type Schedule, type Signals, type Watch } from '../src/schedule.ts';

const COOLDOWN = 1_800;
/** Follow-up times are rounded up by at most this. */
const ROUNDING = COOLDOWN / 6;
const rule: Schedule = { heartbeat: 21_600, cooldown: COOLDOWN, followUps: 15 };
const calm: Signals = {
  cents: 40_000n,
  valid: true,
  confirmed: true,
  possiblyStale: false,
  open: true,
  preClose: false,
  strict: false,
};
const with_ = (change: Partial<Signals>): Signals => ({ ...calm, ...change });

/** A watch whose first tick, at time 0, saw `signals`, with the follow-ups it asked for already dropped. */
const settled = (signals = calm): Watch => ({ ...completed(undefined, signals, 'new', 0, rule), left: 0, at: [] });

/** Ticks whenever due, under unchanging signals, and returns the times. */
function follow(watch: Watch, signals: Signals, until: number, step = 60) {
  const ticks: { at: number; reason: string }[] = [];
  let w = watch;
  for (let now = step; now <= until; now += step) {
    const reason = due(w, signals, 0, null, now, rule);
    if (!reason) continue;
    ticks.push({ at: now, reason });
    w = completed(w, signals, reason, now, rule);
  }
  return ticks;
}

describe('when a vault is ticked', () => {
  it('a vault never seen is ticked at once', () => {
    assert.equal(due(undefined, calm, 0, null, 0, rule), 'new');
  });

  it('nothing changed: nothing until the heartbeat', () => {
    const watch = settled();
    assert.equal(due(watch, calm, 0, null, 21_599, rule), null);
    assert.equal(due(watch, calm, 0, null, 21_600, rule), 'heartbeat');
  });

  it('a new price', () => {
    assert.equal(due(settled(), with_({ cents: 39_999n }), 0, null, 60, rule), 'price');
    assert.equal(due(settled(), with_({ cents: 40_001n }), 0, null, 60, rule), 'price');
  });

  for (const flag of ['valid', 'confirmed', 'possiblyStale'] as const) {
    it(`the price flag ${flag} changing`, () => {
      assert.equal(due(settled(), with_({ [flag]: !calm[flag] }), 0, null, 60, rule), 'price');
    });
  }

  for (const flag of ['open', 'preClose', 'strict'] as const) {
    it(`the session flag ${flag} changing`, () => {
      assert.equal(due(settled(), with_({ [flag]: !calm[flag] }), 0, null, 60, rule), 'session');
    });
  }

  it('the owner having acted', () => {
    assert.equal(due(settled(), calm, 0, 'owner', 60, rule), 'owner');
    assert.equal(due(settled(), calm, 0, 'choices', 60, rule), 'choices');
  });

  it('a vault opened while the keeper runs', () => {
    assert.equal(due(undefined, calm, 0, null, 0, rule, true), 'opened');
  });

  it('a plan left unfinished, at any step', () => {
    for (const phase of [1, 2, 3, 4]) assert.equal(due(settled(), calm, phase, null, 60, rule), 'pending');
  });
});

describe('follow-ups after a capped sale, which leaves no public trace', () => {
  const fallen = with_({ cents: 30_000n });
  const falls = () => completed(settled(), fallen, 'price', 100, rule);

  it('after a fall: fifteen more ticks, a cooldown apart, then quiet', () => {
    const ticks = follow(falls(), fallen, 15 * (COOLDOWN + 60) + 3_600);
    const followUps = ticks.filter((t) => t.reason === 'follow-up');
    assert.equal(followUps.length, 15);
    assert.ok(followUps[0]!.at >= 100 + COOLDOWN);
    for (let i = 1; i < followUps.length; i++) assert.ok(followUps[i]!.at - followUps[i - 1]!.at >= COOLDOWN);
  });

  for (const [name, signals, reason] of [
    ['the first tick after the keeper started', calm, 'new'],
    ['a change of choices', calm, 'choices'],
    ['the strict target starting', with_({ strict: true }), 'session'],
  ] as const) {
    it(`also after ${name}`, () => {
      const watch = completed(reason === 'new' ? undefined : settled(), signals, reason, 100, rule);
      assert.equal(watch.left, 15);
    });
  }

  it('not after a price rise, a heartbeat or a pre-close window alone', () => {
    // Borrow, deposit, repay and withdrawals cannot leave a vault below its guard, and a new vault is empty.
    assert.equal(completed(settled(), calm, 'owner', 100, rule).left, 0);
    assert.equal(completed(undefined, calm, 'opened', 100, rule).left, 0);
    assert.equal(completed(settled(), with_({ cents: 50_000n }), 'price', 100, rule).left, 0);
    assert.equal(completed(settled(), calm, 'heartbeat', 30_000, rule).left, 0);
    assert.equal(completed(settled(), with_({ preClose: true }), 'session', 100, rule).left, 0);
  });

  it('a rise does not end the follow-ups of an earlier fall', () => {
    const watch = completed(falls(), with_({ cents: 31_000n }), 'price', 200, rule);
    assert.equal(watch.left, 15);
    assert.equal(due(watch, with_({ cents: 31_000n }), 0, null, 100 + COOLDOWN + ROUNDING, rule), 'follow-up');
  });

  it('a follow-up that falls due together with another event still counts and goes on', () => {
    const risen = with_({ cents: 31_000n });
    const when = falls().at[0]!;
    const watch = completed(falls(), risen, 'price', when, rule);
    assert.equal(watch.left, 14);
    assert.equal(watch.at.length, 1);
    assert.ok(watch.at[0]! >= when + COOLDOWN, String(watch.at));
  });

  it('a later event never postpones a follow-up that was already due, and gets its own', () => {
    // A sale may have happened at 100 (first fall) or at 1600 (second): both are followed up.
    const again = with_({ cents: 29_000n });
    const watch = completed(falls(), again, 'price', 1_600, rule);
    const ticks = follow(watch, again, 1_600 + COOLDOWN + ROUNDING + 120, 10).map((t) => t.at);
    assert.ok(ticks[0]! >= 100 + COOLDOWN && ticks[0]! <= 100 + COOLDOWN + ROUNDING, String(ticks));
    assert.ok(
      ticks.some((at) => at >= 1_600 + COOLDOWN && at <= 1_600 + COOLDOWN + ROUNDING + 10),
      String(ticks),
    );
  });

  it('a price that moves every minute does not pile up follow-ups', () => {
    let watch = falls();
    for (let now = 160; now < 40_000; now += 60) {
      watch = completed(watch, with_({ cents: 30_000n - BigInt(now % 7) }), 'price', now, rule);
      assert.ok(watch.at.length <= 2, `${watch.at.length} waiting`);
    }
  });

  it('a sale that cannot happen is not followed up, and is once it can', () => {
    for (const blocked of [{ open: false }, { confirmed: false }, { valid: false }]) {
      const shut = completed(falls(), with_({ cents: 29_000n, ...blocked }), 'price', 200, rule);
      assert.deepEqual([shut.left, shut.at], [0, []]);
      const reopened = completed(shut, with_({ cents: 29_000n }), 'price', 5_000, rule);
      assert.equal(reopened.left, 15);
    }
  });
});

describe('follow-ups before a long close', () => {
  const few: Schedule = { ...rule, followUps: 3, longCloseFollowUps: 14 };

  it('are more when the strict target starts, so that capped sales can finish before the break', () => {
    const watch = completed(settled(), with_({ strict: true }), 'session', 60, few);
    assert.equal(watch.left, 14);
  });

  it('are the ordinary number at any other time, and without the setting', () => {
    assert.equal(completed(settled(), with_({ cents: 39_000n }), 'price', 60, few).left, 3);
    assert.equal(
      completed(settled(), with_({ strict: true }), 'session', 60, { ...few, longCloseFollowUps: undefined }).left,
      3,
    );
  });
});
