// Contract artifacts of `hardhat build`, and linking of the vault's libraries.
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Abi, Address, Hex } from 'viem';

export interface Artifact {
  sourceName: string;
  contractName: string;
  abi: Abi;
  bytecode: Hex;
  linkReferences: Record<string, Record<string, { start: number; length: number }[]>>;
}

const root = path.resolve(import.meta.dirname, '../..');

/** `source` is the path of the .sol file from the repository root. */
export function artifact(source: string, name = path.basename(source, '.sol')): Artifact {
  return JSON.parse(readFileSync(path.join(root, 'artifacts', source, `${name}.json`), 'utf8')) as Artifact;
}

export function linkedBytecode(of: Artifact, libraries: Record<string, Address>): Hex {
  let code: string = of.bytecode;
  for (const names of Object.values(of.linkReferences)) {
    for (const [name, places] of Object.entries(names)) {
      const address = libraries[name];
      if (!address) throw new Error(`${of.contractName} needs the library ${name}.`);
      for (const { start } of places) {
        const at = 2 + start * 2;
        code = code.slice(0, at) + address.slice(2).toLowerCase() + code.slice(at + 40);
      }
    }
  }
  return code as Hex;
}
