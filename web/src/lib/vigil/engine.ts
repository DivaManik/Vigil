// Thin adapter over the shared tick rules (copied from sim/, decisions D1-D19) for the preview.
// It stands in for the contract; it does no FHE and no chain calls.
import * as rules from "./rules/vigil.ts";
import type { Health, MarketState } from "./types";

export * from "./rules/vigil.ts";
export { BPS, YEAR, IDLE_APR_BPS, ceilDiv } from "./rules/rates.ts";

export const min = (a: bigint, b: bigint) => (a < b ? a : b);
export const satSub = (a: bigint, b: bigint) => (a > b ? a - b : 0n);

/** What a loan is measured against now: the rules' `loanTerms` over the public market. null when loans wait. */
export function termsOf(market: MarketState) {
  if (market.priceProblem || market.priceCents === 0n) return null;
  return rules.loanTerms({
    open: market.open,
    preClose: market.inPreCloseWindow,
    priceCents: market.priceCents,
    closePriceCents: market.closePriceCents ?? undefined,
  } as rules.Market);
}

/** The most that can still be borrowed now (D38), from the owner's revealed numbers and public values only. */
export function borrowRoom(v: Pick<rules.Vault, "stock" | "debt" | "caution">, market: MarketState): bigint {
  const terms = termsOf(market);
  if (!terms) return 0n;
  if (!terms.capped) return rules.maxBorrow(v as rules.Vault, terms.priceCents);
  const limit = (v.stock * terms.priceCents * 3n) / 1_000n; // 30% of value, as the vault computes it
  return satSub(min(limit, rules.MAX_POSITION_MONEY), v.debt);
}

/** Safe: meets even the weekend target. Watch: between defend and weekend. Danger: below defend. */
export function healthOf(v: rules.Vault, priceCents: bigint): Health {
  const hf = rules.healthBps(v, priceCents);
  const caution = rules.CAUTION[v.caution];
  if (hf >= caution.weekend) return "Safe";
  return hf >= caution.defend ? "Watch" : "Danger";
}
