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
- **D34:** while the savings ledger is not accruing, lender tiers are 0 / 2.75 / 7%.
  Borrower rates do not change.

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
one year, borrower accrued first. Interest 108,001 plus idle yield about 3,500,
minus 69,996 to lenders, 10,800 to the reserve and 5,400 to the keeper fund,
leaves a buffer of 25,305.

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

Keep two running totals of rate x time, in units of 2^-52 of principal (D33):

```
_checkpoint()                      // FIRST step of every state-changing call
  span = now - lastCheckpoint      // plaintext
  borrowAcc += borrowApr * (span * 14281)     // ceil(2^52 / (10000 * 31536000))
  lenderAcc += lenderApr * (span * 14280)     // floor of the same; paused tier if yield ran out (D34)
  lastCheckpoint = now

accrueBorrower(p)                  // after _checkpoint
  interest = (p.debt    * (borrowAcc - p.borrowSnap) + 2^52 - 1) >> 52      // up
accrueLender(a)
  interest = (a.balance * (lenderAcc - a.lenderSnap)) >> 52                 // down

_refreshRate()                     // LAST step, after totals have changed
  borrowApr and both lender rates = select from the same two comparisons
```

- Both rates come from the same comparison of the same totals, so every second is
  charged and paid at the same tier, however late the accrual happens.
- No division by any number on a ciphertext: the divisor is folded into the unit.
- The borrower unit is rounded up and the lender unit down, so both roundings
  favour the pool. One shared unit would overpay lenders.
- Ranges: `1200 * 14281 * 100 years` is about 5.4e16, well inside euint64.
  `debt * delta` stays euint128.

Tier changes between two accruals are then exact: the accumulator already holds
the time spent in each tier. A tier that drifts over an edge only because
interest accrued keeps its old rate until the next checkpoint. Both sides keep
the same old rate, and `_refreshRate` at the end of each accrual closes it.

`sim/test/pool.test.ts` checks 300 random histories of lender, borrower, savings
and ledger operations with gaps of up to 120 days: every savings and pool-cash
claim has a token behind it, and the buffer is never short by more than $0.10 of
rounding. It also shows that the "as written" timing ends insolvent.

## Rounding

Every rounding favours the pool: borrower interest up, lender interest down,
reserve and keeper shares down, savings values and credits down, savings burns up.
The factors, bounds and error of each are in `docs/vault-spec.md` section 1.1.

- Borrower interest rounds **up**: rounding down would lose under 1 micro-USD per
  accrual, and a debt of about $2 or less would never accrue at 5%.
- Split: `reserve = (i * 104857) >> 20`, `keeper = (i * 52428) >> 20`, `lenders =
  rest`, so the three parts always add up exactly (T-28).

## When the yield is paused (D34)

The ledger pays yield only while it is funded. Without it idle money earns nothing,
so borrower interest has to cover the lenders alone:

| Utilisation | Worst income after split | Paused lender tier | Margin |
|---|---|---|---|
| up to 50% | 0% (nobody borrows) | 0% | 0 |
| above 50% to 80% | 0.85 * 0.5 * 7 = 2.975% | 2.75% (compounds to 2.79%) | 22 bps |
| above 80% | 0.85 * 0.8 * 12 = 8.16% | 7% (compounds to 7.26%) | 116 bps |

**The switch.** Running out is not a transaction, so the rate chosen at the last
refresh may not run on. Every checkpoint instead asks whether the index is still
below the ceiling seen at the previous checkpoint (`docs/vault-spec.md` section 3).
If not, the whole span is paid at the paused tier. This also covers funding that ran
out and was refilled between two calls. Lenders return to 3.25 / 4.5 / 7% by
themselves, from the second checkpoint after the funding.

`sim/test/pool.test.ts` shows: pause, funding and return at 0%, just above 50% and
just above 80% with daily lender accrual; no call for 200 days across the end of the
funding; funding between two calls; 300 random histories with the funding running
out and returning. Two simpler rules fail there: keeping the rate set at the last
call, and asking only whether the ledger is accruing now.

Borrowers' savings are safe during a pause but do not grow.

## What the margin does not cover

- **The idle yield has to be real.** `TBillLedger` is a mock: an index that rises
  does not create tokens. Only cUSDC the vault holds, plus what `accrue()` would
  send from the ledger's funding, counts (D33).
- **Unused shares hide shortfalls.** The ledger pays for `capShares`, so the vault
  holds more than the yield of its own shares. The tests leave that part out.
- **The index the vault values with moves in steps** of 2^-19, about every 29
  minutes at 3.5%, and only as far as `accrue()` was called. Pool cash readable by
  `borrow` and `withdrawSupply` can lag by that much.
- **3.5% is the yearly growth of the index**, compounded every second, which is a
  log rate of 3.44%. The lowest income above is then 3.50% a year against a
  compounded 3.31% lender tier, and tier 1 earns about 4.70% against 4.61%.
- **Bad debt.** Lenders are credited interest that has accrued, not interest that
  was paid. A default is covered by the reserve (D17) and by the buffer, both of
  which start at zero.
- **Cash is not guaranteed.** Solvent does not mean liquid: `withdrawSupply` pays
  `min(amount, balance, cash)`.

## The privacy leak (D11)

Claim: **No pool number is ever published.**

Leaks (D36): anyone can learn the current rate tier: opening an empty vault is enough
to be allowed to read the rate, and the tier shows whether use of the pool is up to
50%, 50% to 80%, or above 80%. Estimating the totals takes many visible, paid
transactions. A lender whose withdrawal is cut short, or a borrower with enough
collateral, can also learn how much free cash the pool holds at that moment (D29). A
keeper that was due a fee and got none learns that the keeper fund is nearly empty.

No admin may decrypt the reserve or keeper funds either (D23). The reserve is
calibrated by simulation; how to audit it without breaking the claim is an open
design question for `docs/mainnet-plan.md`.

## How spec v3 differs

1. `>=` in `b1` and `b2` made an empty pool read as above 80% (now `>`, D9).
2. It gave two lender formulas; the tiers are the only one now (D8).
3. Its order accrued before checkpointing anything (now D7).
