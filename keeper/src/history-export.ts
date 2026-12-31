// Writes the chart series of a price history database to a JSON file, the form the website reads locally.
//   node keeper/src/history-export.ts <price-history.db> <out.json>
import { existsSync } from 'node:fs';
import { openHistory } from './history.ts';
import type { AllSeries } from './history-send.ts';
import { writeStatus } from './status.ts';

const [from, to] = process.argv.slice(2);
if (!from || !to || !existsSync(from)) throw new Error('usage: node history-export.ts <price-history.db> <out.json>');
const history = await openHistory(from);
const now = Math.floor(Date.now() / 1000);
const all: AllSeries = {};
for (const stock of history.stocks()) {
  const series = history.series(stock, now);
  if (series) all[stock] = series;
}
if (history.warning) throw new Error(history.warning);
writeStatus(to, all);
for (const [stock, series] of Object.entries(all)) console.log(`${stock}: ${series.all.points.length} points in all`);
