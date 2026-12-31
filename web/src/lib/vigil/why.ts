// Why an amount from the vault would not move, from the owner's opened numbers and public values only. It runs in
// the browser; nothing here is sent or logged. The contract decides: these are its rules (D22, D27, D38), read back.
import { borrowRoom, CAUTION, satSub, termsOf } from "./engine.ts";
import type { MarketState } from "./types";

export interface Owed {
  stock: bigint;
  debt: bigint;
  savings: bigint;
  choices: { caution: 0 | 1 | 2 };
}

/** The opened debt is as of the last action: a thousandth more covers the interest added since. */
const withInterest = (debt: bigint) => debt + debt / 1_000n;
const up = (a: bigint, b: bigint) => (a + b - 1n) / b;

const dollars = (micro: bigint, round: (n: number) => number = Math.round) => `$${round(Number(micro) / 1e6).toLocaleString("en-US")}`;
const shares = (micro: bigint) => {
  const n = (Number(micro) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 3 });
  return `${n} ${n === "1" ? "share" : "shares"}`;
};

const NO_CLOSE = "Nothing comes out while you owe anything until the market opens: tonight's closing price was not recorded. Paying back works.";
const NO_PRICE = "The share price cannot be used right now, so nothing comes out while you owe anything. Paying back works.";
const noTerms = (market: MarketState) => (!market.open && !market.priceProblem && market.priceCents > 0n ? NO_CLOSE : NO_PRICE);
const during = (market: MarketState) =>
  !market.open ? " while the market is closed" : market.inPreCloseWindow ? " while the market is about to close" : " with your robot's setting";

/** The most that may be owed on `stock` shares under the rule for locked shares. */
function covers(stock: bigint, caution: 0 | 1 | 2, terms: { priceCents: bigint; capped: boolean }) {
  return terms.capped ? (stock * terms.priceCents * 3n) / 1_000n : (stock * terms.priceCents * 70n) / CAUTION[caution].target;
}

/** The shares that can leave the vault now. All of them without a debt, whatever the price or the hour. */
export function unlockRoom(v: Owed, market: MarketState): bigint {
  if (v.debt === 0n) return v.stock;
  const terms = termsOf(market);
  if (!terms) return 0n;
  const debt = withInterest(v.debt);
  const needed = terms.capped ? up(debt * 1_000n, terms.priceCents * 3n) : up(debt * CAUTION[v.choices.caution].target, terms.priceCents * 70n);
  // Down to a thousandth of a share, so the figure shown is the figure sent.
  return (satSub(v.stock, needed) / 1_000n) * 1_000n;
}

/** Why `asked` shares cannot leave; with no `asked`, why none can. null when the rules allow it. */
export function unlockWhy(v: Owed, market: MarketState, asked?: bigint): string | null {
  const room = unlockRoom(v, market);
  if (asked === undefined ? room > 0n || v.stock === 0n : asked <= room) return null;
  if (asked !== undefined && asked > v.stock) return `You have ${shares(v.stock)} locked. Ask for that many or fewer.`;
  const terms = termsOf(market);
  if (!terms) return noTerms(market);
  const owe = `You owe ${dollars(v.debt)}.`;
  const caution = v.choices.caution;
  if (asked !== undefined && room > 0n) {
    const pay = satSub(withInterest(v.debt), covers(v.stock - asked, caution, terms));
    return `${owe} You can unlock up to ${shares(room)} now. To unlock ${shares(asked)}, pay back about ${dollars(pay, Math.ceil)} first.`;
  }
  const pay = satSub(withInterest(v.debt), covers(v.stock - (asked ?? 0n), caution, terms));
  return `${owe} Your ${shares(v.stock)} can cover ${dollars(covers(v.stock, caution, terms), Math.floor)}${during(market)}. ${pay > 0n ? `Pay back about ${dollars(pay, Math.ceil)} first.` : "Pay back some first."}`;
}

/** The most to ask for now: the "Most" key and the sentence after a refusal name the same figure. */
export const borrowMost = (v: Owed, market: MarketState): bigint =>
  borrowRoom({ stock: v.stock, debt: withInterest(v.debt), caution: v.choices.caution }, market);

/** The sentence after a quiet refusal to lend. */
export function borrowWhy(v: Owed, market: MarketState, asked: bigint): string {
  const room = borrowMost(v, market);
  if (!termsOf(market)) return "New loans wait until the share price can be used again. Paying back works.";
  if (asked <= room) return "By your numbers this fits, so the pool may not have that much unused money right now. Try a smaller amount.";
  if (room < 10_000n) return `You owe ${dollars(v.debt)}, which is all your locked shares allow${during(market)}. Pay back some or lock more shares first.`;
  return `You can borrow about ${dollars(room, Math.floor)} more${during(market)}. Ask for that or less.`;
}

/** The sentence after a quiet refusal to take safety savings. Their rule keeps the robot's own level, not 30%. */
export function savingsWhy(v: Owed, market: MarketState): string {
  if (v.savings === 0n) return "You have no safety savings to take.";
  if (v.debt > 0n) {
    const terms = termsOf(market);
    if (!terms) return noTerms(market);
    const most = covers(v.stock, v.choices.caution, { priceCents: terms.priceCents, capped: false });
    const pay = satSub(withInterest(v.debt), most);
    if (pay > 0n) return `You owe ${dollars(v.debt)}, above your robot's safe level, so savings stay put. Pay back about ${dollars(pay, Math.ceil)} first.`;
  }
  return "By your numbers this is allowed, so the pool may not have that much unused money right now. Try a smaller amount.";
}
