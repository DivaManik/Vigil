# Decisions that change the build spec

The spec file is not edited. Where this file and the spec differ, this file applies. Project decisions, made by the spec author under the owner's delegation (2026-12-26), and passed on by the coordinator. "Why" lines marked *(implementer)* are the implementer's explanation, not the spec author's words.

## D1. Pre-close window: 1 hour daily, 4 hours before a long close

**Decision.** `dailyWindowH = 1` and `longCloseWindowH = 4` replace the single `weekendWindowH = 4`. A long close is one whose next open is more than 24 hours later (weekend or holiday). The calendar picks the window for the next close. An early close before a long gap uses 4 hours. The vault calls `inPreCloseWindow()` to block borrowing; which health target applies is set by D5.

**Why.** *(implementer)* A 4 hour window before every daily close left borrowing open only from 09:30 to 12:00 New York. An overnight gap is short; a weekend is long.

**Consequences.**
- An early close at 13:00 before a long gap is inside the window for the whole session, so there is no borrowing that day.
- After the last session of 2027 the next open is unknown and counts as long.
- Both lengths are constructor arguments (`contracts/config/bsc-mainnet.json`).
- `closesWithin(hours)` is removed, so the vault cannot apply one window to every close by mistake.

**Changes spec:** 4 F-03 and F-10 ("jendela N jam"), 6.1 (`closesWithin(h)` becomes `inPreCloseWindow()`), 6.3 (`weekendWindowH 4`), 6.6 (`nearClose = calendar.inPreCloseWindow()`; see D5 for the health target), 11 T-13 and T-18.

## D2. Jump guard: 10 minutes, and it depends on the action

**Decision.** `read()` returns the latest price, `valid` and `confirmed`. A move of more than 15% is valid but unconfirmed until seen again at least 10 minutes later. A zero, reverted or out-of-range price is not valid.

| Vault action | needs `valid` | needs `confirmed` |
|---|---|---|
| Defence layer 1 (repay from savings) | yes | no |
| Defence layers 2 and 3 (sell shares) | yes | yes (see D4 for a possibly stale price) |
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

**Decision.** A Venus revert is "not valid", as before. In addition, `possiblyStale` is set when the price has not changed during more than `maxUnchangedOpenSeconds` of open US market time. It blocks `borrow`, `withdrawStock` and lock, not layer 1; D4 covers layers 2 and 3. It is switched off (0) on testnet, where the price is a fixed $400.

**This is a heuristic. It is never proof that a price is fresh.** `IResilientOracle.getPrice` has no timestamp, and Venus's TSLAB feeds refuse contract callers. A price that changes can still be old, and an unchanged price can be current.

**Behaviour.**
- Only real NYSE session time counts; nights, weekends, holidays and demo session overrides do not. The calendar computes it from timestamps, looking back at most 30 days.
- "Last changed" is when this contract first saw the current value, recorded by `read()`.
- After a gap in calls: a price that changed meanwhile starts counting from the next `read()`, so the flag can be late. A price that reads the same as before counts the whole gap, including a change that reverted unseen.
- Any change, however small, clears the flag.

**Values.** Mainnet 7200 (2 hours) in `bsc-mainnet.json`. The number is not calibrated against feed history (D6). Testnet deployment must pass 0.

**Changes spec:** 6.1, 6.6, 6.8 item 11, 11 T-16.

## D4. A possibly stale price caps the emergency sale

**Decision.** `possiblyStale` does not block layers 2 and 3. While it is set, layer 3 is limited to the same 5% cap as layer 2, so the tick reports code 4, not code 5.

**Why.** Layer 3 sizes its sale from the price, and an old price could make it sell far too much.

**Changes spec:** 4 F-09, 6.6 (`sell` must use the capped amount when `possiblyStale`), 6.8 item 3, 6.8 item 11, 11 T-11.

## D5. The weekend health target belongs to long closes only

**Decision.** The weekend target applies in the 4 hour window before a long close and during the long close itself. Ordinary nights and the 1 hour daily window use the normal defend target. Selling still needs an open market. Borrowing is still blocked in both windows and whenever the market is closed. Code 3 appears only when the stricter target triggered the action. Its text becomes: "Long market close ahead or under way — vault made safer."

**For the vault.**
- Health target: `calendar.strictTargetActive() ? weekendHF : defendHF`.
- Borrow blocked: `!calendar.isOpen() || calendar.inPreCloseWindow()`.
- `strictTargetActive()` is also true outside 2026-2027, where the calendar reports closed.

**Demo.** `forceSession` offers `Open`, `Closed`, `ClosingSoonDaily` and `ClosingSoonLong`; only `ClosingSoonLong` turns the strict target on (owner checklist item 19). `Closed` shows an ordinary closed market. Overrides still expire after 1 hour and revert when `demoMode` is false.

**Changes spec:** 4 F-10, 6.1 (adds `strictTargetActive()`), 6.6 (`guardHF = strictTargetActive ? wk : def`, replacing `(nearClose || !open) ? wk : def`), 10 (`/history` text for code 3), 11 T-13.

## D6. The 2 hour stale limit is uncalibrated

**Decision.** Keep 2 hours of open-market time, labelled uncalibrated.

**Calibration means:** measure over several weeks how long the mainnet price normally stays unchanged in open sessions, then set the limit comfortably above the longest normal gap.

**To do** (each must say that the limit is uncalibrated, and what calibration means):
- [ ] `docs/threat-model.md`
- [ ] the `/mainnet` page
- [ ] `docs/mainnet-plan.md`

**Changes spec:** none beyond D3.

## Vault tests these rules need (for the vault worker)

D2:
- Jump over 15%, unconfirmed: layer 1 repays from savings; layers 2 and 3, `borrow`, `withdrawStock` and lock do nothing.
- Same price 10 minutes later: layers 2 and 3 act.

D3 and D4:
- Flag set, deep drop (HF below 1.05), market open: at most 5% of shares sold, code 4.
- Flag set: `borrow`, `withdrawStock` and lock do nothing; layer 1 still repays.
- Flag clear, same drop: layer 3 sells what is needed, code 5.

D5:
- Ordinary weeknight, HF between the defend and weekend targets: nothing happens.
- 1 hour daily window, same HF: nothing happens, and `borrow` is refused.
- 4 hour window before a long close, same HF, savings available: debt is repaid from savings, code 3.
- Same HF during the weekend: the strict target repays from savings (code 3); no shares are sold while closed.
- HF below the defend target on an ordinary night: code is not 3.
- `ClosingSoonDaily` gives no code 3; `ClosingSoonLong` does.

## Related facts (implementer, 2026-12-26)

- The calendar reports closed outside 2026 and 2027. The coordinator accepted this, and a demo mode for the pre-close window (now two modes, D5).
- How Venus validates across sources: with an enabled pivot it returns the main price if it validates against the pivot, otherwise the fallback if it validates against the pivot, otherwise the main if it validates against the fallback, otherwise it reverts. Source: https://docs-v4.venus.io/technical-reference/reference-oracle/resilient-oracle
