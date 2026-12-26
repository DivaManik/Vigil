// Builds sim/results/simulate.json, the data behind the /simulate page.
import { BASE, SCENARIOS, run, type ScenarioId } from "./scenarios.ts";
import { TYPICAL_CLOSE_FACTOR_BPS, TYPICAL_LT_BPS, TYPICAL_MAX_LTV_BPS, TYPICAL_PENALTY_BPS } from "./scenario.ts";

export const RESULTS_PATH = new URL("../results/simulate.json", import.meta.url);

const FEATURED_LTV = 3_000n;
const usd = (v: bigint) => Number(v / 10_000n) / 100;
const shares = (v: bigint) => Number(v) / 1e6;
const percent = (v: bigint, of: bigint) => Math.round((1_000 * Number(v)) / Number(of)) / 10;
const money = (v: number) => `$${Math.round(Math.abs(v)).toLocaleString("en-US")}`;

function summary(id: ScenarioId, startLtvBps: bigint) {
  const r = run(id, { startLtvBps });
  const s = SCENARIOS.find((x) => x.id === id)!;
  return {
    r,
    row: {
      id,
      name: s.name,
      from: r.from,
      to: r.to,
      startLtvPct: Number(startLtvBps) / 100,
      startPriceUsd: Number(r.startPriceCents) / 100,
      endPriceUsd: Number(r.endPriceCents) / 100,
      startEquityUsd: usd(r.startEquity),
      outcome: r.vigil.equity > r.typical.equity ? "vigil-ahead" : "vigil-behind",
      vigil: {
        finalEquityUsd: usd(r.vigil.equity),
        finalEquityPct: percent(r.vigil.equity, r.startEquity),
        sharesLeft: shares(r.vigil.stock),
        sharesSoldToRepay: shares(r.vigil.sharesSold),
        sharesSoldIntoSavings: shares(r.vigil.sharesLocked),
        penaltyUsd: 0,
      },
      typicalLoan: {
        finalEquityUsd: usd(r.typical.equity),
        finalEquityPct: percent(r.typical.equity, r.startEquity),
        sharesLeft: shares(r.typical.stock),
        liquidations: r.typical.liquidations,
        penaltyUsd: usd(r.typical.penalty),
      },
    },
  };
}

type Row = ReturnType<typeof summary>["row"];

const CAPTIONS: Partial<Record<ScenarioId, (row: Row) => string>> = {
  "crash-2022": (row) =>
    `TSLA fell from ${money(row.startPriceUsd)} to ${money(row.endPriceUsd)}. Both positions lost most of their value. ` +
    `Vigil sold ${Math.round(row.vigil.sharesSoldToRepay)} of 100 shares in steps to repay debt and paid no penalty; ` +
    `the typical loan was liquidated ${row.typicalLoan.liquidations} times and paid ${money(row.typicalLoan.penaltyUsd)} in penalties. ` +
    `Vigil ended with ${row.vigil.finalEquityPct}% of the starting equity, the typical loan with ${row.typicalLoan.finalEquityPct}%.`,
  "crash-and-recovery": (row) =>
    `A case where Vigil does worse. TSLA fell and then recovered. The typical loan was never liquidated and kept all 100 shares; ` +
    `Vigil had already sold ${Math.round(row.vigil.sharesSoldToRepay)} of them on the way down and ended ` +
    `${money(row.typicalLoan.finalEquityUsd - row.vigil.finalEquityUsd)} behind.`,
};

export function buildReport() {
  const featured = (["crash-2022", "crash-and-recovery"] as const).map((id) => {
    const { r, row } = summary(id, FEATURED_LTV);
    return {
      ...row,
      caption: CAPTIONS[id]!(row),
      series: r.series.map((p) => ({
        date: p.date,
        priceUsd: Number(p.priceCents) / 100,
        vigilEquityUsd: usd(p.vigil.equity),
        vigilShares: shares(p.vigil.stock),
        vigilDebtUsd: usd(p.vigil.debt),
        vigilSavingsUsd: usd(p.vigil.savings),
        loanEquityUsd: usd(p.typical.equity),
        loanShares: shares(p.typical.stock),
        loanDebtUsd: usd(p.typical.debt),
      })),
    };
  });

  return {
    title: "Vigil vs a typical liquidation-based loan",
    disclaimer: "A simulation on past daily closing prices, not a guarantee of any result.",
    license: "CC BY-SA 4.0",
    priceData: {
      asset: "TSLA daily close, split-adjusted",
      source: "DoltHub database post-no-preference/stocks",
      sourceUrl: "https://www.dolthub.com/repositories/post-no-preference/stocks",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      retrieved: "2026-12-26",
      changes: "Filtered to TSLA, split-adjusted, rounded to cents.",
    },
    terms: {
      common: {
        sharesAtStart: 100,
        borrowAprPct: Number(BASE.borrowAprBps) / 100,
        equity: "shares x price + savings - debt. The borrowed cash is left out on both sides.",
      },
      typicalLoan: {
        maxBorrowPct: Number(TYPICAL_MAX_LTV_BPS) / 100,
        liquidationThresholdPct: Number(TYPICAL_LT_BPS) / 100,
        penaltyPct: Number(TYPICAL_PENALTY_BPS) / 100,
        closeFactorPct: Number(TYPICAL_CLOSE_FACTOR_BPS) / 100,
        borrower: "Never adds collateral or repays.",
      },
      vigil: {
        rules: "Decided rules D1-D19, Balanced, lock trigger 20%, lock share 30%.",
        marketMakerSpreadPct: Number(BASE.spreadBps) / 100,
        savingsAprPct: 3.5,
      },
    },
    limits: [
      "Daily closing prices hide moves inside the day.",
      "Sales always fill at the oracle price minus the spread, in any size.",
      "One position. Pool, fees, gas, taxes and missing or stale oracle prices are not modelled.",
    ],
    featured,
    scenarios: SCENARIOS.flatMap((s) => [3_000n, 4_000n].map((ltv) => summary(s.id, ltv).row)),
  };
}
