# Slither

Run with `npm run slither` (setup steps are at the top of `scripts/quality/slither.mjs`). CI runs the same
command. Versions are pinned in `scripts/quality/slither-requirements.txt`; solc is 0.8.27.

Scope: every contract in `contracts/` except `contracts/prototypes/`. Findings inside `node_modules` are
filtered out. The run fails when a High or Medium finding appears that is not in
`scripts/quality/slither-accepted.json`, or appears more often than accepted there.

## Result on 2026-12-26

52 results from 102 detectors. 32 are High or Medium; none led to a code change. 3 are High (`weak-prng`),
29 Medium. The other 20 are Low or Informational (`timestamp`, `low-level-calls`) and are not gated: the
contracts compare `block.timestamp` by design, and the one low-level call is the `staticcall` that turns an
oracle revert into "price not valid".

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
| unused-return | `DemoMarketMaker.sell` | 6 | allowTransient returns its input handle. The refund transfer is at most the amount just received, so an all-or-nothing ERC-7984 transfer of it cannot fail. |
| unused-return | `DemoMarketMaker.constructor` | 1 | wrap(this, 0) only initialises the balance; the returned zero is not needed. |
| unused-return | `DemoMarketMaker.netPriceCents` | 1 | Only price and valid are used. Whether the price may be sold at (confirmed, open market) is the vault's decision. |
| unused-return | `TBillLedger.accrue` | 2 | allowTransient returns its input handle. The ledger holds everything funded and never owes more than that, so the transfer cannot fail. |
| unused-return | `TBillLedger.fund` | 1 | wrap mints what was just pulled; the returned handle is not needed. |

These are explanations, not an audit. No contract in this repository has been audited.
