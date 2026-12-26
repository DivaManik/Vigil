// Recomputes the tBNB figures of docs/evidence/gas-estimate.json from the gas already measured there, after a
// change of the keeper rule. Reads and writes that file only.
//
//   node scripts/keeper-cost.ts
import { readFileSync, writeFileSync } from 'node:fs';

import { CONFIDENCE, tbnbEstimate, type MeasuredGas } from './keeper-cost-core.ts';

const FILE = 'docs/evidence/gas-estimate.json';
const measured = JSON.parse(readFileSync(FILE, 'utf8')) as {
  generatedAt: string;
  script: string;
  forkBlock: number;
  gasPriceWei: string;
  gas: MeasuredGas;
};
const { generatedAt, script, forkBlock, gasPriceWei, gas } = measured;
const tbnb = tbnbEstimate(gas, BigInt(gasPriceWei));
const estimate = { generatedAt, script, forkBlock, gasPriceWei, gas, tbnb, confidence: CONFIDENCE };
writeFileSync(FILE, `${JSON.stringify(estimate, null, 2)}\n`);
console.log(JSON.stringify(tbnb, null, 2));
