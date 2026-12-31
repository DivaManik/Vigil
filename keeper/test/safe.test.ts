import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MOST_SALES,
  newVault,
  note,
  safeChecked,
  safeDue,
  safePrice,
  salesNeeded,
  switchOver,
  windowBegan,
  YEAR,
  type Vault,
} from '../src/safe.ts';
import type { Signals } from '../src/schedule.ts';

const T = 1_800_000_000;
const rule = { routine: 259_200, cooldown: 120 };
const at = (cents: number, over: Partial<Signals> = {}): Signals => ({
  cents: BigInt(cents),
  valid: true,
  confirmed: true,
  possiblyStale: false,
  open: true,
  preClose: false,
  strict: false,
  ...over,
});
const price = (cents: number) => ({ low: cents, high: cents, known: true });

/** A vault that deposited and borrowed at $400. */
function borrower(): Vault {
  const v = newVault('known');
  note(v, 'deposit', price(40_000), T);
  note(v, 'borrow', price(40_000), T);
  return v;
}

/** The check that `safeDue` asks for, done. */
function check(v: Vault, s: Signals, now: number) {
  const reason = safeDue(v, s, 0, now, rule);
  if (reason) safeChecked(v, s, reason, now, rule);
  return reason;
}

describe('the safe price', () => {
  it('is 14/17 of the anchor, a little above it for the sample, and 19/20 before a long close', () => {
    const v = borrower();
    assert.equal(v.anchor, 40_400);
    assert.equal(Math.round(safePrice(v, false, T)), Math.round((40_400 * 14) / 17));
    assert.equal(Math.round(safePrice(v, true, T)), Math.round(40_400 * 0.95));
  });

  it('rises by the highest borrower rate times the age of the anchor', () => {
    const v = borrower();
    assert.equal(safePrice(v, false, T + YEAR / 10) / safePrice(v, false, T), 1.012);
  });

  it('never falls: not on a deposit, a repay, a refused borrow or a finished check', () => {
    const v = borrower();
    const before = safePrice(v, false, T);
    // Borrowed at 400, fallen to 340: then a tiny deposit, a repay, and a borrow that is refused in secret.
    check(v, at(34_000), T + 60);
    note(v, 'deposit', price(34_000), T + 120);
    note(v, 'repay', price(34_000), T + 180);
    note(v, 'borrow', price(34_000), T + 240);
    check(v, at(34_000), T + 300);
    assert.equal(v.anchor, 40_400);
    assert.ok(safePrice(v, false, T + 300) >= before);
    // $320 is below the safe price of 400, and is checked; an anchor of 340 would have let it pass down to $280.
    assert.equal(safeDue(v, at(32_000), 0, T + 360, rule), 'below');
  });

  it('a later, higher borrow raises it, and dates the margin from then', () => {
    const v = borrower();
    note(v, 'borrow', price(50_000), T + 1_000);
    assert.equal(v.anchor, 50_500);
    assert.equal(v.anchorAt, T + 1_000);
  });
});

describe('who is checked', () => {
  it('a vault that never borrowed is not', () => {
    const v = newVault('known');
    note(v, 'deposit', price(40_000), T);
    note(v, 'withdraw', price(40_000), T);
    assert.equal(safeDue(v, at(10_000), 0, T + 10 * 86_400, rule), null);
  });

  it('a vault above its safe price waits for the routine check, three days', () => {
    const v = borrower();
    assert.equal(safeDue(v, at(34_000), 0, T + 3_600, rule), null);
    assert.equal(safeDue(v, at(34_000), 0, T + 259_200, rule), 'routine');
  });

  it('below it, each new low is checked and capped sales are followed up, then nothing', () => {
    const v = borrower();
    let now = T + 60;
    assert.equal(check(v, at(30_000), now), 'below');
    assert.ok(v.left > 0 && v.left <= MOST_SALES);
    assert.equal(check(v, at(30_000), now + 60), null, 'within the cooldown');
    let followUps = 0;
    while (v.left > 0) {
      now += 120;
      assert.equal(check(v, at(30_000), now), 'follow-up');
      followUps++;
    }
    assert.ok(followUps <= MOST_SALES);
    assert.equal(check(v, at(30_000), now + 120), null);
    assert.equal(check(v, at(29_990), now + 180), 'below');
  });

  it('counts follow-ups from the worst health the public data allows', () => {
    const v = borrower();
    assert.equal(salesNeeded(v, 33_300, false, T), 0, 'no owner can be under the guard at the safe price');
    assert.equal(salesNeeded(v, 33_000, false, T), 1);
    assert.equal(salesNeeded(v, 24_000, false, T), 9);
    // Below 1.05 for every target, but a vault that owes less may still sell in capped steps, all the way.
    assert.equal(salesNeeded(v, 10_000, true, T), MOST_SALES);
  });

  it('after a change of choices: at once, and the safe price is above the anchor', () => {
    const v = borrower();
    note(v, 'choices', price(40_000), T + 60);
    assert.equal(safeDue(v, at(40_000), 0, T + 60, rule), 'forced');
    assert.equal(Math.round(safePrice(v, false, T)), Math.round((40_400 * 18) / 17));
  });

  it('after a savings withdrawal', () => {
    const v = borrower();
    note(v, 'savings', price(40_000), T + 60);
    assert.equal(safeDue(v, at(40_000), 0, T + 60, rule), 'forced');
  });

  it('on a rise of 10% above the lowest price a lock can be measured from, then each 2%', () => {
    const v = borrower();
    assert.equal(check(v, at(43_900), T + 60), null);
    assert.equal(check(v, at(44_000), T + 120), 'rise');
    // The check may have locked there: the anchor rises with it.
    assert.equal(v.anchor, 44_000);
    assert.equal(check(v, at(44_800), T + 180), null);
    assert.equal(check(v, at(44_900), T + 240), 'rise');
  });

  it('with an unknown history: any price, and the most follow-ups', () => {
    const v = newVault('unknown');
    assert.equal(safePrice(v, false, T), Infinity);
    check(v, at(40_000), T);
    // The check is itself the first of them.
    assert.equal(v.left, MOST_SALES - 1);
  });

  it('a window beginning and a sale becoming possible are public changes for every vault', () => {
    assert.ok(windowBegan(at(1), at(1, { preClose: true })));
    assert.ok(windowBegan(at(1), at(1, { strict: true })));
    assert.ok(windowBegan(at(1, { open: false }), at(1)));
    assert.ok(windowBegan(at(1, { confirmed: false }), at(1)));
    assert.ok(!windowBegan(at(1, { strict: true }), at(1)));
    assert.ok(!windowBegan(at(1), at(2)));
  });
});

/** Runs the follow-ups that are owed at this price. Returns when the last one was. */
function complete(v: Vault, s: Signals, now: number) {
  while (v.left > 0) assert.equal(check(v, s, (now += 120)), 'follow-up');
  return now;
}

describe('a market that is closed, for a vault that cannot hold savings', () => {
  const closed = (cents: number) => at(cents, { open: false, strict: true });

  it('is not checked: a tick could only book interest', () => {
    const v = borrower();
    assert.equal(check(v, closed(20_000), T + 60), null);
    assert.equal(check(v, at(20_000, { confirmed: false }), T + 120), null);
    assert.equal(check(v, closed(20_000), T + 10 * 86_400), null);
    assert.equal(check(v, at(20_000), T + 10 * 86_400 + 60), 'below');
  });

  it('keeps a forced check for when it can act', () => {
    const v = borrower();
    note(v, 'choices', price(40_000), T + 60);
    assert.equal(check(v, closed(40_000), T + 120), null);
    assert.equal(check(v, at(40_000), T + 180), 'forced');
  });

  it('is checked once some check could have locked a gain: savings repay while closed', () => {
    const v = borrower();
    assert.equal(check(v, at(44_000), T + 60), 'rise');
    assert.equal(v.savings, true);
    assert.equal(check(v, closed(20_000), T + 600), 'below');
  });

  it("or once another's tick could have locked one, or one that was not sampled", () => {
    for (const around of [price(44_000), { low: 40_000, high: 40_000, known: false }]) {
      const v = borrower();
      note(v, 'ticked', around, T + 60);
      assert.equal(v.savings, true);
    }
    const quiet = borrower();
    note(quiet, 'ticked', price(40_000), T + 60);
    assert.equal(quiet.savings, false);
  });
});

describe('after a complete run of checks', () => {
  /** Borrowed at $400, fallen to $300 and followed up to the end. */
  function followedUp() {
    const v = borrower();
    check(v, at(30_000), T + 60);
    const now = complete(v, at(30_000), T + 60);
    return { v, now };
  }

  it('the next fall is counted from there: a small one needs one check and no follow-up', () => {
    const { v, now } = followedUp();
    assert.equal(v.covered!.price, 30_300);
    assert.equal(salesNeeded(v, 29_900, false, now), 1);
    assert.equal(check(v, at(29_900), now + 600), 'below');
    assert.equal(v.left, 0);
  });

  it('a check within the cooldown of the last may sell nothing, so its sale is still owed', () => {
    const { v, now } = followedUp();
    assert.equal(check(v, at(29_900), now + 60), 'below');
    assert.equal(v.left, 1);
  });

  it('a borrow, a choice or a possible lock ends what it established', () => {
    for (const kind of ['borrow', 'withdraw', 'choices'] as const) {
      const { v, now } = followedUp();
      note(v, kind, price(30_000), now + 60);
      assert.equal(v.covered, null, kind);
    }
    const { v, now } = followedUp();
    note(v, 'ticked', price(45_000), now + 60);
    assert.equal(v.covered, null);
  });

  it('nothing is established under a test switch, or where nothing could be sold', () => {
    const v = borrower();
    safeChecked(v, at(30_000), 'below', T + 60, rule, at(33_000));
    while (v.left > 0) safeChecked(v, at(30_000), 'follow-up', T + 600, rule, at(33_000));
    assert.equal(v.covered, null);
  });
});

describe('while a test price or a forced session is on', () => {
  const real = at(40_000);
  const test = at(20_000);
  const due = (v: Vault, seen: Signals, now: number, actual: Signals) => safeDue(v, seen, 0, now, rule, actual);
  const day = 86_400;

  it('a vault whose owner acted within a day is checked on what it sees', () => {
    assert.equal(due(borrower(), test, T + day - 60, real), 'below');
  });

  it('another waits while the real price is above its safe price, whatever the switch shows', () => {
    const v = borrower();
    note(v, 'choices', price(40_000), T + 60);
    assert.equal(due(v, test, T + 2 * day, at(45_000)), null);
    assert.equal(due(v, at(40_000, { strict: true }), T + 2 * day, at(45_000)), null);
  });

  it('but a real fall reaches it, and it is looked at afresh when the switch ends', () => {
    const v = borrower();
    assert.equal(due(v, test, T + 2 * day, at(30_000)), 'below');
    safeChecked(v, test, 'below', T + 2 * day, rule, at(30_000));
    assert.equal(due(v, test, T + 2 * day + 60, at(30_000)), null);
    assert.equal(v.tested, true);
    switchOver(v);
    assert.equal(safeDue(v, at(30_000), 0, T + 2 * day + 600, rule), 'below');
  });
});
