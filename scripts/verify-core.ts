// Publishes the source of every deployed contract: the list comes from the deployment file, the
// constructor arguments from the same function the deployment used.
import { readFileSync } from 'node:fs';

import { verifyContract } from '@nomicfoundation/hardhat-verify/verify';
import type { HardhatRuntimeEnvironment } from 'hardhat/types/hre';
import { parseAbi, type Address } from 'viem';

import { artifact } from '../deploy/lib/artifacts.ts';
import { constructorArgs, LIBRARIES, librarySource, SOURCES } from '../deploy/testnet-core.ts';

export interface Target {
  name: string;
  address: Address;
  contract: string;
  constructorArgs: unknown[];
  libraries: Record<string, Address>;
}

export function targets(deploymentFile: string, admin: Address): Target[] {
  const file = JSON.parse(readFileSync(deploymentFile, 'utf8'));
  if (!file.vault) throw new Error('No deployment yet: run deploy/testnet.ts first.');
  const addresses = { ...file.contracts, vault: file.vault } as Record<string, Address>;
  const libraries = file.libraries as Record<string, Address>;
  const args = constructorArgs(file.contracts, admin);
  const one = (name: string, address: Address, source: string, values: unknown[]): Target => {
    const contract = artifact(source);
    const needed = Object.values(contract.linkReferences).flatMap((names) => Object.keys(names));
    return {
      name,
      address,
      contract: `${source}:${contract.contractName}`,
      constructorArgs: values,
      libraries: Object.fromEntries(needed.map((n) => [n, libraries[n]!])),
    };
  };
  return [
    ...Object.entries(SOURCES)
      .filter(([key]) => key !== 'priceBoard' || addresses[key])
      .map(([key, source]) => one(key, addresses[key]!, source, args[key as keyof typeof args] as unknown[])),
    ...LIBRARIES.map((name) => one(name, libraries[name]!, librarySource(name), [])),
  ];
}

export const adminOf = parseAbi(['function owner() view returns (address)']);

export async function verifyAll(
  list: Target[],
  hre: HardhatRuntimeEnvironment,
  providers: ('etherscan' | 'sourcify')[],
  log: (line: string) => void = () => {},
) {
  const failures: string[] = [];
  for (const provider of providers) {
    for (const { name, address, contract, constructorArgs: args, libraries } of list) {
      try {
        const request = { address, constructorArgs: args, libraries, contract, provider };
        await verifyContract(request, hre);
        log(`${provider}: ${name} ${address} verified`);
      } catch (error) {
        const line = String((error as Error).message)
          .split('\n')[0]!
          .slice(0, 300);
        log(`${provider}: ${name} ${address} FAILED: ${line}`);
        failures.push(`${provider} ${name}: ${line}`);
      }
    }
  }
  return failures;
}
