// A fork of BSC testnet on the local FHEVM mock, for the tests of the deployment and story scripts.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { network } from 'hardhat';
import {
  createPublicClient,
  http,
  keccak256,
  parseEther,
  toBytes,
  type Hex,
  type LocalAccount,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import type { Fhe } from '../lib/fhe.ts';
import { EXTERNAL, type Context } from '../testnet-core.ts';

export const RPC = 'https://bsc-testnet-rpc.publicnode.com';

let pinned: Promise<number> | undefined;
/**
 * One block for the whole run, so that Hardhat caches what it reads; recent, because the public node
 * keeps no archive.
 */
export const forkBlock = () =>
  (pinned ??= process.env.VIGIL_FORK_BLOCK
    ? Promise.resolve(Number(process.env.VIGIL_FORK_BLOCK))
    : createPublicClient({ transport: http(RPC) })
        .getBlockNumber()
        .then((head) => Number(head) - 1000));

/** The same throwaway account every run, so that reads of the addresses it creates are cached. */
export const testAccount = () => privateKeyToAccount(keccak256(toBytes('vigil local fork test')));

export async function forkSetup() {
  const net = await network.create({
    override: { chainId: 31337, forking: { url: RPC, blockNumber: await forkBlock() } },
  });
  const { viem, fhevm, provider } = net;
  const client = (await viem.getPublicClient()) as PublicClient;
  // A tick plan lives 120 s, and on a fork one step can take longer than that because every read is
  // remote. So chain time moves one second per transaction, whatever the wall clock does.
  const publicClient: PublicClient = {
    ...client,
    async estimateGas(args) {
      const { timestamp } = await client.getBlock();
      await provider.request({ method: 'evm_setNextBlockTimestamp', params: [Number(timestamp) + 1] });
      return client.estimateGas(args);
    },
  };
  const account = testAccount();
  const balance = `0x${parseEther('10').toString(16)}`;
  await provider.request({ method: 'hardhat_setBalance', params: [account.address, balance] });
  const money = await viem.deployContract('TestWrapper', [EXTERNAL.usdc]);
  const dir = mkdtempSync(path.join(tmpdir(), 'vigil-deploy-'));

  const fhe: Fhe = {
    async encrypt(values, contractAddress, userAddress) {
      const input = await fhevm.client.encryptValues({ values: values as never, contractAddress, userAddress });
      return { handles: [...(input.encryptedValues as readonly Hex[])], proof: input.inputProof as Hex };
    },
    async decrypt(handles: Hex[], _contract: Hex, signer: LocalAccount) {
      const acl = await fhevm.getCoprocessorConfig(_contract);
      return Promise.all(
        handles.map(async (handle) => {
          if (BigInt(handle) === 0n) return 0n;
          // The mock keeps clear values; the permission the relayer would check is checked here.
          const allowed = await publicClient.readContract({
            address: acl.ACLAddress as Hex,
            abi: [
              {
                type: 'function',
                name: 'isAllowed',
                stateMutability: 'view',
                inputs: [{ type: 'bytes32' }, { type: 'address' }],
                outputs: [{ type: 'bool' }],
              },
            ],
            functionName: 'isAllowed',
            args: [handle, signer.address],
          });
          if (!allowed) throw new Error(`${signer.address} is not allowed to read this value`);
          // Byte 30 of a handle is its type: 2 is euint8, 5 is euint64.
          return handle.slice(-4, -2) === '02'
            ? BigInt(await fhevm.cleartextDb.readUint8({ euint8: handle }))
            : BigInt(await fhevm.cleartextDb.readUint64({ euint64: handle }));
        }),
      );
    },
  };

  const out = path.join(dir, 'deployment.json');
  const context = (failAt?: string): Context => ({
    publicClient,
    account,
    fhe,
    journal: path.join(dir, 'journal.json'),
    out,
    chainId: 31337,
    moneyToken: money.address,
    broadcast:
      failAt === undefined
        ? undefined
        : async (raw, key) => {
            const hit = key === failAt || key.startsWith(`${failAt}:`);
            if (hit) throw new Error('injected failure');
            await publicClient.sendRawTransaction({ serializedTransaction: raw });
          },
  });
  return {
    ...net,
    // Not an own property of the connection, so the spread above leaves it out.
    provider,
    publicClient,
    account,
    fhe,
    money,
    dir,
    out,
    context,
    sent: () => publicClient.getTransactionCount({ address: account.address }),
  };
}
