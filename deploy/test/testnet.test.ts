// deploy/testnet.ts on a local fork of BSC testnet: the real TSLAB, mock USDC and Venus oracle, the
// local FHEVM mock as chain 31337. The official cUSDCMock cannot run on that mock, so our own wrapper
// over the real mock USDC stands in for it here (deploy/test/chain97.test.ts uses the official one).
// Nothing is sent to any network.
//   VIGIL_FORK=1 npx hardhat test nodejs deploy/test/testnet.test.ts
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { fundingFor, runwayDays, SEEDS } from '../lib/seeds.ts';
import { deployVigil } from '../testnet-core.ts';
import { forkSetup } from './fork.ts';

void describe('seed arithmetic', () => {
  void it('funds the ledger to an index of 1.07, far past 22 January 2027', () => {
    assert.equal(fundingFor(SEEDS.capShares, SEEDS.ceilingRise), 700_000_000_000n);
    const days = runwayDays(SEEDS.ceilingRise);
    assert.ok(days > 717 && days < 718.5, String(days));
    const from = Date.UTC(2027, 0, 22);
    assert.ok(Date.UTC(2026, 11, 26) + days * 86_400_000 > from + 365 * 86_400_000);
  });
});

void describe('deployment on a testnet fork', { skip: process.env.VIGIL_FORK !== '1' }, () => {
  void it('deploys, connects, seeds and reads everything back', async () => {
    const env = await forkSetup();
    const result = await deployVigil(env.context());

    assert.deepEqual(
      result.checks.filter((c) => !c.pass),
      [],
    );
    for (const name of ['vault owner', 'ledger ceiling', 'lender balance of the pool seed', 'seeds taken in full']) {
      assert.ok(
        result.checks.some((c) => c.check === name),
        name,
      );
    }
    const written = JSON.parse(readFileSync(env.out, 'utf8'));
    assert.equal(written.chainId, 31337);
    assert.equal(written.vault, result.addresses.vault);
    assert.equal(written.rpcUrl, 'https://bsc-testnet-rpc.publicnode.com');
    assert.ok(written.deployBlock > 0);
    assert.equal(written.contracts.ledger, result.addresses.ledger);

    // A second run sends nothing.
    const before = await env.sent();
    const again = await deployVigil(env.context());
    assert.equal(await env.sent(), before);
    assert.equal(again.addresses.vault, result.addresses.vault);
  });

  // `forget` puts the journal in the state of a run that died after the node took that step and before
  // the receipt was written down.
  for (const [failAt, forget] of [
    ['vault', undefined],
    ['marketMaker.setVault', 'ledger.setVault'],
    ['keeper.seed', 'pool.supply'],
  ] as const) {
    void it(`resumes after failing at "${failAt}"${forget ? `, "${forget}" unrecorded` : ''}`, async () => {
      const env = await forkSetup();
      await assert.rejects(deployVigil(env.context(failAt)), /injected failure/);
      if (forget) {
        const file = env.context().journal;
        const journal = JSON.parse(readFileSync(file, 'utf8'));
        delete journal.steps[forget].done;
        writeFileSync(file, JSON.stringify(journal));
      }
      const result = await deployVigil(env.context());
      assert.deepEqual(
        result.checks.filter((c) => !c.pass),
        [],
      );
      assert.equal(await env.sent(), result.transactions);
    });
  }

  void it('deploys a price board, hands it to the writer and points the price source at it', async () => {
    const env = await forkSetup();
    const writer = '0x000000000000000000000000000000000000dEaD';
    const result = await deployVigil({ ...env.context(), board: { writer } });
    assert.deepEqual(
      result.checks.filter((c) => !c.pass),
      [],
    );
    for (const name of ['price oracle', 'board writer', 'board price is fresh']) {
      assert.ok(
        result.checks.some((c) => c.check === name),
        name,
      );
    }
    const written = JSON.parse(readFileSync(env.out, 'utf8'));
    assert.equal(written.priceBoard, result.addresses.priceBoard);
    assert.equal(written.priceSource, result.addresses.priceSource);
    assert.equal(written.contracts.priceBoard, result.addresses.priceBoard);

    // What the run cost on the fork; the FHE calls are priced by the local mock, not by the live contracts.
    const journal = JSON.parse(readFileSync(env.context().journal, 'utf8'));
    let gas = 0n;
    for (const [key, step] of Object.entries(journal.steps as Record<string, { done?: `0x${string}` }>)) {
      const used = (await env.context().publicClient.getTransactionReceipt({ hash: step.done! })).gasUsed;
      console.log(`gas ${key} ${used}`);
      gas += used;
    }
    console.log(`gas total ${gas} over ${result.transactions} transactions`);
  });

  void it('refuses every chain but 97 unless a test says otherwise', async () => {
    const env = await forkSetup();
    const context = env.context();
    await assert.rejects(deployVigil({ ...context, chainId: undefined }), /chain 97 only/);
    assert.equal(await env.sent(), 0);
  });
});
