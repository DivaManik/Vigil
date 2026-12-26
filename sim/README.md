# sim: pool solvency check and "Vigil vs plain loan"

Plaintext TypeScript with integer (`bigint`) arithmetic. No FHE, tokens, contracts
or chain calls. Needs Node 22.18 or later and no packages.

```
cd sim
npm test          # all tests
npm run solvency  # tables behind ../docs/rates.md
npm run simulate  # every scenario and rule variant
```

| File | Content |
|---|---|
| `src/rates.ts`, `src/pool.ts` | Borrow curve, lender tiers, 85/10/5, pool over time |
| `src/vigil.ts` | One position and one `tick`, following spec 6.6 |
| `src/scenario.ts` | Daily loop and the plain loan |
| `data/` | TSLA daily prices, source and licence in `data/README.md` |

## Setup of the comparison

- Both sides: 100 shares, the same debt at 30%, 40% or 50% of the share value,
  opened at the first close. The borrowed cash is spent elsewhere and left out.
- Equity = shares x price + savings - debt, shown as % of starting equity.
- Borrow APR 7% on both sides (in Vigil the real rate is secret and depends on the
  pool). Savings earn 3.5%. `DemoMarketMaker` spread 0.5% (the spec gives none).
- Vigil: Balanced, lock trigger 20%, lock share 30%.
- Plain loan: liquidation above 70%, penalty 10%, close factor 50%. The close
  factor is an assumption (neither the spec nor the task gives one). The borrower
  never acts.
- Keeper: on each day it ticks at the closing price until nothing changes, once
  in the session, once in the pre-close window, once after the close.
- Scenario windows were fixed before looking at any result.

## Results

Spec 6.6 as written. "Vigil - plain" is the difference in final equity, in USD,
on a position that starts at 100 shares.

| Scenario (TSLA close) | Start LTV | Vigil | Plain | Vigil - plain | Vigil shares left | Plain shares left | Plain penalties |
|---|---|---|---|---|---|---|---|
| 2022 crash, 2021-11-04 to 2023-01-03 (409.97 to 108.10) | 30% | 9.1% | 1.9% | +2,074 | 42.4 | 12.8 | 1,242 |
| | 40% | 8.5% | 1.3% | +1,772 | 33.7 | 8.0 | 1,677 |
| | 50% | 8.4% | 0.9% | +1,541 | 27.8 | 4.9 | 2,073 |
| Calendar 2022 (399.93 to 123.18) | 30% | 12.0% | 4.3% | +2,166 | 43.7 | 22.8 | 1,118 |
| | 40% | 11.1% | 1.7% | +2,263 | 34.7 | 7.6 | 1,619 |
| | 50% | 11.1% | 1.1% | +1,985 | 28.8 | 4.6 | 2,015 |
| 2021 run-up then crash, 2021-01-04 to 2022-12-30 | 30% | 35.8% | 17.1% | +3,177 | 80.1 | 57.7 | 419 |
| | 40% | 31.6% | 9.3% | +3,265 | 60.0 | 22.3 | 976 |
| | 50% | 25.7% | 6.5% | +2,342 | 40.7 | 13.5 | 1,302 |
| 2024-25 crash, 2024-12-17 to 2025-04-08 (479.86 to 221.86) | 30% | 26.4% | 22.3% | +1,389 | 70.2 | 100.0 | 0 |
| | 40% | 24.6% | 11.1% | +3,892 | 56.1 | 36.5 | 1,462 |
| | 50% | 24.4% | 6.9% | +4,182 | 46.3 | 21.3 | 2,125 |
| Same crash plus recovery, to 2025-12-31 (449.72) | 30% | 73.0% | 87.8% | **-4,978** | 70.2 | 100.0 | 0 |
| | 40% | 68.0% | 39.0% | +8,333 | 56.1 | 36.5 | 1,462 |
| | 50% | 67.3% | 26.5% | +9,801 | 46.3 | 21.3 | 2,125 |
| 2023 rally, 2023-01-03 to 2023-07-18 (108.10 to 293.34) | 30% | 312.9% | 343.2% | **-2,287** | 76.4 | 100.0 | 0 |
| | 40% | 347.8% | 383.0% | **-2,287** | 76.4 | 100.0 | 0 |
| | 50% | 368.5% | 438.9% | **-3,807** | 69.3 | 100.0 | 0 |
| Full 2021-2025 (243.26 to 449.72) | 30% | 185.1% | 122.1% | +10,727 | 75.8 | 57.7 | 419 |
| | 40% | 161.4% | 57.0% | +15,238 | 60.0 | 22.3 | 976 |
| | 50% | 131.3% | 41.0% | +10,986 | 40.7 | 13.5 | 1,302 |

How to read this honestly:

- **Vigil does worse** when the price rises (the lock sells shares on the way up)
  and when a fall stops before the plain loan is liquidated and then recovers
  (Vigil has already sold). The 30% row of the recovery scenario is that case.
- **Vigil does not protect against the price falling.** In 2022 it still ends
  with about 8-12% of the starting equity. What it avoids is the penalty and the
  forced sale near the bottom.
- Much of the difference comes from Vigil reducing leverage early. A plain
  borrower who repaid or sold by hand would narrow the gap; this one never acts.
- The emergency layer (F-09) never fired: no daily close moved a defended vault
  from above 1.4 to below 1.05.

`npm run simulate` also prints three variants: gross-up sale sizing (see below),
weekend target only before weekends and holidays, and one tick per phase. None
changes which side wins in any row. It prints caution, spread and APR
sensitivities for the 2022 crash.

## Problems and ambiguities in spec 6.6

The simulation follows the pseudocode as written unless a variant says otherwise.

1. **The sale does not reach the target.** `sellNeed = stockFor(rest)` sells
   `need` dollars of shares, but selling also removes collateral. A vault at HF
   0.98 ends near 1.2 instead of 1.7, which contradicts F-09 and T-11. Correct
   amount: `rest x target / (target x (1 - spread) - LT)`. The divisor is public
   for each caution choice, so it works with `select` like `maxSafeDebt`. Test:
   `SPEC BUG` in `test/vigil.test.ts`; fix: `sellSizing: "gross-up"`.
2. **No clamp to the shares held.** An ERC-7984 transfer larger than the balance
   moves 0 (spec fact 11), so a deeply under-water vault would sell nothing. Use
   `FHE.min(sell, p.stock)`.
3. **"At most 5% per tick" limits nothing.** `tick` is permissionless with no
   minimum interval. In the 2022 window at 50% LTV three ticks in a row sell
   12.9% of the shares. A real limit needs a per-position cooldown.
4. **`closesWithin(4h)` is true every trading day**, for 4 of the 6.5 session
   hours. So the "weekend" target (1.6 for Balanced) is the threshold every
   afternoon, and `borrow` is blocked then. Should it mean only before a weekend
   or holiday?
5. **The 60% borrow limit is above what the robot tolerates.** Balanced defends
   above 50% LTV (43.75% near the close). Borrowing the maximum gets shares sold
   at once.
6. **`anchorValue` is undefined on deposit and withdraw.** If a deposit leaves it
   unchanged, the deposit looks like a price gain and the lock sells the new
   shares. After defence sales it stays high, so the lock needs a much bigger
   rise. An anchor **price** per share (compare `price` with `anchor x trigger`,
   gain = `stock x (price - anchor)`) avoids both.
7. **The lock lowers the health factor** (it sells collateral into savings and
   repays nothing), so it can be followed by a defence from those savings. It
   also has no `open` check, so it can sell while the market is closed.
8. **`_code()` is not defined** when several things happen in one tick. Used here:
   emergency 5, sale 4, savings 3 (only the weekend target was breached) or 2,
   lock 1; 6 when the market is closed and savings fall short.
9. **Oracle jump limit.** TSLA closed -15.4% on 2025-03-10 and +22.7% on
   2025-04-09. A limit below that would make `tick` do nothing on the days it
   matters. The simulation does not apply a limit.
10. **Bad debt** (`_coverBadDebtFromReserve`, "shares gone or locked") is not
    precise enough to implement and is not simulated; no scenario reached it.

## Limits

- **Daily closes hide intraday moves.** The largest overnight gap in the data is
  -10.8% (2024-08-05) and the lowest point below a previous close -17.7%
  (2025-06-05). Real liquidations and real keeper sales would happen inside the
  day, at other prices.
- Sales always fill at the oracle price minus the spread, in any size.
- One position; the pool, keeper fees, gas, taxes and stale or missing oracle
  prices are not modelled.
- `SHARE` assumes a wrapper with 6 decimals. Confirm with `decimals()`.
- The price data comes from a community database and is not verified against an
  exchange.

## For T-24 (contract equivalence)

Not done: there is no contract yet. `tick(vault, market, rules)` is the function
to compare. The contract must round the same way: borrower interest up; savings
interest, `maxDebt`, the 5% cap, lock value and lock shares down; `stockFor(rest)`
down as written, or the gross-up formula rounded up.
