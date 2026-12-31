// The HCU and gas of every vault function, each in its heaviest case found, against the limits read on BSC
// testnet (20M per transaction, 5M depth). Local mock costs, not measured on the live coprocessor.
// docs/hcu-costs.md is written from this output.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { HCU_LIMIT, SHARE, USD, connect, raiseLimits, setup, type Hex } from './fixtures.js';

const net = await connect(true);
const rows: { name: string; total: number; depth: number; gas: bigint }[] = [];

void describe('HCU and gas of every function', () => {
  void it('measures owner, lender, keeper and tick calls', async () => {
    const env = await setup(net, { demoMode: true });
    const { vault, alice, bob, keeper, price, calendar, networkHelpers } = env;
    await raiseLimits(net, vault.address);

    async function measure(name: string, hash: Promise<Hex>) {
      const h = await hash;
      const { globalHCU, maxHCUDepth } = await env.fhevm.computeTransactionHCU(h);
      const { gasUsed } = await env.publicClient.getTransactionReceipt({ hash: h });
      const seen = rows.find((r) => r.name === name);
      if (!seen) rows.push({ name, total: globalHCU, depth: maxHCUDepth, gas: gasUsed });
      else {
        seen.total = Math.max(seen.total, globalHCU);
        seen.depth = Math.max(seen.depth, maxHCUDepth);
        seen.gas = gasUsed > seen.gas ? gasUsed : seen.gas;
      }
    }
    const later = () => networkHelpers.time.increase(600);

    await env.fund(bob);
    await measure('supply (new lender)', env.call(bob, 'supply', 100_000n * USD));
    await later();
    await measure('supply', env.call(bob, 'supply', 1_000n * USD));
    await env.fund(alice);
    await measure('openVault', env.open(alice, { share: 2 }));
    await later();
    await measure(
      'setChoices',
      vault.write.setChoices(await env.choices(alice, { share: 2 }), { account: alice.account }),
    );
    await later();
    await measure('deposit', env.call(alice, 'deposit', 10n * SHARE));
    await later();
    await measure('borrow', env.call(alice, 'borrow', 1_500n * USD));
    await later();
    await measure('repay', env.call(alice, 'repay', 10n * USD));
    await later();
    await measure('withdrawStock', env.call(alice, 'withdrawStock', SHARE / 100n));
    await later();
    await measure('withdrawSupply', env.call(bob, 'withdrawSupply', 500n * USD));
    await later();
    await measure('accrueLender', env.step('accrueLender', bob));
    await later();
    await env.money.write.wrap([env.admin.account.address, 1_000n * USD]);
    await env.money.write.setOperator([vault.address, 2 ** 48 - 1]);
    await measure('seedKeeperFund', env.call(env.admin, 'seedKeeperFund', 100n * USD));

    async function tick(label: string) {
      await later();
      for (const step of env.STEPS) await measure(step, env.step(step, alice, keeper));
      console.log(`  after ${label}: action ${(await env.view(alice)).action}`);
    }
    // A profit lock fills the savings; then savings pay, then a sale, with and without the strict target.
    await price.write.set([52_000n]);
    await tick('a rise (lock)');
    await later();
    await measure('withdrawSavings', env.call(alice, 'withdrawSavings', USD));
    await price.write.set([30_000n]);
    await calendar.write.set([true, false, true]);
    await tick('a fall under the strict target');
    await price.write.set([22_000n]);
    await tick('a deeper fall');
    await price.write.set([10_000n]);
    await tick('a collapse (emergency sale)');
    await later();
    await measure('withdrawSavings', env.call(alice, 'withdrawSavings', USD));
    await calendar.write.set([false, false, false]);
    await tick('closed market');
    // The closed-market paths of the owner calls (D38).
    await price.write.set([40_000n]);
    await later();
    await measure('borrow (closed)', env.call(alice, 'borrow', USD));
    await later();
    await measure('withdrawStock (closed)', env.call(alice, 'withdrawStock', 1_000n));
    await later();
    await measure('withdrawSavings (closed)', env.call(alice, 'withdrawSavings', USD));

    console.log('HCU function                 total      margin   depth     margin   gas');
    for (const r of rows) {
      console.log(
        `HCU ${r.name.padEnd(22)} ${String(r.total).padStart(10)} ${(100 - (100 * r.total) / HCU_LIMIT.total).toFixed(1).padStart(8)}% ` +
          `${String(r.depth).padStart(9)} ${(100 - (100 * r.depth) / HCU_LIMIT.depth).toFixed(1).padStart(8)}% ${String(r.gas).padStart(9)}`,
      );
    }
    const over = rows.filter((r) => r.total > HCU_LIMIT.total || r.depth > HCU_LIMIT.depth);
    assert.deepEqual(
      over.map((r) => r.name),
      [],
      'over the real limits',
    );
  });
});
