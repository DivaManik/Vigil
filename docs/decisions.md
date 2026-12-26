# Decisions that change the build spec

The spec file is not edited. Where this file and the spec differ, this file applies. Decisions D1 to D3 were made by the owner on 2026-12-26 and passed on by the coordinator. "Why" lines marked *(implementer)* are the implementer's explanation, not the owner's words.

## D1. Pre-close window: 1 hour daily, 4 hours before a long close

**Decision.** `dailyWindowH = 1` and `longCloseWindowH = 4` replace the single `weekendWindowH = 4`. A long close is one whose next open is more than 24 hours later (weekend or holiday). The calendar picks the window for the next close. An early close before a long gap uses 4 hours. The vault calls `inPreCloseWindow()`.

**Why.** *(implementer)* A 4 hour window before every daily close left borrowing open only from 09:30 to 12:00 New York. An overnight gap is short; a weekend is long.

**Consequences.**
- An early close at 13:00 before a long gap is inside the window for the whole session, so there is no borrowing that day.
- After the last session of 2027 the next open is unknown and counts as long.
- Both lengths are constructor arguments (`contracts/config/bsc-mainnet.json`).
- `closesWithin(hours)` is removed, so the vault cannot apply one window to every close by mistake.

**Changes spec:** 4 F-03 and F-10 ("jendela N jam"), 6.1 (`closesWithin(h)` becomes `inPreCloseWindow()`), 6.3 (`weekendWindowH 4`), 6.6 (`nearClose = calendar.inPreCloseWindow()`), 11 T-13 and T-18.

## D2. Jump guard: 10 minutes, and it depends on the action

**Decision.** `read()` returns the latest price, `valid` and `confirmed`. A move of more than 15% is valid but unconfirmed until seen again at least 10 minutes later. A zero, reverted or out-of-range price is not valid.

| Vault action | needs `valid` | needs `confirmed` |
|---|---|---|
| Defence layer 1 (repay from savings) | yes | no |
| Defence layers 2 and 3 (sell shares) | yes | yes |
| `borrow`, `withdrawStock`, profit lock | yes | yes |

**Why.** *(implementer)* Layer 1 only moves the owner's savings onto the owner's debt, so acting fast is cheap. Selling shares and releasing money cannot be undone, so they wait.

**While the price keeps moving during the wait:**
- The wait starts at the first read outside the band. The first read at least 10 minutes later that is still outside on the same side is confirmed, at whatever price it then shows. A continuing crash therefore cannot postpone confirmation.
- A read back inside the band confirms that price and ends the wait.
- A read outside the band on the other side starts a new wait. A price that keeps flipping between +15% and −15% stays unconfirmed; there is no direction to confirm.
- Reads that are not valid change nothing.

**Accepted limits.**
- A single bad print that arrives after the 10 minutes, on the same side, is confirmed.
- The price is only sampled when `read()` is called. A wait left open during a gap in calls is confirmed by the next read on the same side.
- With a keeper loop of 5 minutes, confirmation lands 10 to 15 minutes after the first read.
- The guard compares with the last confirmed read. Slow drift passes.

**Demo mode.** The override is applied after the guard, so a demo −30% is confirmed at once and can show layers 1, 2 and 3.

**Changes spec:** 6.1 (`VenusPriceSource`), 6.6 (`(price, ok)` becomes `(price, valid, confirmed, possiblyStale)`; layer 1 must not return early on an unconfirmed price), 6.8 item 11, 11 T-17.

**New wording for 6.8 item 11:** a price that is not valid causes no action; a valid but unconfirmed price allows only defence layer 1; `possiblyStale` blocks `borrow`, `withdrawStock` and profit lock.

**New expectation for T-17:** after a jump over 15%, layer 1 acts, layers 2 and 3, `borrow`, `withdrawStock` and lock do not, and 10 minutes later they can.

## D3. Stale price: Venus's revert, plus a heuristic

**Decision.** A Venus revert is "not valid", as before. In addition, `possiblyStale` is set when the price has not changed during more than `maxUnchangedOpenSeconds` of open US market time. It blocks `borrow`, `withdrawStock` and lock, not layer 1. It is switched off (0) on testnet, where the price is a fixed $400.

**This is a heuristic. It is never proof that a price is fresh.** `IResilientOracle.getPrice` has no timestamp, and Venus's TSLAB feeds refuse contract callers. A price that changes can still be old, and an unchanged price can be current.

**Behaviour.**
- Only real NYSE session time counts; nights, weekends, holidays and demo session overrides do not. The calendar computes it from timestamps, looking back at most 30 days.
- "Last changed" is when this contract first saw the current value, recorded by `read()`.
- After a gap in calls: a price that changed meanwhile starts counting from the next `read()`, so the flag can be late. A price that reads the same as before counts the whole gap, including a change that reverted unseen.
- Any change, however small, clears the flag.

**Values.** Mainnet 7200 (2 hours) in `bsc-mainnet.json`. The number was chosen by the implementer and is not calibrated against feed history. Testnet deployment must pass 0.

**Changes spec:** 6.1, 6.6, 6.8 item 11, 11 T-16.

## Not decided

- Whether `possiblyStale` also blocks defence layers 2 and 3. D3 names only `borrow`, `withdrawStock`, lock (blocked) and layer 1 (not blocked).
- Spec 6.6 uses the weekend health target whenever the market is closed, which includes every ordinary night. D1 does not say whether that stays.

## Related facts (implementer, 2026-12-26)

- `forceSession` has a third mode, `ClosingSoon`, to demonstrate F-10. The calendar reports closed outside 2026 and 2027. The coordinator accepted both.
- How Venus validates across sources: with an enabled pivot it returns the main price if it validates against the pivot, otherwise the fallback if it validates against the pivot, otherwise the main if it validates against the fallback, otherwise it reverts. Source: https://docs-v4.venus.io/technical-reference/reference-oracle/resilient-oracle
