// scripts/safety.ts and scripts/jump.ts on a local fork of BSC testnet. Nothing is sent to any network.
//   VIGIL_FORK=1 npx hardhat test nodejs deploy/test/safety.test.ts
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { runJump } from '../../scripts/jump.ts';
import { runSafety } from '../../scripts/safety.ts';
import { runStory } from '../../scripts/story.ts';
import { deployVigil } from '../testnet-core.ts';
import { forkSetup } from './fork.ts';

void describe('the safety checks on a testnet fork', { skip: process.env.VIGIL_FORK !== '1' }, () => {
  void it('pauses, takes savings back and unpauses on the position the story left', async () => {
    const env = await forkSetup();
    await deployVigil(env.context());
    const config = await env.fhevm.getCoprocessorConfig(env.money.address);
    const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
    const shared = { publicClient: env.publicClient, account: env.account, fhe: env.fhe, chainId: 31337, log };
    await runStory({
      ...shared,
      journal: path.join(env.dir, 'story.json'),
      deployment: env.out,
      acl: config.ACLAddress as `0x${string}`,
      stranger: privateKeyToAccount(generatePrivateKey()),
    });

    const context = { ...shared, journal: path.join(env.dir, 'safety.json'), deployment: env.out };
    const evidence = await runSafety(context);
    assert.deepEqual(
      evidence.steps.filter((s) => !s.pass),
      [],
    );
    const before = await env.sent();
    await runSafety(context);
    assert.equal(await env.sent(), before);
  });

  void it('holds back an unconfirmed price jump, then sells once it is confirmed', async () => {
    const env = await forkSetup();
    const evidence = await runJump({
      publicClient: env.publicClient,
      account: env.account,
      fhe: env.fhe,
      chainId: 31337,
      log: (line) => console.log(`${new Date().toISOString()} ${line}`),
      stateDir: env.dir,
      moneyToken: env.money.address,
      waitUntil: async (timestamp) => {
        await env.provider.request({ method: 'evm_setNextBlockTimestamp', params: [timestamp + 1] });
        // Mined now, or the next gas estimate would set the clock back to one second per transaction.
        await env.provider.request({ method: 'evm_mine', params: [] });
      },
    });
    assert.deepEqual(
      evidence.steps.filter((s) => !s.pass),
      [],
    );
    assert.equal(evidence.steps.length, 7);
  });
});
