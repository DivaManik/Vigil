// What a testnet deployment is filled with. All tokens here are mocks with a public mint.

const USD = 1_000_000n; // micro units of mock USDC and cUSDC

export const SEEDS = {
  /** Savings shares the ledger pays yield for: $10M, far above what the demo can reach. */
  capShares: 10_000_000n * USD,
  /** The index may rise from 1.00 to 1.07 before funding runs out (in the ledger's 1e9 units). */
  ceilingRise: 70_000_000n,
  /** cUSDC the mock buyer pays sales with: 2,500 shares at $400, or 250 guests' whole TSLAB grant. */
  market: 1_000_000n * USD,
  /** cUSDC lent to the pool: 100 guests borrowing $2,000 each. */
  pool: 200_000n * USD,
  /** D28: the keeper "demo seed". */
  keeper: 100n * USD,
};

/** Mock USDC `fund` must take so that the ledger pays `capShares` shares up to that index. */
export function fundingFor(capShares: bigint, ceilingRise: bigint): bigint {
  return (capShares * ceilingRise) / 1_000_000_000n;
}

/** Days of 3.5% per 365 days until the index reaches the ceiling. */
export function runwayDays(ceilingRise: bigint): number {
  return (Math.log1p(Number(ceilingRise) / 1e9) / Math.log(1.035)) * 365;
}
