# Interest rates and pool solvency

Covers spec 6.7, F-14 to F-17, T-19, T-27, T-28. Every number here is printed or
asserted by the code in `sim/`:

```
cd sim
npm test          # rate, pool and simulation tests
npm run solvency  # the tables below
```

This is a plaintext integer model of the arithmetic. It does not run FHE or any
contract. The contract still needs its own T-27 with mock decryption.

## Result

| Lender tier (utilisation) | Borrow APR | Spec example | Margin at worst point | **Recommended** | **Margin at worst point** |
|---|---|---|---|---|---|
| 0 (up to 50%) | 5% | 3.50% | **0 bps** (at 0%) | **3.25%** | **25 bps** |
| 1 (50% to 80%) | 7% | 4.50% | 22 bps (just above 50%) | **4.50%** | 22 bps |
| 2 (above 80%) | 12% | 7.00% | 186 bps (just above 80%) | **7.00%** | 186 bps |

Margins are after the 85/10/5 split, in percentage points of the supplied amount
per year (100 bps = 1 point).

**Owner decision needed.** Two things, in order of importance:

1. **The timing rule matters more than the tier numbers.** As spec 6.6 and 6.7
   are written, borrowers and lenders are charged at different moments with
   whatever rate is current then. That is insolvent with any tiers. Use the rate
   accumulator below.
2. **Lower the bottom tier from 3.5% to 3.25%.** It is break-even on paper and
   loses money once lender interest compounds. The cost: below 50% utilisation a
   lender earns less than the 3.5% the savings ledger pays, which contradicts
   "3.5% plus a share of borrower interest" in spec 6.7. Keeping 3.5% is possible
   only if someone funds the gap.

## The inequality

Per unit supplied, with utilisation `u = debt / supplied`, borrow rate `r(u)` and
lender tier `L(u)`:

```
income(u)  = 0.85 * u * r(u) + max(1 - u, 0) * 3.5%
solvent    : income(u) - L(u) >= 0
```

The 10% reserve and 5% keeper shares come out of borrower interest only. All of
the idle yield goes to the lender side.

Inside one tier `r` is constant and `0.85 * r > 3.5%` (the lowest is 4.25%), so
income rises with `u`. The worst point of each tier is its lower edge.

| Worst point | Income before split | Income after split | Spec L | Margin | Recommended L | Margin |
|---|---|---|---|---|---|---|
| u = 0% | 3.50% | 0 + 3.50 = **3.50%** | 3.50% | 0.00 | 3.25% | 0.25 |
| u = 50%+ (rate 7%) | 0.5 * 7 + 0.5 * 3.5 = 5.25% | 2.975 + 1.75 = **4.725%** | 4.50% | 0.225 | 4.50% | 0.225 |
| u = 80%+ (rate 12%) | 0.8 * 12 + 0.2 * 3.5 = 10.30% | 8.16 + 0.70 = **8.86%** | 7.00% | 1.86 | 7.00% | 1.86 |

Very low utilisation: income is `3.5% + 0.75% * u` after the split (`+ 1.5% * u`
before). At u = 1% that is 3.5075%, so the spec bottom tier has less than 1 bp.

### Compounding

Accounts are accrued often, so lender interest compounds. Borrower interest does
not compound for a position nobody ticks, and the model does not compound the
idle yield. Effective lender rate with 5-minute accrual:

| Tier | Nominal | Compounded (rounded up) | Lowest income |
|---|---|---|---|
| spec 0 | 3.50% | 3.57% | 3.50% (**short**) |
| recommended 0 | 3.25% | 3.31% | 3.50% |
| 1 | 4.50% | 4.61% | 4.72% |
| 2 | 7.00% | 7.26% | 8.86% |

The `sim/test/pool.test.ts` counterexample accrues one lender daily for a year at
0% utilisation: the spec tier ends with a negative surplus, 3.25% does not.

## Timing: delays between ticks and tier changes

### What goes wrong as written

`tick` multiplies the debt by the current rate and by the whole time since that
position's last accrual. The rate may have changed many times in between.
`accrueLender` does the same at a different moment. So the two sides of the
inequality can use different tiers:

| Situation | Income | Lender rate | Margin |
|---|---|---|---|
| u = 50%, borrowers paid 5%, lender accrues at tier 1 | 3.87% | 4.50% | -0.63 |
| u = 80%, borrowers paid 7%, lender accrues at tier 2 | 5.46% | 7.00% | -1.54 |
| u = 80%, borrowers paid 5%, lender accrues at tier 2 | 4.10% | 7.00% | -2.90 |

A lender can force it: wait a long time, push utilisation up (borrow from the
pool with a second address), call their own accrual, then repay. The higher tier
applies to the whole waiting period. A keeper outage does the same by accident.

### Fix: two encrypted rate accumulators

Keep two running totals of rate x time, in bps-seconds:

```
_checkpoint()                      // FIRST step of every state-changing call
  dt = now - lastCheckpoint        // plaintext
  borrowAcc += borrowApr * dt      // encrypted rate, plaintext dt
  lenderAcc += lenderApr * dt
  lastCheckpoint = now

accrueBorrower(p)                  // after _checkpoint
  interest = ceil (p.debt    * (borrowAcc - p.borrowSnap) / (10_000 * 31_536_000))
accrueLender(a)
  interest = floor(a.balance * (lenderAcc - a.lenderSnap) / (10_000 * 31_536_000))

_refreshRate()                     // LAST step, after totals have changed
  borrowApr, lenderApr = select from the same two comparisons
```

- Both rates come from the same comparison of the same totals, so every second is
  charged and paid at the same tier, however late the accrual happens.
- No division by an encrypted number. The divisor is a public constant.
- This also answers the `lenderIndex` problem in spec 6.7: a sum of rate x time
  needs no division by `totalSupplied`.
- Ranges: `1200 * 100 years` is about 3.8e12, well inside euint64. `debt * delta`
  must be euint128 (spec 6.2).
- Cost: two extra accumulator updates per state change and one snapshot per
  account. HCU is **not measured here**; it belongs to gate G4.

Tier changes between two accruals are then exact: the accumulator already holds
the time spent in each tier. A tier that drifts over an edge only because
interest accrued keeps its old rate until the next checkpoint. Both sides keep
the same old rate, and `_refreshRate` at the end of each accrual closes it.

`sim/test/pool.test.ts` checks 300 random histories of supply, withdraw, borrow,
repay and accrual with gaps of up to 120 days: surplus never goes below zero. It
also shows that the "as written" timing ends insolvent on the same code.

## Rounding

- Borrower interest rounds **up**, lender interest rounds **down**. In FHE, round
  up by adding `divisor - 1` before the scalar division.
- Rounding borrower interest down would lose less than 1 micro-USD per accrual.
  At one tick per 5 minutes that is under $0.11 per position per year, and a debt
  of about $2 or less at 5% would never accrue anything.
- Split: `reserve = floor(10%)`, `keeper = floor(5%)`, `lenders = rest`, so the
  three parts always add up exactly (T-28).

## What the margin does not cover

- **The idle yield has to be real.** `TBillLedger` is a mock: an index that rises
  does not create tokens. Someone must pre-fund it, or withdrawals will fail.
- **The idle money has to be in the ledger.** At 0% utilisation the 3.25% tier
  stays solvent only if at least 93% of idle money (3.25 / 3.5) earns the yield.
  Move it at every supply, withdraw, borrow and repay, not only on `tick`.
- **The ledger index must compound.** A straight line `1 + 0.035 * t` from
  deployment pays `3.5% / (1 + 0.035 * t)` on current value, which falls under
  3.25% after about 2.2 years.
- **Bad debt.** Lenders are credited interest that has accrued, not interest that
  was paid. A default is covered by the reserve and by the unbooked surplus, both
  of which start at zero.
- **The surplus above the lender tier is not booked anywhere.** Spec 6.7 says it
  goes to the reserve; computing that amount would need one more encrypted
  calculation per checkpoint. Recommendation: leave it in the pool as an unbooked
  buffer and book only the 10% to `reserveFund`.
- **Cash is not guaranteed.** Solvent does not mean liquid: `withdrawSupply` pays
  `min(amount, balance, cash)` as spec 6.7 says.

## Problems found in the spec

1. **Empty pool gives the top rate.** `b1` and `b2` use `>=`. With
   `totalSupplied = 0` and `totalDebt = 0`, `0 >= 0` is true, so the pool starts
   at 12% / 7%. Use `FHE.gt`. This also matches the spec text "≤50%, 50–80%,
   >80%", which the `>=` code contradicts at exactly 50% and 80%. All numbers
   above assume `gt`; with `gte` the worst points and margins are the same.
2. **Two different lender formulas.** Spec 6.7 says both "3.5% plus 85% of
   borrower interest above 3.5%" and "(borrower interest * 85% + idle interest) /
   totalSupplied". They are not equal. This document uses the tiers of option (a).
3. **The order in spec 6.6** accrues, then refreshes, and nothing requires
   `supply`, `withdrawSupply`, `borrow`, `repay` or the sales inside `tick` to
   checkpoint first. All of them must.
4. **Privacy leak (not a solvency issue).** Anyone with a small position can read
   the current rate. By changing their own supply or borrow and watching for the
   tier to flip, they can search for the exact points where `debt = 50%` and
   `debt = 80%` of supply, and solve for both totals. This contradicts "no number
   about the pool is public" (spec 1.3). Possible mitigations, not evaluated:
   refresh the rate at most once per epoch, or state the leak in `privacy.md`.
