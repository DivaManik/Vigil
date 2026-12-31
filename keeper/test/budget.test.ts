import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { addSpend, maySpend, mayTest } from '../src/budget.ts';

const DAY = 86_400;

describe('the daily spending cap', () => {
  it('keeps the last quarter for the hours before a long close', () => {
    let spent = addSpend({ day: 0, wei: 0n }, 74n, 10);
    assert.equal(maySpend(spent, 100n, false, 10), true);
    spent = addSpend(spent, 1n, 20);
    assert.equal(maySpend(spent, 100n, false, 20), false);
    assert.equal(maySpend(spent, 100n, true, 20), true);
    spent = addSpend(spent, 25n, 30);
    assert.equal(maySpend(spent, 100n, true, 30), false);
  });

  it('starts again each UTC day', () => {
    const spent = addSpend({ day: 0, wei: 0n }, 200n, DAY - 1);
    assert.equal(maySpend(spent, 100n, false, DAY), true);
    assert.deepEqual(addSpend(spent, 5n, DAY), { day: 1, wei: 5n });
  });
});

describe('the budget of the test switches', () => {
  it('is apart from the one for the real price, both ways, and starts again each day', () => {
    let spent = addSpend({ day: 0, wei: 0n }, 500n, 10, true);
    assert.equal(mayTest(spent, 100n, 10), false);
    assert.equal(maySpend(spent, 100n, false, 10), true);
    spent = addSpend(spent, 80n, 20);
    assert.deepEqual(spent, { day: 0, wei: 80n, test: 500n });
    assert.equal(maySpend(spent, 100n, false, 20), false);
    assert.equal(mayTest(spent, 600n, 20), true);
    assert.equal(mayTest(spent, 100n, DAY), true);
  });
});
