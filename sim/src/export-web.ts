// Writes results/simulate.json. Run: node src/export-web.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { RESULTS_PATH, buildReport } from './report.ts';

mkdirSync(new URL('.', RESULTS_PATH), { recursive: true });
const report = buildReport();
writeFileSync(RESULTS_PATH, `${JSON.stringify(report)}\n`);
for (const f of report.featured) console.log(`${f.id}: ${f.caption}`);
