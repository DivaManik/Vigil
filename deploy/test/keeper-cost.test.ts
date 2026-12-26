// The tBNB estimate of the event-driven keeper: tick counts from its own schedule over a week. Offline.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { keeperTbnb, ticksPerDay } from '../../scripts/keeper-cost-core.ts';

const gas = { oneTickFiveTransactions: 20_000_000, ledgerAccrual: 500_000, lenderAccrual: 2_000_000 };

describe('keeper cost', () => {
  it('a price that never changes: heartbeats, session changes and the follow-ups they start', () => {
    const quiet = ticksPerDay({ priceEverySeconds: null, cooldown: 120 });
    assert.ok(quiet > 4 && quiet < 40, `${quiet}`);
  });

  it('more ticks the more often the price moves', () => {
    const [quiet, hourly, fast] = [null, 3_600, 300].map((p) => ticksPerDay({ priceEverySeconds: p, cooldown: 120 }));
    assert.ok(quiet! < hourly! && hourly! < fast!, `${quiet} ${hourly} ${fast}`);
  });

  it('prices the ticks, the accrual before each and a lender each heartbeat', () => {
    // 10 ticks a day, 20 days, one vault, 0.1 gwei: 200 x 20.5M + 80 x 2M gas.
    assert.equal(keeperTbnb({ gas, gasPriceWei: 100_000_000n, ticksPerVaultDay: 10, vaults: 1, days: 20 }), 0.426);
  });
});
