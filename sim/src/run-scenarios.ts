// Prints the F-20 comparison for every scenario under both rule sets. Run: node src/run-scenarios.ts
import { BASE, SCENARIOS, run, type ScenarioId } from './scenarios.ts';
import type { ScenarioConfig } from './scenario.ts';
import { SHARE, type Choice } from './vigil.ts';

const usd = (v: bigint) => Math.round(Number(v) / 1e6);
const share = (v: bigint) => (Number(v) / Number(SHARE)).toFixed(1);
const pct = (v: bigint, of: bigint) => `${((100 * Number(v)) / Number(of)).toFixed(1)}%`;

function line(label: string, id: ScenarioId, patch: Partial<ScenarioConfig>) {
  const r = run(id, patch);
  const c = r.vigil.daysWithCode;
  const diff = r.vigil.equity - r.typical.equity;
  console.log(
    `  ${label.padEnd(30)} vigil ${pct(r.vigil.equity, r.startEquity).padStart(7)} | loan ${pct(r.typical.equity, r.startEquity).padStart(7)} | ` +
      `diff ${(diff >= 0n ? '+' : '') + usd(diff)} USD | vigil: ${share(r.vigil.stock)} sh, debt ${usd(r.vigil.debt)}, savings ${usd(r.vigil.savings)}, ` +
      `sold ${share(r.vigil.sharesSold)}, locked ${share(r.vigil.sharesLocked)}, days with code 1-6: ${[1, 2, 3, 4, 5, 6].map((k) => c[k]).join('/')} | ` +
      `loan: ${share(r.typical.stock)} sh, liquidations ${r.typical.liquidations}, penalty ${usd(r.typical.penalty)}, first ${r.typical.firstLiquidation ?? 'never'}`,
  );
}

console.log(
  'Equity = shares x price + savings - debt, as % of starting equity. 100 shares. Borrowed cash is left out on both sides.',
);
console.log(
  `Borrow APR ${BASE.borrowAprBps} bps on both sides, market-maker spread ${BASE.spreadBps} bps, Balanced, lock +20% / 30%.`,
);
for (const s of SCENARIOS) {
  console.log(`\n=== ${s.name}: ${s.from} to ${s.to}`);
  for (const ltv of [3_000n, 4_000n]) {
    console.log(` start LTV ${Number(ltv) / 100}%`);
    line('decided rules', s.id, { startLtvBps: ltv });
    line('spec v3 as written', s.id, { startLtvBps: ltv, ruleSet: 'v3' });
  }
  console.log(' start LTV 50% (refused under the decided rules)');
  line('spec v3 as written', s.id, { startLtvBps: 5_000n, ruleSet: 'v3' });
}

console.log('\n=== Sensitivity: 2022 crash, decided rules, start LTV 30%');
(['Balanced', 'Careful', 'Very careful'] as const).forEach((name, caution) =>
  line(`caution ${name}`, 'crash-2022', { startLtvBps: 3_000n, caution: caution as Choice }),
);
for (const spreadBps of [0n, 200n]) line(`spread ${spreadBps} bps`, 'crash-2022', { startLtvBps: 3_000n, spreadBps });
for (const borrowAprBps of [500n, 1200n])
  line(`APR ${borrowAprBps} bps`, 'crash-2022', { startLtvBps: 3_000n, borrowAprBps });
