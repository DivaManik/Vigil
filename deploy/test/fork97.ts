// The same fork left as chain 97, so that FHE calls run Zama's real host contracts and the official
// cUSDCMock works. Nothing can be encrypted or decrypted here (that needs Zama's relayer), so a run goes
// up to the first encrypted input and stops. Nothing is sent to any network.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { network } from 'hardhat';
import { parseEther, type PublicClient } from 'viem';

import type { Fhe } from '../lib/fhe.ts';
import type { Context } from '../testnet-core.ts';
import { forkBlock, RPC, testAccount } from './fork.ts';

export const NO_RELAYER = 'no relayer on a fork';

export async function fork97Setup() {
  const { viem, provider } = await network.create({
    override: { chainId: 97, forking: { url: RPC, blockNumber: await forkBlock() } },
  });
  const publicClient = (await viem.getPublicClient()) as PublicClient;
  const account = testAccount();
  const balance = `0x${parseEther('10').toString(16)}`;
  await provider.request({ method: 'hardhat_setBalance', params: [account.address, balance] });
  const dir = mkdtempSync(path.join(tmpdir(), 'vigil-97-'));
  const fhe: Fhe = {
    async encrypt() {
      throw new Error(NO_RELAYER);
    },
    async decrypt(handles) {
      if (handles.some((h) => BigInt(h) !== 0n)) throw new Error(NO_RELAYER);
      return handles.map(() => 0n);
    },
  };
  const context: Context = { publicClient, account, fhe, journal: path.join(dir, 'journal.json') };
  return { publicClient, account, context };
}
