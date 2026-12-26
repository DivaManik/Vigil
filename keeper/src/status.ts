import { renameSync, writeFileSync } from "node:fs";

/** Replaces the file in one move, so a reader never sees half of it. */
export function writeStatus(file: string, status: object): void {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(temporary, file);
}
