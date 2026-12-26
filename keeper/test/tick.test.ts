import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tickPosition } from '../src/tick.ts';
import { FakeVault, USER } from './fake.ts';

const ALL = ['tickAccrue', 'tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish'];
const go = () => false;

describe('one position', () => {
  it('runs the five steps in order', async () => {
    const vault = new FakeVault();
    assert.equal(await tickPosition(vault, USER, go), 'completed');
    assert.deepEqual(vault.calls, ALL);
  });

  for (let done = 1; done <= 4; done++) {
    it(`resumes after an interruption following step ${done}`, async () => {
      const vault = new FakeVault();
      assert.equal(await tickPosition(vault, USER, () => vault.calls.length >= done), 'stopped');
      vault.calls = [];
      assert.equal(await tickPosition(vault, USER, go), 'completed');
      // A leftover sale is finished first, then the position gets a fresh tick.
      assert.deepEqual(vault.calls, done === 4 ? ['tickFinish', ...ALL] : ALL.slice(done));
    });
  }

  for (let done = 1; done <= 3; done++) {
    it(`starts again when the plan expired after step ${done}`, async () => {
      const vault = new FakeVault();
      await tickPosition(vault, USER, () => vault.calls.length >= done);
      vault.calls = [];
      vault.stale = true;
      assert.equal(await tickPosition(vault, USER, go), 'completed');
      assert.deepEqual(vault.calls, ALL);
    });
  }

  it('stops after the accrual when the price is unusable', async () => {
    const vault = new FakeVault();
    vault.priceValid = false;
    assert.equal(await tickPosition(vault, USER, go), 'skipped');
    assert.deepEqual(vault.calls, ['tickAccrue']);
  });

  for (const step of ALL) {
    it(`carries on when another keeper sends ${step} first`, async () => {
      const vault = new FakeVault();
      vault.before = (call) => {
        if (call !== step) return;
        vault.before = null;
        vault.apply(call as Parameters<FakeVault['apply']>[0]);
      };
      assert.equal(await tickPosition(vault, USER, go), 'completed');
      assert.equal(vault.runs, 1n);
      assert.deepEqual(
        vault.calls,
        ALL.filter((s) => s !== step),
      );
    });
  }

  it('leaves the position alone once another keeper has completed it', async () => {
    const vault = new FakeVault();
    vault.before = (call) => {
      if (call !== 'tickDefend') return;
      vault.before = null;
      for (const s of ['tickDefend', 'tickLockPlan', 'tickSell', 'tickFinish'] as const) vault.apply(s);
    };
    assert.equal(await tickPosition(vault, USER, go), 'completed');
    assert.deepEqual(vault.calls, ['tickAccrue']);
  });

  it('reports a step that fails without anything having changed', async () => {
    const vault = new FakeVault();
    vault.broken = 'tickSell';
    await assert.rejects(tickPosition(vault, USER, go), /tickSell failed/);
    assert.deepEqual(vault.calls, ALL.slice(0, 3));
  });
});
