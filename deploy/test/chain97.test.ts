// deploy/testnet.ts as chain 97 on a fork, with the official cUSDCMock and no stand-in, up to the first
// step that needs Zama's relayer (the pool supply).
//   VIGIL_FORK=1 npx hardhat test nodejs deploy/test/chain97.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { deployVigil } from '../testnet-core.ts';
import { fork97Setup, NO_RELAYER } from './fork97.ts';

void describe('deployment as chain 97', { skip: process.env.VIGIL_FORK !== '1' }, () => {
  void it('deploys and connects everything and fills the ledger and the buyer', async () => {
    const env = await fork97Setup();
    await assert.rejects(deployVigil(env.context), new RegExp(NO_RELAYER));

    const { steps } = JSON.parse(readFileSync(env.context.journal, 'utf8'));
    for (const key of ['vault', 'ledger.setVault', 'marketMaker.setVault', 'ledger.fund', 'market.wrap', 'pool.wrap']) {
      assert.ok(steps[key]?.done, key);
    }
    assert.ok(Object.keys(steps).some((key) => key.startsWith('pool.operator:')));
    assert.equal(steps['pool.supply'], undefined);
  });
});
