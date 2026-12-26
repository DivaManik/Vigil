import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { liquidate, runScenario, type ScenarioConfig } from "../src/scenario.ts";
import { DEFAULT_RULES, SHARE } from "../src/vigil.ts";
import type { PriceRow } from "../src/data.ts";

const USD = 1_000_000n;
const rows = (...closes: [string, bigint][]): PriceRow[] => closes.map(([date, priceCents]) => ({ date, priceCents }));
const config: ScenarioConfig = {
  shares: 100n,
  startLtvBps: 5_000n,
  rules: { ...DEFAULT_RULES, borrowAprBps: 0n, spreadBps: 0n },
  keeper: "repeat",
  preClose: "every-close",
  caution: 0,
};

describe("plain loan (Venus-like: 70% threshold, 10% penalty, 50% close factor)", () => {
  it("does nothing at or above the threshold", () => {
    const loan = { stock: 100n * SHARE, debt: 4_900n * USD };
    assert.equal(liquidate(loan, 7_000n).penalty, 0n);
  });

  it("repays half the debt and seizes 110% of it", () => {
    const loan = { stock: 100n * SHARE, debt: 5_000n * USD };
    const result = liquidate(loan, 7_000n); // value 7,000: limit 4,900
    assert.equal(loan.debt, 2_500n * USD);
    assert.equal(result.penalty, 250n * USD);
    assert.ok(loan.stock >= 60_714_285n && loan.stock <= 60_714_286n, `${loan.stock}`);
  });

  it("stops at zero collateral and leaves the bad debt", () => {
    const loan = { stock: 100n * SHARE, debt: 5_000n * USD };
    liquidate(loan, 1_000n);
    assert.equal(loan.stock, 0n);
    assert.ok(loan.debt > 0n);
  });
});

describe("scenario", () => {
  it("gives both sides the same start", () => {
    const r = runScenario(rows(["2022-01-03", 10_000n], ["2022-01-04", 10_000n]), config);
    assert.equal(r.startDebt, 5_000n * USD);
    assert.equal(r.plain.equity, 5_000n * USD);
  });

  it("a repeating keeper runs the 5% step until the vault is safe", () => {
    const data = rows(["2022-01-03", 10_000n], ["2022-01-04", 8_000n]);
    const once = runScenario(data, { ...config, keeper: "once", preClose: "before-gaps" });
    const repeat = runScenario(data, { ...config, preClose: "before-gaps" });
    assert.ok(repeat.vigil.stock < once.vigil.stock);
  });

  it("'before-gaps' applies the weekend target only before a non-trading day", () => {
    // LTV 45% is HF 1.556: safe against 1.4, not against the weekend 1.6.
    const tuesday = rows(["2022-01-04", 10_000n], ["2022-01-05", 10_000n]);
    const friday = rows(["2022-01-07", 10_000n], ["2022-01-10", 10_000n]);
    const c = { ...config, startLtvBps: 4_500n };
    const sold = (data: PriceRow[], preClose: ScenarioConfig["preClose"]) =>
      100n * SHARE - runScenario(data.slice(0, 1).concat(data[1]!), { ...c, preClose }).vigil.stock;
    assert.ok(sold(tuesday, "every-close") > 0n);
    assert.ok(sold(friday, "before-gaps") > 0n);
    // Without a following row the next day is unknown and counts as a gap.
    const midweek = rows(["2022-01-04", 10_000n], ["2022-01-05", 10_000n], ["2022-01-06", 10_000n]);
    const r = runScenario(midweek, { ...c, preClose: "before-gaps" }, { lastDayIsGap: false });
    assert.equal(r.vigil.stock, 100n * SHARE);
  });

  it("accrues interest over calendar days", () => {
    const data = rows(["2021-01-04", 10_000n], ["2022-01-04", 10_000n]);
    const r = runScenario(data, { ...config, startLtvBps: 1_000n, rules: { ...config.rules, borrowAprBps: 500n } });
    assert.equal(r.vigil.debt, 1_050n * USD);
    assert.equal(r.plain.debt, 1_050n * USD);
  });
});
