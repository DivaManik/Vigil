// What the keeper found in the vault's events, saved so that a restart does not depend on the node still
// having them: public BSC nodes throw old logs away.
import { existsSync, readFileSync } from 'node:fs';
import type { Address } from './chain.ts';
import type { State } from './cycle.ts';
import { newVault, safeAgain, type Vault } from './safe.ts';
import { writeStatus } from './status.ts';

interface Saved {
  vault: Address;
  scannedTo: string;
  /** When this was written, in seconds. */
  savedAt?: number;
  positions: Address[];
  lenders: Address[];
  /** Missing in files written by earlier versions. */
  empty?: Address[];
  spent?: { day: number; wei: string; test?: string };
  /** The safe-price rule's memory of each vault. */
  records?: [Address, Vault][];
}

/** A keeper back this soon has missed too little to start its follow-ups over. */
const SHORT_STOP = 600;

export function loadState(file: string, vault: Address, state: State, now = Date.now() / 1000): void {
  if (!existsSync(file)) return;
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Saved;
  if (saved.vault.toLowerCase() !== vault.toLowerCase()) return;
  for (const who of saved.positions) state.positions.add(who);
  for (const who of saved.lenders) state.lenders.add(who);
  for (const who of saved.empty ?? []) state.empty.add(who);
  if (saved.spent) {
    const { day, wei, test } = saved.spent;
    state.spent = { day, wei: BigInt(wei), ...(test ? { test: BigInt(test) } : {}) };
  }
  for (const [who, stored] of saved.records ?? []) {
    // A record written by an earlier version may lack fields: it is taken to hold savings.
    const vault: Vault = { ...newVault('known'), ...{ savings: true }, ...(stored as Partial<Vault>) };
    // After a long stop, what happened meanwhile is not known: a vault below its safe price is looked at again.
    if (now - (saved.savedAt ?? 0) > SHORT_STOP) safeAgain(vault);
    state.records.set(who, vault);
  }
  const scannedTo = BigInt(saved.scannedTo);
  if (scannedTo > state.scannedTo) state.scannedTo = scannedTo;
}

export function saveState(file: string, vault: Address, state: State): void {
  const saved: Saved = {
    vault,
    scannedTo: String(state.scannedTo),
    savedAt: Math.floor(Date.now() / 1000),
    positions: [...state.positions],
    lenders: [...state.lenders],
    empty: [...state.empty],
    spent: {
      day: state.spent.day,
      wei: String(state.spent.wei),
      ...(state.spent.test ? { test: String(state.spent.test) } : {}),
    },
    records: [...state.records],
  };
  writeStatus(file, saved);
}
