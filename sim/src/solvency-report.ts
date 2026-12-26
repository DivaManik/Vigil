// Prints the numbers quoted in docs/rates.md. Run: node src/solvency-report.ts
import {
  BORROW_TIERS,
  IDLE_APR_BPS,
  RECOMMENDED_TIERS,
  SPEC_TIERS,
  annualisedCompoundBps,
  marginBps,
  tierIndex,
  worstMarginBps,
  type Tiers,
} from "./rates.ts";

const S = 1_000_000_000_000n;
const pct = (bps: bigint) => (Number(bps) / 100).toFixed(2);
const UTILS = [0n, 100n, 1000n, 2500n, 4000n, 4999n, 5000n, 5001n, 6500n, 7999n, 8000n, 8001n, 9000n, 10000n, 12000n];

console.log("Pool income per unit supplied (% per year), and margin over the lender tier (basis points)");
console.log("util%  borrow  income-before-split  income-after-split | spec tier margin | recommended tier margin");
for (const u of UTILS) {
  const debt = (S * u) / 10_000n;
  const i = tierIndex(debt, S, "gt");
  const gross = marginBps(debt, S, [0n, 0n, 0n], "gt", { split: false });
  const net = marginBps(debt, S, [0n, 0n, 0n], "gt", { split: true });
  const spec = marginBps(debt, S, SPEC_TIERS, "gt", { split: true });
  const rec = marginBps(debt, S, RECOMMENDED_TIERS, "gt", { split: true });
  console.log(
    `${pct(u).padStart(6)} ${pct(BORROW_TIERS[i]).padStart(6)} ${pct(gross).padStart(18)} ${pct(net).padStart(19)}  | ` +
      `${pct(SPEC_TIERS[i]).padStart(5)} ${String(spec).padStart(5)}      | ${pct(RECOMMENDED_TIERS[i]).padStart(5)} ${String(rec).padStart(5)}`,
  );
}

const table = (name: string, tiers: Tiers) => {
  console.log(`\n${name}: worst point of each tier`);
  for (const split of [false, true]) {
    worstMarginBps(tiers, "gt", { split }).forEach((w, i) => {
      console.log(
        `  ${split ? "after " : "before"} split, tier ${i} at ${pct(w.atUtilBps)}%: lender ${pct(tiers[i]!)}% ` +
          `(compounds to ${pct(annualisedCompoundBps(tiers[i]!))}%), margin ${w.marginBps} bps`,
      );
    });
  }
};
table("Spec tiers", SPEC_TIERS);
table("Recommended tiers", RECOMMENDED_TIERS);

console.log("\nTiming: lender tier taken from the new utilisation while borrowers still pay an older rate (bps)");
for (const lenderTier of [1, 2] as const) {
  const edge = lenderTier === 1 ? 5000n : 8000n;
  for (let old = 0; old < lenderTier; old++) {
    const income = (edge * BORROW_TIERS[old]! * 85n) / 1_000_000n + ((10_000n - edge) * IDLE_APR_BPS) / 10_000n;
    console.log(
      `  u=${pct(edge)}%, borrowers at ${pct(BORROW_TIERS[old]!)}%, lender ${pct(RECOMMENDED_TIERS[lenderTier])}%: ` +
        `income ${income}, margin ${income - RECOMMENDED_TIERS[lenderTier]}`,
    );
  }
}
