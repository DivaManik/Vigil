// What the live scripts share: the key from the environment or .env, and a client for chain 97.
import { existsSync } from 'node:fs';
import path from 'node:path';

import { createPublicClient, formatEther, http, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

import { relayerFhe } from './fhe.ts';

export async function loadCli(keyName: string) {
  process.chdir(path.resolve(import.meta.dirname, '../..'));
  if (existsSync('.env')) process.loadEnvFile('.env');
  const key = process.env[keyName]?.trim();
  // The message names the variable only; the value is never repeated.
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error(`Set ${keyName} (0x and 64 hex digits) in the environment or in .env.`);
  }
  const account = privateKeyToAccount(key as `0x${string}`);
  const publicClient = createPublicClient({
    chain: bscTestnet,
    transport: http(process.env.RPC_URL || undefined),
  }) as PublicClient;
  const chainId = await publicClient.getChainId();
  if (chainId !== 97) throw new Error(`These scripts run on chain 97 only; the RPC is chain ${chainId}.`);
  const balance = formatEther(await publicClient.getBalance({ address: account.address }));
  return { account, balance, context: { publicClient, account, fhe: await relayerFhe(publicClient) } };
}
