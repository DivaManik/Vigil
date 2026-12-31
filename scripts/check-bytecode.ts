// Compares the code on chain at every deployed address with the local production build, so that source
// verification can be expected to succeed. Reads only; nothing is published.
//
//   npx hardhat build --build-profile production --no-tests
//   node scripts/check-bytecode.ts
import { readFileSync } from 'node:fs';

import { createPublicClient, http, type Hex } from 'viem';

import { artifact } from '../deploy/lib/artifacts.ts';
import { targets } from './verify-core.ts';

const DEPLOYMENT = process.env.DEPLOYMENT_FILE || 'web/src/lib/chain/deployment.json';
const { rpcUrl } = JSON.parse(readFileSync(DEPLOYMENT, 'utf8')) as { rpcUrl: string };
const client = createPublicClient({ transport: http(rpcUrl) });

/** Blanks what the build cannot know: library addresses, immutables and a library's own address. */
function blank(code: string, places: { start: number; length: number }[]) {
  let out = code;
  for (const { start, length } of places) {
    out = out.slice(0, 2 + start * 2) + '0'.repeat(length * 2) + out.slice(2 + (start + length) * 2);
  }
  return out.toLowerCase();
}

let bad = 0;
// The admin only matters for constructor arguments, which are not part of the runtime code.
for (const { name, address, contract } of targets(DEPLOYMENT, `0x${'0'.repeat(40)}`)) {
  const built = artifact(contract.split(':')[0]!) as ReturnType<typeof artifact> & {
    deployedBytecode: Hex;
    deployedLinkReferences: Record<string, Record<string, { start: number; length: number }[]>>;
    immutableReferences?: Record<string, { start: number; length: number }[]>;
  };
  const places = [
    ...Object.values(built.deployedLinkReferences).flatMap((names) => Object.values(names).flat()),
    ...Object.values(built.immutableReferences ?? {}).flat(),
    // A library starts with PUSH20 of its own address.
    ...(built.deployedBytecode.startsWith(`0x73${'0'.repeat(40)}`) ? [{ start: 1, length: 20 }] : []),
  ];
  const chain = (await client.getCode({ address })) ?? '0x';
  const same =
    chain.length === built.deployedBytecode.length && blank(chain, places) === blank(built.deployedBytecode, places);
  if (!same) bad++;
  console.log(`${same ? 'same     ' : 'DIFFERENT'} ${name} ${address}`);
}
console.log(bad === 0 ? 'every contract matches the build' : `${bad} contracts differ`);
process.exit(bad === 0 ? 0 : 1);
