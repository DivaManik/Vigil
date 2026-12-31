// The preview runs the same tick rules as ../sim. This describes the copy, so a test can detect drift.
import { readFileSync } from "node:fs";

export const RULE_FILES = ["vigil.ts", "rates.ts"] as const;

export function copiedRule(file: (typeof RULE_FILES)[number]): string {
  const source = readFileSync(new URL(`../../sim/src/${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  return `// Copied from sim/src/${file} by \`npm run data\`. Do not edit here.\n${source}`;
}
