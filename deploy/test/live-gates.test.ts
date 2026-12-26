// scripts/live-gates.ts on forks of BSC testnet. As chain 97, Zama's deployed host contracts run, the
// HCULimit among them, but nothing can be encrypted or decrypted. On the mock, the relayer's part runs
// too, with our own wrapper standing in for cUSDCMock. Nothing is sent to any network.
//   VIGIL_FORK=1 npx hardhat test nodejs deploy/test/live-gates.test.ts
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { Hex } from 'viem';

import { runGates, type GateRecord, type Relayer } from '../../scripts/live-gates-core.ts';
import { forkSetup } from './fork.ts';
import { fork97Setup } from './fork97.ts';

const summary = (records: Record<string, GateRecord>) =>
  Object.fromEntries(Object.entries(records).map(([id, r]) => [id, r.status]));
const gas = (records: Record<string, GateRecord>) =>
  Object.fromEntries(
    Object.entries(records).map(([id, r]) => [id, r.transactions.reduce((n, t) => n + Number(t.gasUsed), 0)]),
  );

void describe('the live testnet checks on forks', { skip: process.env.VIGIL_FORK !== '1' }, () => {
  void it('as chain 97: the chain facts, the tick steps under the real HCULimit, and the price', async () => {
    const env = await fork97Setup();
    const out = path.join(path.dirname(env.context.journal), 'live-gates.json');
    const { records } = await runGates({ ...env.context, journal: `${env.context.journal}.gates`, out });
    console.log(records, gas(records));

    for (const id of ['chain-facts', 'ticks-five', 'ticks-heaviest', 'price-source']) {
      assert.equal(records[id]?.status, 'pass', `${id}: ${records[id]?.reason}`);
    }
    for (const id of ['relayer', 'website-sdk', 'computed-transfer', 'official-cusdc', 'unwrap-tslab', 'unwrap-usdc']) {
      assert.equal(records[id]?.status, 'skipped', `${id}: ${records[id]?.reason}`);
    }
    assert.equal(records['guest-grant']?.status, 'deferred');
  });

  void it('on the mock: what needs the relayer, and a second run that sends nothing', async () => {
    const env = await forkSetup();
    const { fhevm } = env;
    const relayer: Relayer = {
      encrypt: env.fhe.encrypt,
      async decrypt(handles) {
        return Promise.all(
          handles.map(async (handle) => {
            if (BigInt(handle) === 0n) return 0n;
            const type = handle.slice(-4, -2);
            if (type === '04') return BigInt(await fhevm.cleartextDb.readUint32({ euint32: handle }));
            return BigInt(await fhevm.cleartextDb.readUint64({ euint64: handle }));
          }),
        );
      },
      async publicDecrypt(handle) {
        const result = await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handle });
        return { value: result.clearValue, proof: result.checkSignaturesArgs.decryptionProof as Hex };
      },
    };
    const context = {
      publicClient: env.publicClient,
      account: env.account,
      relayer,
      websiteSdk: relayer,
      journal: path.join(env.dir, 'gates-journal.json'),
      out: path.join(env.dir, 'live-gates.json'),
      chainId: 31337,
      moneyToken: env.money.address,
    };
    const { records } = await runGates(context);
    console.log(records, gas(records));
    assert.deepEqual(
      Object.values(summary(records)).filter((s) => s !== 'pass'),
      ['deferred'],
    );

    const sent = await env.sent();
    await runGates(context);
    assert.equal(await env.sent(), sent);
  });
});
