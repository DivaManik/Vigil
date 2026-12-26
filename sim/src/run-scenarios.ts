// Prints the F-20 comparison for every scenario and rule variant. Run: node src/run-scenarios.ts
import { loadPrices } from "./data.ts";
import { runScenario, type ScenarioConfig } from "./scenario.ts";
import { DEFAULT_RULES, SHARE, type Choice } from "./vigil.ts";

/** Windows fixed by market history, before any result was looked at. */
const SCENARIOS = [
  { name: "2022 crash (Nov 2021 peak to Jan 2023)", from: "2021-11-04", to: "2023-01-03" },
  { name: "Calendar 2022", from: "2022-01-03", to: "2022-12-30" },
  { name: "2021 run-up, then 2022 crash", from: "2021-01-04", to: "2022-12-30" },
  { name: "2024-25 crash", from: "2024-12-17", to: "2025-04-08" },
  { name: "2024-25 crash and recovery", from: "2024-12-17", to: "2025-12-31" },
  { name: "2023 rally", from: "2023-01-03", to: "2023-07-18" },
  { name: "Full 2021-2025", from: "2021-01-04", to: "2025-12-31" },
];
const LTVS = [3_000n, 4_000n, 5_000n];

const BASE: ScenarioConfig = {
  shares: 100n,
  startLtvBps: 4_000n,
  rules: DEFAULT_RULES,
  caution: 0,
  keeper: "repeat",
  preClose: "every-close",
};
const VARIANTS: [string, Partial<ScenarioConfig>][] = [
  ["A spec 6.6 as written", {}],
  ["B gross-up sizing", { rules: { ...DEFAULT_RULES, sellSizing: "gross-up" } }],
  ["C gross-up, weekend target before gaps only", { rules: { ...DEFAULT_RULES, sellSizing: "gross-up" }, preClose: "before-gaps" }],
  ["D as written, one tick per phase", { keeper: "once" }],
];

const prices = loadPrices();
const window = (from: string, to: string) => prices.filter((r) => r.date >= from && r.date <= to);
const usd = (v: bigint) => Math.round(Number(v) / 1e6);
const share = (v: bigint) => (Number(v) / Number(SHARE)).toFixed(1);
const pct = (v: bigint, of: bigint) => `${((100 * Number(v)) / Number(of)).toFixed(1)}%`;

function line(name: string, config: ScenarioConfig, data: typeof prices) {
  const r = runScenario(data, config);
  const c = r.vigil.daysWithCode;
  const diff = r.vigil.equity - r.plain.equity;
  console.log(
    `  ${name.padEnd(44)} vigil ${pct(r.vigil.equity, r.startEquity).padStart(7)} | plain ${pct(r.plain.equity, r.startEquity).padStart(7)} | ` +
      `vigil-plain ${(diff >= 0n ? "+" : "") + usd(diff)} USD | vigil: ${share(r.vigil.stock)} sh, debt ${usd(r.vigil.debt)}, savings ${usd(r.vigil.savings)}, ` +
      `days lock/sav/pre/sell/emerg ${c[1]}/${c[2]}/${c[3]}/${c[4]}/${c[5]}, days HF<1 ${r.vigil.daysBelowOne} | ` +
      `plain: ${share(r.plain.stock)} sh, liquidations ${r.plain.liquidations}, penalty ${usd(r.plain.penalty)}, first ${r.plain.firstLiquidation ?? "never"}`,
  );
}

console.log("Equity = shares x price + savings - debt, as % of starting equity. 100 shares. Borrowed cash is left out on both sides.");
console.log(`Borrow APR ${DEFAULT_RULES.borrowAprBps} bps on both sides, market-maker spread ${DEFAULT_RULES.spreadBps} bps.`);
for (const s of SCENARIOS) {
  const data = window(s.from, s.to);
  const closes = data.map((r) => Number(r.priceCents) / 100);
  console.log(
    `\n=== ${s.name}: ${data[0]!.date} to ${data.at(-1)!.date}, ${data.length} days, ` +
      `close ${closes[0]} -> ${closes.at(-1)} (low ${Math.min(...closes)}, high ${Math.max(...closes)})`,
  );
  for (const ltv of LTVS) {
    console.log(` start LTV ${Number(ltv) / 100}%`);
    for (const [name, patch] of VARIANTS) line(name, { ...BASE, ...patch, startLtvBps: ltv }, data);
  }
}

console.log("\n=== Sensitivity: 2022 crash, start LTV 40%, variant B");
const data = window("2021-11-04", "2023-01-03");
const fixed: ScenarioConfig = { ...BASE, rules: { ...DEFAULT_RULES, sellSizing: "gross-up" } };
(["Balanced", "Careful", "Very careful"] as const).forEach((name, caution) =>
  line(`caution ${name}`, { ...fixed, caution: caution as Choice }, data),
);
for (const spreadBps of [0n, 200n]) line(`spread ${spreadBps} bps`, { ...fixed, rules: { ...fixed.rules, spreadBps } }, data);
for (const borrowAprBps of [500n, 1200n]) line(`APR ${borrowAprBps} bps`, { ...fixed, rules: { ...fixed.rules, borrowAprBps } }, data);
