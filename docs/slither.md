# Slither

Run with `npm run slither` (setup steps are at the top of `scripts/quality/slither.mjs`). CI runs the same
command. Versions are pinned in `scripts/quality/slither-requirements.txt`; solc is 0.8.27.

Scope: every contract in `contracts/` except `contracts/prototypes/`. Findings inside `node_modules` are
filtered out. The run fails when a High or Medium finding appears that is not in
`scripts/quality/slither-accepted.json`, or appears more often than accepted there.

## Ignored by rule

`unused-return` on `FHE.allow`, `FHE.allowThis` and `FHE.allowTransient` is not counted: they return the
handle they were given.

## Result on 2026-12-30

No High or Medium finding led to a code change. After the rule above, 36 High and Medium
findings remain, all accepted below; the 3 High ones are `weak-prng`. Low and Informational findings
(`timestamp`, `low-level-calls` and the like) are not gated.

The table first listed the run of 2026-12-26. Six findings came with code added after it (closed-market
lending, D38, and the price board); they were examined on 2026-12-30 and are false positives. The entry for
`LendingLib.accrueLender` was removed: the finding no longer occurs.

## High and Medium findings

| Detector | Where | Count | Why it is accepted |
|---|---|---|---|
| weak-prng | `UsEquityCalendar.strictTargetActive` | 1 | Calendar arithmetic (time of day, weekday) on block.timestamp. Nothing random is derived from it. |
| weak-prng | `UsEquityCalendar._session` | 1 | Calendar arithmetic (time of day, weekday) on block.timestamp. Nothing random is derived from it. |
| weak-prng | `UsEquityCalendar._secondsToClose` | 1 | Calendar arithmetic (time of day, weekday) on block.timestamp. Nothing random is derived from it. |
| divide-before-multiply | `UsEquityCalendar.openSecondsSince` | 3 | since / 86400 floors to the UTC day on purpose; the multiplication rebuilds that day's midnight. |
| divide-before-multiply | `UsEquityCalendar._yyyymmdd` | 5 | Gregorian calendar conversion that relies on flooring division; the calendar tests compare it with reference vectors. |
| divide-before-multiply | `TBillLedger.fund` | 1 | used is rounded down to a multiple of rate first, so used / rate is exact. |
| incorrect-equality | `VenusPriceSource._assess` | 1 | cents == 0 is the intended test for a price that rounds to nothing. |
| incorrect-equality | `UsEquityCalendar._isHoliday` | 2 | Exact match of a calendar date, weekday or mode; none of these values can be nudged by a balance. |
| incorrect-equality | `UsEquityCalendar.isCovered` | 1 | Exact match of a calendar date, weekday or mode; none of these values can be nudged by a balance. |
| incorrect-equality | `UsEquityCalendar.inPreCloseWindow` | 2 | Exact match of a calendar date, weekday or mode; none of these values can be nudged by a balance. left == 0 means the market is not open. |
| incorrect-equality | `UsEquityCalendar._isEarlyClose` | 1 | Exact match of a calendar date, weekday or mode; none of these values can be nudged by a balance. |
| incorrect-equality | `UsEquityCalendar.strictTargetActive` | 1 | Exact match of a calendar date, weekday or mode; none of these values can be nudged by a balance. |
| incorrect-equality | `UsEquityCalendar._session` | 1 | Exact match of a calendar date, weekday or mode; none of these values can be nudged by a balance. |
| unused-return | `DemoMarketMaker.sell` | 1 | The refund transfer is at most the amount just received, so an all-or-nothing ERC-7984 transfer of it cannot fail. |
| unused-return | `DemoMarketMaker.constructor` | 1 | wrap(this, 0) only initialises the balance; the returned zero is not needed. |
| unused-return | `DemoMarketMaker.netPriceCents` | 1 | Only price and valid are used. Whether the price may be sold at (confirmed, open market) is the vault's decision. |
| unused-return | `TBillLedger.accrue` | 1 | The ledger holds everything funded and never owes more than that, so the transfer to the vault cannot fail. |
| unused-return | `TBillLedger.fund` | 1 | wrap mints what was just pulled; the returned handle is not needed. |
| unused-return | `LendingLib.supply` | 1 | ledger.accrue() returns the new index; the vault reads ledger.index() when it needs it. |
| unused-return | `LendingLib.withdrawSupply` | 1 | ledger.accrue() returns the new index; the vault reads ledger.index() when it needs it. |
| unused-return | `VigilVault.constructor` | 2 | wrap(this, 0) only initialises the balances; the returned zero is not needed. |
| divide-before-multiply | `UsEquityCalendar.previousSessionClose` | 1 | The division floors to the New York day on purpose; the multiplication rebuilds that day's midnight. |
| incorrect-equality | `UsEquityCalendar.currentSessionClose` | 1 | left == 0 is the marker for a closed market, computed from the timestamp and constants; no balance can nudge it. |
| incorrect-equality | `PriceBoard.getPrice` | 1 | updatedAt == 0 means nothing was ever posted; post() only sets it to block.timestamp. |
| uninitialized-local | `PositionLib.withdrawStock` | 2 | cents and capped start at 0 and false on purpose and stay so without a usable price; cents == 0 then releases shares only without debt (D22). |
| uninitialized-local | `PositionLib.withdrawSavings` | 1 | cents starts at 0 on purpose and stays 0 without a usable price; cents == 0 then pays only an owner without debt (D38). |

These are explanations, not an audit. No contract in this repository has been audited.
