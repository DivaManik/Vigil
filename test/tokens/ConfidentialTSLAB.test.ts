import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { setup } from './fixtures.js';

void describe('ConfidentialTSLAB', () => {
  void it('has 6 decimals and rate 1e12 over an 18 decimal underlying', async () => {
    const { stock, tslab } = await setup();
    assert.equal(await stock.read.decimals(), 6);
    assert.equal(await stock.read.rate(), 10n ** 12n);
    assert.equal(await stock.read.symbol(), 'cTSLAB');
    assert.equal(await stock.read.name(), 'Confidential TSLAB');
    assert.equal((await stock.read.underlying()).toLowerCase(), tslab.address.toLowerCase());
  });

  void it('wraps only whole units and leaves the dust with the sender', async () => {
    const { stock, tslab, me, stockOf, cost } = await setup();
    const before = (await tslab.read.balanceOf([me])) as bigint;
    const hash = await stock.write.wrap([me, 3n * 10n ** 18n + 999_999_999_999n]);
    await cost('cTSLAB.wrap', hash);
    assert.equal(await stockOf(me), 3_000_000n);
    assert.equal(before - ((await tslab.read.balanceOf([me])) as bigint), 3n * 10n ** 18n);
  });
});
