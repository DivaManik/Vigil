// The journalled sender: whatever breaks, a step is sent once and a second run finds its receipt.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { createSender } from '../lib/send.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'vigil-send-'));
after(() => rmSync(dir, { recursive: true, force: true }));

async function setup(name: string) {
  const { viem, provider } = await network.create();
  const publicClient = await viem.getPublicClient();
  const account = privateKeyToAccount(generatePrivateKey());
  await provider.request({
    method: 'hardhat_setBalance',
    params: [account.address, `0x${parseEther('10').toString(16)}`],
  });
  const journal = path.join(dir, `${name}.json`);
  const to = '0x000000000000000000000000000000000000dEaD' as const;
  const tx = async () => ({ to, value: 1n });
  const count = () => publicClient.getTransactionCount({ address: account.address });
  const options = { publicClient, account, journal };
  return { options, tx, count, provider };
}

void describe('journalled sender', () => {
  void it('sends a step once, however often it is asked', async () => {
    const { options, tx, count } = await setup('once');
    const first = await createSender(options).send('pay', tx);
    const second = await createSender(options).send('pay', tx);
    assert.equal(second.transactionHash, first.transactionHash);
    assert.equal(await count(), 1);
  });

  void it('re-broadcasts the recorded transaction when the run died before it left', async () => {
    const { options, tx, count } = await setup('before');
    const dies = createSender({
      ...options,
      broadcast: async () => {
        throw new Error('power cut');
      },
    });
    await assert.rejects(dies.send('pay', tx), /power cut/);
    assert.equal(await count(), 0);

    await createSender(options).send('pay', async () => {
      throw new Error('the recorded transaction must be used, not a new one');
    });
    assert.equal(await count(), 1);
  });

  void it('carries on when the node took it and the reply was lost', async () => {
    const { options, tx, count, provider } = await setup('after');
    const lossy = createSender({
      ...options,
      broadcast: async (raw) => {
        await provider.request({ method: 'eth_sendRawTransaction', params: [raw] });
        throw new Error('connection lost');
      },
    });
    await lossy.send('pay', tx);
    await createSender(options).send('pay', tx);
    assert.equal(await count(), 1);
  });

  void it('signs a new one when the recorded nonce was used by something else', async () => {
    const { options, tx, count } = await setup('stolen');
    const dies = createSender({
      ...options,
      broadcast: async () => {
        throw new Error('power cut');
      },
    });
    await assert.rejects(dies.send('pay', tx), /power cut/);
    await createSender({ ...options, journal: `${options.journal}.other` }).send('something else', async () => ({
      to: (await tx()).to,
      value: 2n,
    }));

    await createSender(options).send('pay', tx);
    assert.equal(await count(), 2);
  });

  void it('tries a reverted step again with a new transaction', async () => {
    const { options, count } = await setup('revert');
    const sender = createSender(options);
    // Init code that always reverts; the gas limit is given so that estimation is skipped.
    await assert.rejects(
      sender.send('bad', async () => ({ data: '0x60006000fd', gas: 100_000n })),
      /reverted/,
    );
    await sender.send('bad', async () => ({ data: '0x00', gas: 100_000n }));
    assert.equal(await count(), 2);
  });

  void it('refuses a journal written on another chain or by another key', async () => {
    const { options, tx } = await setup('foreign');
    await createSender(options).send('pay', tx);
    const other = privateKeyToAccount(generatePrivateKey());
    await assert.rejects(createSender({ ...options, account: other }).send('pay', tx), /journal/);
    const fresh = await setup('fresh');
    await assert.rejects(
      createSender({ ...fresh.options, account: options.account, journal: options.journal }).send('pay', tx),
      /journal/,
    );
  });
});
