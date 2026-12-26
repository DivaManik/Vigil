// The historical windows of F-20, shared by the report and the web export.
import { loadPrices } from './data.ts';
import { runScenario, type ScenarioConfig } from './scenario.ts';

/** Windows fixed by market history, before any result was looked at. */
export const SCENARIOS = [
  { id: 'crash-2022', name: '2022 crash (Nov 2021 peak to Jan 2023)', from: '2021-11-04', to: '2023-01-03' },
  { id: 'year-2022', name: 'Calendar 2022', from: '2022-01-03', to: '2022-12-30' },
  { id: 'run-up-and-crash', name: '2021 run-up, then 2022 crash', from: '2021-01-04', to: '2022-12-30' },
  { id: 'crash-2025', name: '2024-25 crash', from: '2024-12-17', to: '2025-04-08' },
  { id: 'crash-and-recovery', name: '2024-25 crash and recovery', from: '2024-12-17', to: '2025-12-31' },
  { id: 'rally-2023', name: '2023 rally', from: '2023-01-03', to: '2023-07-18' },
  { id: 'full', name: 'Full 2021-2025', from: '2021-01-04', to: '2025-12-31' },
] as const;

export type ScenarioId = (typeof SCENARIOS)[number]['id'];

export const BASE: ScenarioConfig = {
  ruleSet: 'decided',
  shares: 100n,
  startLtvBps: 4_000n,
  borrowAprBps: 700n,
  spreadBps: 50n,
  caution: 0,
};

const prices = loadPrices();

export function pricesFor(id: ScenarioId) {
  const s = SCENARIOS.find((x) => x.id === id)!;
  return prices.filter((r) => r.date >= s.from && r.date <= s.to);
}

export function run(id: ScenarioId, patch: Partial<ScenarioConfig> = {}) {
  return runScenario(pricesFor(id), { ...BASE, ...patch });
}
