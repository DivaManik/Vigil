# Interest rates and pool solvency

Covers spec 6.7 as changed by D7 to D11 (`docs/decisions.md`), F-14 to F-17,
T-19, T-27, T-28. Every number here is printed or asserted by the code in `sim/`:

```
cd sim
npm test          # rate, pool and simulation tests
npm run solvency  # the tables below
```

This is a plaintext integer model of the arithmetic. It does not run FHE or any
contract. The contract still needs its own T-27 with mock decryption.

## Rules (decided)

| Utilisation | Borrow APR | Lender tier | Margin at worst point |
|---|---|---|---|
| up to 50% | 5% | **3.25%** | 25 bps (at 0%) |
| above 50% to 80% | 7% | **4.50%** | 22 bps (just above 50%) |
| above 80% | 12% | **7.00%** | 186 bps (just above 80%) |

Margins are after the 85/10/5 split, in percentage points of the supplied amount
per year (100 bps = 1 point).

- **D7:** two encrypted rate accumulators, checkpointed first, rate refreshed last.
- **D8:** tiers 3.25 / 4.5 / 7%. Below 50% use a lender earns less than the 3.5%
  the savings ledger pays.
- **D9:** both thresholds use strict `>`.
- **D10:** the surplus above the lender tier stays in the pool, unbooked.
- **D11:** the rate refreshes on every change; the leak is disclosed (below).

The example tier of spec v3, 3.5%, is break-even on paper and loses money once
lender interest compounds.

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

| Worst point | Income before split | Income after split | Spec v3 L | Margin | Decided L | Margin |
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
| decided 0 | 3.25% | 3.31% | 3.50% |
| 1 | 4.50% | 4.61% | 4.72% |
| 2 | 7.00% | 7.26% | 8.86% |

The `sim/test/pool.test.ts` counterexample accrues one lender daily for a year at
0% utilisation: the spec v3 tier ends with a negative surplus, 3.25% does not.

T-27 in the model: each decided tier, at both ends of its range, stays solvent for
a year with the lender accrued daily and the borrower never accrued.

## The unbooked buffer (D10)

```
pool cash + debts  =  lender balances + reserveFund + keeperFund + buffer
```

`reserveFund` receives exactly 10% of borrower interest and `keeperFund` 5%.
Everything else the pool earns above the lender tier is the buffer: it is in the
pool's cash, belongs to no account, and is not an encrypted variable. It grows each
year by `income(u) - L(u)` of the supplied amount:

| Utilisation | 0% | 25% | 50% | just above 50% | 80% | just above 80% | 100% |
|---|---|---|---|---|---|---|---|
| Buffer per year, % of supplied | 0.25 | 0.43 | 0.62 | 0.22 | 0.96 | 1.86 | 3.20 |

Example, checked in `sim/test/pool.test.ts`: 1,000,000 supplied, 900,000 borrowed,
one year, borrower accrued first. Interest 108,000 plus idle yield 3,500, minus
70,000 to lenders, 10,800 to the reserve and 5,400 to the keeper fund, leaves a
buffer of 25,300.

The solvency test is therefore: buffer never below zero. The buffer starts at zero
and absorbs rounding, compounding and, after the reserve, bad debt on paper.

## Timing: delays between ticks and tier changes

### What goes wrong as written in spec v3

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

### The rule: two encrypted rate accumulators (D7)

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
  was paid. A default is covered by the reserve (D17) and by the buffer, both of
  which start at zero.
- **Cash is not guaranteed.** Solvent does not mean liquid: `withdrawSupply` pays
  `min(amount, balance, cash)`.
- **A tick split over transactions.** Refreshing the rate has to happen in every
  transaction that changes totals (`docs/vault-spec.md` section 2).

## The privacy leak (D11)

Claim: **No pool number is ever published.**

Leak: a participant who moves enough of their own money can learn whether use of
the pool is above 50% or 80%, and with many probing transactions, estimate the
totals. Each probe is a visible, paid transaction. A lender whose withdrawal is
cut short, or a borrower with enough collateral, can also learn how much free cash
the pool holds at that moment (D29).

No admin may decrypt the reserve or keeper funds either (D23). The reserve is
calibrated by simulation; how to audit it without breaking the claim is an open
design question for `docs/mainnet-plan.md`.

## How spec v3 differs

1. `>=` in `b1` and `b2` made an empty pool read as above 80% (now `>`, D9).
2. It gave two lender formulas; the tiers are the only one now (D8).
3. Its order accrued before checkpointing anything (now D7).
