// Verifies the deployed contracts on BscScan testnet and on Sourcify.
//
//   ETHERSCAN_API_KEY=... node scripts/verify.ts     (the key may also sit in .env)
//
// The key is an Etherscan API V2 key; for chain 97 it needs a paid tier. Without it only Sourcify runs. It is read from the
// environment and never printed. Build with --build-profile production before deploying: that is the
// profile the explorers are given here.
import { existsSync } from 'node:fs';
import path from 'node:path';

import { createHardhatRuntimeEnvironment } from 'hardhat/hre';
import { createPublicClient, http } from 'viem';

import config from '../hardhat.config.ts';
import { adminOf, targets, verifyAll } from './verify-core.ts';

process.chdir(path.resolve(import.meta.dirname, '..'));
if (existsSync('.env')) process.loadEnvFile('.env');
const apiKey = process.env.ETHERSCAN_API_KEY?.trim() ?? '';

const DEPLOYMENT = 'web/src/lib/chain/deployment.json';
const { vault, rpcUrl } = (await import('../web/src/lib/chain/deployment.json', { with: { type: 'json' } })).default;
if (!vault) throw new Error('No deployment yet: run deploy/testnet.ts first.');
const client = createPublicClient({ transport: http(rpcUrl) });
const admin = await client.readContract({ address: vault as `0x${string}`, abi: adminOf, functionName: 'owner' });

const hre = await createHardhatRuntimeEnvironment(
  {
    ...config,
    // Verification only reads: no account is configured, so no private key is looked for.
    networks: { bscTestnet: { type: 'http', chainType: 'l1', chainId: 97, url: rpcUrl } },
    verify: { etherscan: { apiKey } },
  },
  { network: 'bscTestnet' },
);
if (!apiKey) console.log('ETHERSCAN_API_KEY is not set: skipping BscScan.');
const failures = await verifyAll(
  targets(DEPLOYMENT, admin),
  hre,
  apiKey ? ['etherscan', 'sourcify'] : ['sourcify'],
  (line) => console.log(line),
);
if (failures.length > 0) process.exitCode = 1;

// An explorer client can keep the process alive.
process.exit(process.exitCode ?? 0);
