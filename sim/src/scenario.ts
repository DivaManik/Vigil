// "Vigil vs typical liquidation-based loan" (F-20) over daily closes.
import { BPS, YEAR, IDLE_APR_BPS, ceilDiv } from './rates.ts';
import type { PriceRow } from './data.ts';
import * as decided from './vigil.ts';
import * as v3 from './vigil-v3.ts';

const { SHARE, valueOf } = decided;

/** Terms of the comparison loan. */
export const TYPICAL_MAX_LTV_BPS = 6_000n;
export const TYPICAL_LT_BPS = 7_000n;
export const TYPICAL_PENALTY_BPS = 1_000n;
/** An assumption: neither the spec nor a decision gives one. */
export const TYPICAL_CLOSE_FACTOR_BPS = 5_000n;

export interface ScenarioConfig {
  /** "decided": D1-D33. "v3": spec v3 as written, for comparison only. */
  ruleSet: 'decided' | 'v3';
  shares: bigint;
  startLtvBps: bigint;
  borrowAprBps: bigint;
  spreadBps: bigint;
  caution: decided.Choice;
}

export interface Loan {
  stock: bigint;
  debt: bigint;
}

/** Liquidates until the loan is healthy or the collateral is gone. */
export function liquidate(loan: Loan, priceCents: bigint) {
  let penalty = 0n;
  let events = 0;
  while (loan.stock > 0n && loan.debt * BPS > valueOf(loan.stock, priceCents) * TYPICAL_LT_BPS) {
    let repay = (loan.debt * TYPICAL_CLOSE_FACTOR_BPS) / BPS;
    let seizedValue = (repay * (BPS + TYPICAL_PENALTY_BPS)) / BPS;
    let seized = ceilDiv(seizedValue * 100n, priceCents);
    if (seized > loan.stock) {
      seized = loan.stock;
      seizedValue = valueOf(seized, priceCents);
      repay = (seizedValue * BPS) / (BPS + TYPICAL_PENALTY_BPS);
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

/** Half-hour keeper slots from 09:30 to 15:30. */
const SLOTS = 13;
const SLOT_SECONDS = 1_800n;
const OPEN_AT = 34_200n;
/** D1/D5: the strict target covers the last 4 hours before a long close (slot 5 is 12:00). */
const FIRST_STRICT_SLOT = 5;

/**
 * D2 in the daily model: a close more than 15% from the previous one is unconfirmed in the first slot
 * and confirmed 30 minutes later.
 */
export function isConfirmedAt(previousCents: bigint, priceCents: bigint, slot: number): boolean {
  const move = priceCents > previousCents ? priceCents - previousCents : previousCents - priceCents;
  return slot > 0 || move * BPS <= previousCents * 1_500n;
}

export function runScenario(prices: PriceRow[], config: ScenarioConfig, options: { lastDayIsGap?: boolean } = {}) {
  const first = prices[0]!;
  const last = prices[prices.length - 1]!;
  const stock = config.shares * SHARE;
  const startValue = valueOf(stock, first.priceCents);
  const startDebt = (startValue * config.startLtvBps) / BPS;
  const start = { stock, debt: startDebt, priceCents: first.priceCents };

  const vault = decided.openVault(start);
  vault.caution = config.caution;
  const old = v3.openVault(start);
  old.caution = config.caution;
  const limit =
    config.ruleSet === 'decided'
      ? decided.maxBorrow({ ...vault, debt: 0n }, first.priceCents)
      : (startValue * TYPICAL_MAX_LTV_BPS) / BPS;
  if (startDebt > limit) throw new Error('above the borrow limit');
  const typical: Loan = { stock, debt: startDebt };

  const codes: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  const series: {
    date: string;
    priceCents: bigint;
    vigil: { equity: bigint; stock: bigint; debt: bigint; savings: bigint };
    typical: { equity: bigint; stock: bigint; debt: bigint };
  }[] = [];
  let index = decided.INDEX_ONE;
  let penalty = 0n;
  let liquidations = 0;
  let firstLiquidation: string | undefined;
  let daysBelowOne = 0;
  let sharesSold = 0n;
  let sharesLocked = 0n;
  let previous = seconds(first.date);
  let previousCents = first.priceCents;

  prices.forEach((row, i) => {
    const now = seconds(row.date);
    let dt = now - previous;
    previous = now;
    const price = row.priceCents;

    typical.debt += ceilDiv(typical.debt * config.borrowAprBps * dt, BPS * YEAR);
    const hit = liquidate(typical, price);
    penalty += hit.penalty;
    liquidations += hit.events;
    if (hit.events > 0) firstLiquidation ??= row.date;

    const next = prices[i + 1];
    const longClose = next ? seconds(next.date) - now > DAY : (options.lastDayIsGap ?? true);
    const seen = new Set<number>();
    const note = (e: { code: number; sold: bigint; locked: bigint }) => {
      if (e.code !== 0) seen.add(e.code);
      sharesSold += e.sold;
      sharesLocked += e.locked;
    };

    if (config.ruleSet === 'decided') {
      index += (index * IDLE_APR_BPS * dt) / (BPS * YEAR);
      const rules: decided.Rules = {
        ...decided.DEFAULT_RULES,
        borrowAprBps: config.borrowAprBps,
        spreadBps: config.spreadBps,
      };
      const market = {
        priceCents: price,
        valid: true,
        possiblyStale: false,
        savingsIndex: index,
        reserve: 0n,
      };
      for (let slot = 0; slot < SLOTS; slot++) {
        note(
          decided.tick(
            vault,
            {
              ...market,
              confirmed: isConfirmedAt(previousCents, price, slot),
              open: true,
              strict: longClose && slot >= FIRST_STRICT_SLOT,
              now: now + OPEN_AT + BigInt(slot) * SLOT_SECONDS,
              dt,
            },
            rules,
          ),
        );
        dt = 0n;
      }
      note(
        decided.tick(
          vault,
          {
            ...market,
            confirmed: true,
            open: false,
            strict: longClose,
            now: now + OPEN_AT + BigInt(SLOTS) * SLOT_SECONDS,
            dt,
          },
          rules,
        ),
      );
    } else {
      const rules: v3.Rules = { borrowAprBps: config.borrowAprBps, spreadBps: config.spreadBps };
      // As written: the weekend window precedes every close, and a keeper may tick again at once.
      for (const phase of [
        { open: true, nearClose: false },
        { open: true, nearClose: true },
        { open: false, nearClose: false },
      ]) {
        for (let n = 0; ; n++) {
          if (n > 1_000) throw new Error(`keeper does not settle on ${row.date}`);
          const e = v3.tick(old, { priceCents: price, dt, ...phase }, rules);
          dt = 0n;
          note(e);
          // Sales of a few millionths of a share are rounding dust, not progress.
          if (e.paidFromSavings <= 1n && e.sold <= 1n && e.locked <= 1n) break;
        }
      }
    }
    previousCents = price;
    // Count days on which each action code appeared, not ticks.
    for (const code of seen) codes[code] = codes[code]! + 1;

    const position =
      config.ruleSet === 'decided'
        ? { stock: vault.stock, debt: vault.debt, savings: decided.savingsValue(vault, index) }
        : { stock: old.stock, debt: old.debt, savings: old.savings };
    const value = valueOf(position.stock, price);
    if (position.debt > 0n && value * decided.LT_BPS < position.debt * BPS) daysBelowOne++;
    series.push({
      date: row.date,
      priceCents: price,
      vigil: { equity: value + position.savings - position.debt, ...position },
      typical: { equity: valueOf(typical.stock, price) - typical.debt, stock: typical.stock, debt: typical.debt },
    });
  });

  const end = series[series.length - 1]!;
  return {
    from: first.date,
    to: last.date,
    startPriceCents: first.priceCents,
    endPriceCents: last.priceCents,
    startDebt,
    startEquity: startValue - startDebt,
    vigil: { ...end.vigil, daysBelowOne, daysWithCode: codes, sharesSold, sharesLocked },
    typical: { ...end.typical, penalty, liquidations, firstLiquidation },
    series,
  };
}
