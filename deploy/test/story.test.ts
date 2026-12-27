// scripts/story.ts, the M-13 run, on a local fork of BSC testnet after deploy/testnet.ts. Nothing is sent
// to any network, and nothing is written to docs/evidence.
//   VIGIL_FORK=1 npx hardhat test nodejs deploy/test/story.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { runStory, type StoryContext } from '../../scripts/story.ts';
import { deployVigil } from '../testnet-core.ts';
import { forkSetup } from './fork.ts';

void describe('the evidence run on a testnet fork', { skip: process.env.VIGIL_FORK !== '1' }, () => {
  void it('plays every step, survives a failure inside a tick and sends nothing twice', async () => {
    const env = await forkSetup();
    await deployVigil(env.context());
    const config = await env.fhevm.getCoprocessorConfig(env.money.address);
    const context = (failAt?: string): StoryContext => ({
      publicClient: env.publicClient,
      account: env.account,
      fhe: env.fhe,
      journal: path.join(env.dir, 'story.json'),
      deployment: env.out,
      acl: config.ACLAddress as `0x${string}`,
      stranger: privateKeyToAccount(generatePrivateKey()),
      out: path.join(env.dir, 'testnet-run.json'),
      chainId: 31337,
      broadcast:
        failAt === undefined
          ? undefined
          : async (raw, key) => {
              await env.publicClient.sendRawTransaction({ serializedTransaction: raw });
              if (key === failAt) throw new Error('injected failure');
            },
    });

    // The node takes it and the reply is lost: the receipt is there, so the run goes on.
    // A crash before sending, in the middle of a tick, stops it.
    await assert.rejects(
      runStory({
        ...context(),
        broadcast: async (raw, key) => {
          if (key === 'sale.tickLockPlan#1') throw new Error('injected failure');
          await env.publicClient.sendRawTransaction({ serializedTransaction: raw });
        },
      }),
      /injected failure/,
    );
    const evidence = await runStory(context());

    assert.deepEqual(
      evidence.steps.filter((s) => !s.pass),
      [],
    );
    assert.deepEqual(
      evidence.steps.map((s) => s.id),
      [
        'wrap',
        'deposit',
        'borrow',
        'refused',
        'price-up',
        'price-down',
        'sale',
        'emergency',
        'repay',
        'withdraw-stock',
        'lend',
        'withdraw',
        'stranger',
      ],
    );
    for (const s of evidence.steps.slice(0, -1)) assert.ok(s.transactions.length > 0, s.id);
    // The price and five phases, one of them sent only by the second run.
    assert.equal(evidence.steps.find((s) => s.id === 'sale')!.transactions.length, 6);
    assert.equal(evidence.keeperFundEstimate.paidRuns, '4');
    assert.equal(evidence.keeperFundEstimate.remaining, '99920000');
    assert.equal(JSON.parse(readFileSync(context().out!, 'utf8')).passed, true);

    const before = await env.sent();
    await runStory(context());
    assert.equal(await env.sent(), before);
  });
});
