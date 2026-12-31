// Copies the shared rules from ../sim, and writes the data that /simulate and /mainnet show.
// Run: npm run data. The outputs are committed so the site builds without ../sim.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { run } from "../../sim/src/scenarios.ts";
import { RULE_FILES, copiedRule } from "./rules-copy.ts";

const at = (path: string) => new URL(path, import.meta.url);

mkdirSync(at("../src/lib/vigil/rules/"), { recursive: true });
for (const file of RULE_FILES) writeFileSync(at(`../src/lib/vigil/rules/${file}`), copiedRule(file));

// /simulate shows what sim/ exported (node sim/src/export-web.ts); only the series is thinned for size.
const results = JSON.parse(readFileSync(at("../../sim/results/simulate.json"), "utf8"));
for (const run of results.featured) {
  run.series = run.series
    .filter((_: unknown, i: number) => i % 3 === 0 || i === run.series.length - 1)
    .map((p: Record<string, number | string>) => ({ date: p.date, vigil: p.vigilEquityUsd, typical: p.loanEquityUsd }));
}

// The third featured period is one where the profit lock fires. The export carries a daily series only for
// its own two, so this one is replayed with sim/'s run() and must end exactly where the file says it does.
const lock = results.scenarios.find((s: { id: string; startLtvPct: number }) => s.id === "run-up-and-crash" && s.startLtvPct === 30);
const replay = run("run-up-and-crash", { startLtvBps: 3_000n });
// Truncates to cents exactly as sim/src/report.ts does, so the check compares like with like.
const dollars = (v: bigint) => Number(v / 10_000n) / 100;
if (
  !results.featured.some((f: { id: string }) => f.id === lock.id) &&
  (Math.abs(dollars(replay.vigil.equity) - lock.vigil.finalEquityUsd) > 0.01 ||
    Math.abs(dollars(replay.typical.equity) - lock.typicalLoan.finalEquityUsd) > 0.01)
) {
  throw new Error("sim/ no longer reproduces results/simulate.json: run node sim/src/export-web.ts first");
}
results.featured.splice(1, 0, {
  ...lock,
  series: replay.series
    .filter((_, i) => i % 3 === 0 || i === replay.series.length - 1)
    .map((p) => ({ date: p.date, vigil: dollars(p.vigil.equity), typical: dollars(p.typical.equity) })),
});
writeFileSync(at("../src/data/simulation.json"), JSON.stringify(results) + "\n");

copyFileSync(at("../../docs/evidence/mainnet-dryrun.json"), at("../public/evidence/mainnet-dryrun.json"));
copyFileSync(at("../../docs/evidence/mainnet-dryrun-open-market.json"), at("../public/evidence/mainnet-dryrun-open-market.json"));
copyFileSync(at("../../docs/gates.md"), at("../public/evidence/gates.md"));
const dry = JSON.parse(readFileSync(at("../../docs/evidence/mainnet-dryrun.json"), "utf8"));
writeFileSync(
  at("../src/data/mainnet.json"),
  JSON.stringify(
    {
      generatedAt: dry.generatedAt,
      passed: dry.passed,
      block: dry.block.number,
      blockTime: dry.block.utc,
      priceUsd: dry.price.priceCents / 100,
      checksPassed: dry.checks.filter((c: { pass: boolean }) => c.pass).length,
      checksTotal: dry.checks.length,
    },
    null,
    1,
  ) + "\n",
);
console.log(`featured: ${results.featured.map((f: { id: string }) => f.id).join(", ")}; windows: ${results.scenarios.length}`);
