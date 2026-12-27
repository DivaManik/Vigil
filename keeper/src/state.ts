// What the keeper found in the vault's events, saved so that a restart does not depend on the node still
// having them: public BSC nodes throw old logs away.
import { existsSync, readFileSync } from 'node:fs';
import type { Address } from './chain.ts';
import type { State } from './cycle.ts';
import { writeStatus } from './status.ts';

interface Saved {
  vault: Address;
  scannedTo: string;
  positions: Address[];
  lenders: Address[];
}

export function loadState(file: string, vault: Address, state: State): void {
  if (!existsSync(file)) return;
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Saved;
  if (saved.vault.toLowerCase() !== vault.toLowerCase()) return;
  for (const who of saved.positions) state.positions.add(who);
  for (const who of saved.lenders) state.lenders.add(who);
  const scannedTo = BigInt(saved.scannedTo);
  if (scannedTo > state.scannedTo) state.scannedTo = scannedTo;
}

export function saveState(file: string, vault: Address, state: State): void {
  const saved: Saved = {
    vault,
    scannedTo: String(state.scannedTo),
    positions: [...state.positions],
    lenders: [...state.lenders],
  };
  writeStatus(file, saved);
}
