// "Vigil vs plain loan" (F-20) over daily closes.
import { BPS, YEAR, ceilDiv } from "./rates.ts";
import type { PriceRow } from "./data.ts";
import {
  SHARE,
  healthBps,
  openVault,
  tick,
  valueOf,
  type ActionCode,
  type Choice,
  type Market,
  type Rules,
} from "./vigil.ts";

export const PLAIN_MAX_LTV_BPS = 6_000n;
export const PLAIN_LT_BPS = 7_000n;
export const PLAIN_PENALTY_BPS = 1_000n;
/** Not given by the spec or the task. Venus uses 50% on its core pool. */
export const PLAIN_CLOSE_FACTOR_BPS = 5_000n;

export interface ScenarioConfig {
  shares: bigint;
  startLtvBps: bigint;
  rules: Rules;
  caution: Choice;
  /**
   * "repeat": the 5-minute keeper keeps ticking at the closing price until nothing changes.
   * "once": one tick per phase per day.
   */
  keeper: "once" | "repeat";
  /**
   * "every-close": the weekend target applies before every daily close (closesWithin, as written).
   * "before-gaps": only before a weekend or holiday.
   */
  preClose: "every-close" | "before-gaps";
}

export interface Loan {
  stock: bigint;
  debt: bigint;
}

/** Liquidates until the loan is healthy or the collateral is gone. */
export function liquidate(loan: Loan, priceCents: bigint) {
  let penalty = 0n;
  let events = 0;
  while (loan.stock > 0n && loan.debt * BPS > valueOf(loan.stock, priceCents) * PLAIN_LT_BPS) {
    let repay = (loan.debt * PLAIN_CLOSE_FACTOR_BPS) / BPS;
    let seizedValue = (repay * (BPS + PLAIN_PENALTY_BPS)) / BPS;
    let seized = ceilDiv(seizedValue * 100n, priceCents);
    if (seized > loan.stock) {
      seized = loan.stock;
      seizedValue = valueOf(seized, priceCents);
      repay = (seizedValue * BPS) / (BPS + PLAIN_PENALTY_BPS);
    }
    if (repay === 0n) break;
    loan.stock -= seized;
    loan.debt -= repay;
    penalty += seizedValue - repay;
    events++;
  }
  return { penalty, events };
}

const DAY = 86_400n;
const seconds = (date: string) => BigInt(Date.parse(`${date}T00:00:00Z`)) / 1000n;

export function runScenario(
  prices: PriceRow[],
  config: ScenarioConfig,
  options: { lastDayIsGap?: boolean } = {},
) {
  const first = prices[0]!;
  const last = prices[prices.length - 1]!;
  const stock = config.shares * SHARE;
  const startValue = valueOf(stock, first.priceCents);
  const startDebt = (startValue * config.startLtvBps) / BPS;
  if (config.startLtvBps > PLAIN_MAX_LTV_BPS) throw new Error("above the 60% borrow limit");

  const vault = openVault({ stock, debt: startDebt, priceCents: first.priceCents });
  vault.caution = config.caution;
  const plain: Loan = { stock, debt: startDebt };

  const codes: Record<ActionCode, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  let penalty = 0n;
  let liquidations = 0;
  let firstLiquidation: string | undefined;
  let vigilLowestEquity: bigint | undefined;
  let plainLowestEquity: bigint | undefined;
  let daysBelowOne = 0;
  let previous = seconds(first.date);

  prices.forEach((row, i) => {
    const now = seconds(row.date);
    let dt = now - previous;
    previous = now;

    plain.debt += ceilDiv(plain.debt * config.rules.borrowAprBps * dt, BPS * YEAR);
    const hit = liquidate(plain, row.priceCents);
    penalty += hit.penalty;
    liquidations += hit.events;
    if (hit.events > 0) firstLiquidation ??= row.date;

    const next = prices[i + 1];
    const gap = next ? seconds(next.date) - now > DAY : (options.lastDayIsGap ?? true);
    const nearClose = config.preClose === "every-close" || gap;

    // Session, then the pre-close window, then closed. All at the closing price.
    const phases: Pick<Market, "open" | "nearClose">[] = [{ open: true, nearClose: false }];
    if (nearClose) phases.push({ open: true, nearClose: true });
    phases.push({ open: false, nearClose: false });

    const seen = new Set<ActionCode>();
    for (const phase of phases) {
      for (let n = 0; ; n++) {
        if (n > 1_000) throw new Error(`keeper does not settle on ${row.date}`);
        const event = tick(vault, { priceCents: row.priceCents, dt, ...phase }, config.rules);
        dt = 0n;
        if (event.code !== 0) seen.add(event.code);
        // Sales of a few millionths of a share are rounding dust, not progress.
        const moved = event.paidFromSavings > 1n || event.sold > 1n || event.locked > 1n;
        if (config.keeper === "once" || !moved) break;
      }
    }
    // Count days on which each action happened, not ticks.
    for (const code of seen) codes[code]++;

    if (healthBps(vault, row.priceCents) < BPS) daysBelowOne++;
    const vigilEquity = valueOf(vault.stock, row.priceCents) + vault.savings - vault.debt;
    const plainEquity = valueOf(plain.stock, row.priceCents) - plain.debt;
    if (vigilLowestEquity === undefined || vigilEquity < vigilLowestEquity) vigilLowestEquity = vigilEquity;
    if (plainLowestEquity === undefined || plainEquity < plainLowestEquity) plainLowestEquity = plainEquity;
  });

  const end = last.priceCents;
  return {
    from: first.date,
    to: last.date,
    startPriceCents: first.priceCents,
    endPriceCents: end,
    startDebt,
    startEquity: startValue - startDebt,
    vigil: {
      stock: vault.stock,
      debt: vault.debt,
      savings: vault.savings,
      equity: valueOf(vault.stock, end) + vault.savings - vault.debt,
      lowestEquity: vigilLowestEquity!,
      daysBelowOne,
      daysWithCode: codes,
    },
    plain: {
      stock: plain.stock,
      debt: plain.debt,
      equity: valueOf(plain.stock, end) - plain.debt,
      lowestEquity: plainLowestEquity!,
      penalty,
      liquidations,
      firstLiquidation,
    },
  };
}
