// The afternoon of 29 December 2026, when the keeper spent 0.0128 tBNB in twenty minutes at an unchanged price.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { today } from '../sim/today.ts';

describe('the day the keeper spent without need', () => {
  it('spent like the log with no price at an owner action', async () => {
    const run = await today({ before: true, until: '16:50:00' });
    const checks = run.steps.filter((s) => s.step === 'tickFinish').length;
    // The log has 13 vault runs in those minutes.
    assert.ok(checks >= 10, String(checks));
    assert.ok(run.tbnb > 0.01, String(run.tbnb));
  });

  it('sends nothing all day with it: not for a borrow, a repayment, a withdrawal or a restart', async () => {
    const run = await today();
    assert.deepEqual(run.steps, []);
  });
});
