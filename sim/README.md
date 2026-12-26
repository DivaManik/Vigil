# sim: pool solvency check and "Vigil vs typical liquidation-based loan"

Plaintext TypeScript with integer (`bigint`) arithmetic. No FHE, tokens, contracts
or chain calls. Needs Node 22.18 or later and no packages.

```
cd sim
npm test          # all tests
npm run solvency  # tables behind ../docs/rates.md
npm run simulate  # every scenario, decided rules and spec v3
npm run export    # writes results/simulate.json for web/
```

| File | Content |
|---|---|
| `src/rates.ts`, `src/pool.ts` | Borrow curve, lender tiers, 85/10/5, pool over time |
| `src/vigil.ts` | One position under the decided rules: plan, settlement, owner calls (`../docs/vault-spec.md`) |
| `src/vigil-v3.ts` | Spec v3 as written, for comparison only |
| `src/scenario.ts` | Daily model and the typical loan |
| `src/report.ts` | Builds `results/simulate.json` |
| `data/` | TSLA daily prices, source and licence in `data/README.md` |

## Setup

- Both sides: 100 shares, the same debt, opened at the first close. The borrowed
  cash is spent elsewhere and left out.
- Equity = shares x price + savings - debt, as % of starting equity.
- Start levels 30% and 40% of the share value. 50% is refused by the decided
  borrow limit (D14) and appears only in the spec v3 runs.
- Borrow APR 7% on both sides (in Vigil the real rate is secret). Savings 3.5%.
  Market-maker spread 0.5% (no decided value). Balanced, lock trigger 20%, share 30%.
- Typical liquidation-based loan: borrow up to 60%, liquidation above 70%, 10%
  penalty, close factor 50% (an assumption). The borrower never acts.
- Decided rules per trading day: 13 half-hour keeper slots at the closing price,
  then one tick after the close. Before a weekend or holiday the strict target
  applies from 12:00 and after the close (D1, D5). A move over 15% is unconfirmed
  in the first slot (D2). The cooldown is 30 minutes (D13).
- Spec v3: the weekend window before every close, and a keeper that ticks until
  nothing changes.
- Scenario windows were fixed before looking at any result.

## Results

Vigil and loan are final equity as % of starting equity. Difference is Vigil minus
loan in USD.

| Scenario (TSLA close) | Start | Vigil, decided | Loan | Difference | Vigil, spec v3 | Vigil shares left | Loan shares left | Loan penalties |
|---|---|---|---|---|---|---|---|---|
| 2022 crash, 409.97 to 108.10 | 30% | 8.9% | 1.9% | +1,994 | 9.1% | 41.8 | 12.8 | 1,242 |
| | 40% | 8.1% | 1.3% | +1,673 | 8.5% | 32.4 | 8.0 | 1,677 |
| Calendar 2022, 399.93 to 123.18 | 30% | 12.0% | 4.3% | +2,154 | 12.0% | 46.3 | 22.8 | 1,118 |
| | 40% | 11.1% | 1.7% | +2,260 | 11.1% | 37.9 | 7.6 | 1,619 |
| 2021 run-up, then crash | 30% | 36.5% | 17.1% | +3,288 | 35.8% | 85.7 | 57.7 | 419 |
| | 40% | 29.3% | 9.3% | +2,920 | 31.6% | 59.5 | 22.3 | 976 |
| 2024-25 crash, 479.86 to 221.86 | 30% | 26.1% | 22.3% | +1,287 | 26.4% | 69.9 | 100.0 | 0 |
| | 40% | 24.7% | 11.1% | +3,930 | 24.6% | 54.6 | 36.5 | 1,462 |
| Same crash and recovery, to 449.72 | 30% | 74.9% | 87.8% | **-4,343** | 73.0% | 73.6 | 100.0 | 0 |
| | 40% | 71.2% | 39.0% | +9,265 | 68.0% | 60.2 | 36.5 | 1,462 |
| 2023 rally, 108.10 to 293.34 | 30% | 312.9% | 343.2% | **-2,287** | 312.9% | 76.4 | 100.0 | 0 |
| | 40% | 347.8% | 383.0% | **-2,287** | 347.8% | 76.4 | 100.0 | 0 |
| Full 2021-2025, 243.26 to 449.72 | 30% | 187.0% | 122.1% | +11,041 | 185.1% | 77.1 | 57.7 | 419 |
| | 40% | 151.1% | 57.0% | +13,746 | 161.4% | 53.5 | 22.3 | 976 |

- **Vigil does worse** when the price rises (the lock sells shares on the way up),
  and when a fall stops before the typical loan is liquidated and then recovers
  (Vigil has already sold).
- **A falling price still costs money.** In 2022 Vigil ends with about 8-12% of
  the starting equity. What it avoids is the penalty and the forced seizure.
- Much of the difference comes from Vigil repaying early. A borrower who repaid or
  sold by hand would narrow the gap.
- **The decided rules do not beat spec v3 everywhere.** They end lower in several
  crash rows (for example full period at 40%: 151.1% against 161.4%) and higher in
  others. They were chosen for correctness, not for this table.
- The last phase of a tick checks again whether the vault is still unsafe (D20), so
  a vault that repaying from savings lifts back above the guard health is not sold
  toward its target.
- The emergency layer never fired: no daily close took a defended vault from
  above 1.4 to below 1.05.

`/simulate` features the 2022 crash and the crash-and-recovery case, both at a 30%
start. At 40% the recovery case is a Vigil win, so the start level matters and the
page should say which it shows.

## Limits

- **Daily closes hide moves inside the day.** The largest overnight gap in the
  data is -10.8% (2024-08-05) and the lowest point below a previous close -17.7%
  (2025-06-05). A day is modelled as one price.
- Early closes are treated as full sessions.
- Sales always fill at the oracle price minus the spread, in any size.
- One position. Pool, keeper fees, gas, taxes and missing or stale oracle prices
  are not modelled. Bad debt did not occur.
- The scenarios run the plan and the settlement of a tick back to back.
  `test/phases.test.ts` covers owner calls and expiry between them.
- `SHARE` assumes a wrapper with 6 decimals. Confirm with `decimals()`.
- The price data comes from a community database and is not verified against an
  exchange.

## For T-24 (contract equivalence)

Not done: there is no contract yet. Compare `tick(vault, market, rules)`, or
`planTick` and `settleTick`, in `src/vigil.ts` with a completed tick. Rounding is listed in `docs/vault-spec.md`;
the savings ledger index is an input (`savingsIndex`, scale 1e9).

The arithmetic is the contract's (D33): multiply and shift, rounding in the pool's
favour, and every euint64 product checked for overflow (`test/arithmetic.test.ts`).
A comparison with the contract must be exact, to the unit.

`src/pool.ts` models `TBillLedger`: `accrue()` pays the vault for `capShares`, and
the lender tiers drop while the funding is used up (D34).
