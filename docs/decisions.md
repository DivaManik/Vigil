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

# D7 to D19

Same authority as D1 to D6 (project decisions, 2026-12-26). "Why" lines marked *(implementer)* are the implementer's explanation. The step order that applies these rules is `docs/vault-spec.md`; the numbers behind D7 to D10 are in `docs/rates.md`.

## D7. Two encrypted rate accumulators

**Decision.** Interest uses two encrypted running totals of rate × time, one for borrowers and one for lenders. They are checkpointed first in every state-changing call, and the rate is refreshed last. If this breaks the FHE cost limit, fall back to two tiers before dropping the checkpoint.

**Why.** *(implementer)* Applying today's rate to past time lets a lender wait, push utilisation up and collect the higher tier for the whole wait.

**Changes spec:** 6.4 (two accumulators and a snapshot per account; no `lenderIndex`), 6.6 (checkpoint first, refresh last), 6.7 (accrual), 16 G4 (order of fallbacks).

## D8. Lender tiers 3.25 / 4.5 / 7%

**Decision.** The tiers are 3.25%, 4.5% and 7%. The sentence "3.5% plus a share of borrower interest" is dropped. T-27 tests every tier including compounding.

**Why.** *(implementer)* 3.5% is break-even at 0% use and loses once lender interest compounds.

**Accepted cost.** Below 50% use a lender earns less than the 3.5% the savings ledger pays.

**Changes spec:** 6.7, 11 T-27.

## D9. Strict thresholds

**Decision.** Both utilisation thresholds use `>` (`FHE.gt`).

**Why.** *(implementer)* With `>=` an empty pool reads as above 80%.

**Changes spec:** 6.7 (`b1`, `b2`).

## D10. The surplus stays in the pool

**Decision.** What the pool earns above the lender tier stays in the pool as an unbooked buffer. Only the 10% goes to `reserveFund`. The solvency test counts the buffer.

**Why.** *(implementer)* Booking it would need another encrypted calculation at every checkpoint.

**Changes spec:** 4 F-16, 6.7 option (a) ("selisih positif masuk kas darurat" no longer applies), 6.8 item 8.

## D11. The rate refreshes on every change, and the leak is disclosed

**Decision.** The rate refreshes on every state change.
- Claim (as shortened by D29): "No pool number is ever published."
- Leak: "A participant who moves enough of their own money can learn whether use of the pool is above 50% or 80%, and with many probing transactions, estimate the totals. Each probe is a visible, paid transaction." D29 adds a sentence.
- Comparison table, Vigil cell: replaced by D29.
- The table compares Vigil only with "Typical public lending" and "Liquidation-based lending". It claims only what holds for that category in general and writes "Varies" where products differ. The leak note describes our own exposure, with no comparison.

**Why.** *(implementer)* The rate is visible to participants by design, so it cannot be hidden from someone willing to move their own funds.

**Changes spec:** 1.3, 4 F-15, 8, README, `docs/privacy.md`.

**Settled by D23:** no admin may decrypt the reserve or keeper funds.

## D12. Gross-up sale

**Decision.** Sales use `rest × target / (target × (1 − spread) − LT)`, clamped to the shares held.

**Why.** *(implementer)* Selling `rest` dollars of shares also removes collateral and ends far below the target. An ERC-7984 transfer above the balance moves nothing.

**Changes spec:** 4 F-08 and F-09, 6.6 (`sellNeed`).

## D13. 30 minute cooldown on layer 2

**Decision.** Layer 2 has a 30 minute cooldown per vault. Layer 1 is exempt. Layer 3 is exempt only when the price is confirmed and not `possiblyStale`; when `possiblyStale` it follows the cooldown and the 5% cap (D4). With `demoMode` the cooldown is 2 minutes, shown as a countdown labelled demo.

**Why.** *(implementer)* `tick` is permissionless, so a per-tick cap alone limits nothing.

**Changes spec:** 4 F-08 and F-09, 6.4 (an **encrypted** `lastSellAt`: a public one would show that a sale happened), 6.6, 6.8 item 3, 10 `/demo`.

## D14. Borrow limit at the target health factor

**Revised by D38 (2026-12-29): the refusal while closed or closing is replaced by a smaller limit.**

**Decision.** A new loan may not take debt above the `targetHF` of the chosen caution (about 41 / 35 / 30% of value), nor above 60% while open. Borrowing is refused while the market is closed or in a pre-close window. The UI shows "Max you can borrow".

**Why.** *(implementer)* A loan at 60% is above the defend threshold and would be sold down at once.

**Changes spec:** 4 F-03, 6.3 (`maxBorrowLTV` 60% / 50% replaced), 10, 11 T-04.

## D15. Anchor price per share

**Decision.** The position stores an anchor price per share. On deposit: `newAnchor = max(oldAnchor, currentPrice)`. After a lock the anchor becomes the current price.

**Why.** *(implementer)* A value anchor treats a deposit as a gain.

**Known cost.** An unlocked gain on older shares is not locked when someone deposits during a rise.

**Changes spec:** 6.4 (`anchorValue` becomes `anchorPrice`), 6.6, 4 F-02 and F-06.

## D16. Profit lock limits

**Decision.** Profit lock runs only while the market is open, and is limited so that HF stays at or above `targetHF`.

**Why.** *(implementer)* The lock sells collateral without repaying, so it lowers HF.

**Changes spec:** 4 F-06, 6.6.

## D17. When the reserve pays bad debt

**Decision.** Only when the vault has no savings and no shares left, with a confirmed price and an open market.

**Changes spec:** 4 F-17, 6.6 (`_coverBadDebtFromReserve`), 6.8 item 9, 11 T-29.

## D18. Action code priority

**Decision.** 5, 4, then 3 or 2, then 1. Code 6 when the vault is still unsafe and nothing can be sold.

**Changes spec:** 6.4, 6.6 (`_code`), 10 `/history`.

## D19. What the simulation and the pitch say

**Decision.** `/simulate` shows the 2022 crash and one losing case, each with an honest caption. Never say Vigil protects against the price falling. Say it avoids penalty and forced seizure and banks profit on the way up.
- Pitch: "Vigil replaces liquidation with a guardian: no penalty, no seizure, and profit banked on the way up."
- Second line: "Elsewhere the keeper profits when you fail; at Vigil the keeper is paid to keep you safe."
- The other side of the simulation is called "typical liquidation-based loan", with its terms listed.

**Naming rule (owner).** No other hackathon project is named anywhere in our repository or public material. Venus is named only as the price oracle and token source we use. Quality targets are described as our own.

**Changes spec:** 1.3, 4 F-20, 10, 12.

## Vault tests D7 to D19 need (for the vault worker)

D7:
- A year at low use, then use jumps just before an accrual: each account is charged or paid at the old tier for the old time.
- Every state-changing function moves both accumulators before changing totals.

D8, D10 (T-27, with mock decryption):
- Each tier, lender accrued often, borrower never: pool assets ≥ lender balances + reserve + keeper.
- After accrual, `reserveFund` grew by exactly 10% and `keeperFund` by 5% of borrower interest.

D9:
- Empty pool: lowest tier. Exactly 50% and exactly 80%: the lower tier. One unit above: the higher tier.

D11:
- No `makePubliclyDecryptable`; a stranger cannot decrypt the rate (T-33).

D12:
- Emergency sale ends at or just above the target, with and without spread.
- Debt far above value: all shares sold, none left over, no zero transfer.

D13:
- Second layer 2 sale refused 29:59 after the first, allowed at 30:00; 2 minutes with `demoMode`.
- Emergency with a confirmed, fresh price sells during the cooldown; with `possiblyStale` it does not.
- Layer 1 acts during the cooldown.
- A tick with and without a sale emits the same events and token calls; only the owner can decrypt `lastSellAt`.

D14:
- Borrow at the limit succeeds; one unit above moves 0. Check all three caution choices.
- Borrow reverts while closed and inside a pre-close window.

D15, D16:
- Deposit above the anchor raises it; deposit below does not; no lock follows a deposit at the current price.
- Lock sets the anchor to the current price; no lock while closed; HF after a lock ≥ target.
- HF below target with a price rise: nothing sold, anchor unchanged.

D17:
- Cover happens only with zero shares, zero savings, confirmed price and open market.

D18:
- One test per code, plus the pairs 5 over 3, 4 over 2, and 6 or 7 over 2 (codes as changed by D21).

# D20 to D26

Same authority as above (2026-12-26). They settle the points that `docs/vault-spec.md` had listed as open (C1 to C22).

## D20. Owner calls never cancel a sale

**Decision.** `repay`, `deposit`, `borrow`, `withdrawStock` and choice changes never cancel a sale plan. The last phase checks again whether the vault is still unsafe with the current stock, debt and choice, sells 0 if it is safe, and clamps to the shares and debt that exist then. Owner calls cancel only the profit-lock part of a plan (public version check, lock amount 0).

**Why.** *(implementer)* Cancelling on any owner call would let a borrower block every sale with small repeated calls, leaving the pool with the bad debt.

**Two rules the implementer added so that the decision cannot break D13, D16 or 6.8 item 3:**
- A plan made as an emergency (uncapped) is cut to the 5% cap and cooldown if HF is 1.05 or more at the last phase.
- A lock is also skipped if the price is below the plan's price, since its health limit was computed there.

**Consequences.**
- The re-check and the selling transfer must be in one transaction.
- A vault that layer 1 lifts back above the guard health is not sold toward the target any more. Spec 6.6 did sell there. This moved a few simulation rows (`sim/README.md`).
- A repay that leaves the vault just below the guard does not shrink the planned sale.

**Changes spec:** 6.6, 6.8 item 3. **Test:** an unsafe vault with a pending sale, an owner spamming small repays; the sale still completes, clamped (`sim/test/phases.test.ts`).

## D21. Codes 6 and 7

**Decision.** Code 6 only when the vault is below the normal defend health and the market is closed. New code 7 for every other unsafe vault that must wait: "Not at target yet — the guardian will act as soon as the rules allow." Priority: 5, 4, then 6 or 7, then 3 or 2, then 1.

**Why.** *(implementer)* Code 6 talks about a closed market and was also shown during a cooldown, an unconfirmed price or a weekend.

**Changes spec:** 6.4, 6.6, 10 `/history`, 11 T-12. Replaces the last sentence of D18.

## D22. `withdrawStock` limit

**Decision.** `withdrawStock` needs the target health of the chosen caution and works while the market is closed. With an unusable price the call still succeeds but releases shares only if debt is zero, checked in encrypted form.

**Why.** *(implementer)* The same limit as borrowing, so that borrow-then-withdraw cannot go further than borrow alone; a debt-free owner is never stuck behind the oracle.

**Changes spec:** 4 F-13, 6.8 item 11 (a withdrawal with zero debt needs no price), 11 T-21. Replaces the `withdrawStock` row of D2 for a debt-free vault.

## D23. No admin permission on pool values

**Decision.** No admin permission on `reserveFund`, `keeperFund` or any other pool value. `docs/mainnet-plan.md` will say that the reserve is calibrated by simulation, and list auditing it without breaking the claim as an open design question.

**To do:**
- [x] `docs/mainnet-plan.md`: the reserve is calibrated by simulation.
- [x] `docs/mainnet-plan.md`, open design question: how to audit the reserve without breaking "no pool number is ever published".

**Changes spec:** 6.4 (no admin `allow`), 8 (reserve and keeper fund: visible to no one).

## D24. Buyer discount and keeper pay

**Decision.** Buyer discount 50 bps. Keeper fee 0.02 cUSDC per completed run; at most 5 cUSDC per address and 50 cUSDC in total per day. On testnet the keeper fund is seeded with about 20 mock cUSDC, labelled "demo seed" in `testnet-run.json` and on `/mainnet`; on mainnet it fills only from the 5% share.

**What the numbers mean** *(implementer, arithmetic only)*:
- A position ticked every 5 minutes is 288 runs, 5.76 cUSDC, a day. One keeper address is paid for 250 of them.
- The seed of 20 cUSDC pays 1,000 runs: about 3.5 days for one position.
- For the 5% share to cover one position at that rate, it must pay about 115 cUSDC of interest a day (about $600,000 borrowed at 7%). Below that, many ticks run unpaid, which F-18 allows.

**Changes spec:** 4 F-18, 6.1 (`DemoMarketMaker` spread).

The size of the seed is replaced by D28.

## D25. Plan expiry

**Decision.** A plan expires after 120 seconds or a price move over 200 bps.

**Why.** *(implementer)* Long enough for four transactions; wide enough that ordinary movement does not restart every tick.

**Changes spec:** 6.6.

## D26. Accepted as `docs/vault-spec.md` had them

- A deposit always works; the anchor updates only on a confirmed price; a zero anchor is set, without locking, at the next lock check (was C6).
- A lock cut short by the health limit still moves the anchor if anything was sold (C7).
- All pool cash is held as savings-ledger shares (C10).
- On an invalid price the tick accrues, then stops; no keeper pay (C11).
- Deployment pre-funds the mock ledger's yield (C13) and keeps the market maker funded (C14).
- An emergency sale restarts the cooldown (C15).
- Bad debt above the reserve stays on the books; lenders are not written down (C16).
- The demo countdown is shown only to the owner, since `lastSellAt` is encrypted (C17).
- Where the gate prototype differs from the order of steps, the document is the rule (C18): emergency is judged after layer 1, and the rate is refreshed in every transaction that changes totals (C21).
- Only the sender of the last phase is paid (C20).

The phase boundaries (was C1) may still change with the final G4 result.

## Vault tests D20 to D26 need

See the test list in `docs/vault-spec.md` section 4.6, plus:
- No address other than the vault can decrypt any pool value (D23).
- `seedKeeperFund` reverts when `demoMode` is false (D24).
- `withdrawStock`: closed market with a usable price; each unusable-price case with debt 1 (nothing released) and debt 0 (released) (D22).

# D27 and D28

Same authority as above (2026-12-26).

## D27. `withdrawSavings`

**Decision.** `withdrawSavings(amount)`, owner only. It pays out if the vault is at or above the target health of the chosen caution, or if debt is zero; otherwise 0 leaves without an error. With an unusable price it pays only if debt is zero, checked in encrypted form. Pause never blocks it. It follows D20 (never stops a pending sale) and must not let an owner empty the savings between phases to avoid a planned layer 1 payment.

**How the last requirement is met** *(implementer)*:
- Below the guard health, where layer 1 pays, the vault is also below the target, so the health check already gives 0.
- Between accrual and layer 1 an owner could switch to a lower caution, withdraw and switch back. So while a fresh plan has accrued and layer 1 has not run (public state), the call pays 0. It changes nothing in the plan.
- The hold ends when anyone, the owner included, runs `tickDefend`, or after 120 seconds. A keeper can therefore only delay a withdrawal.

**Also chosen by the implementer:** more than the savings pays all of them; a successful or refused call bumps `version`, like other owner calls.

**Consequence.** Between ticks an owner may still lower the caution, withdraw and raise it again; the next tick then sells shares instead of using savings.

**Changes spec:** adds an owner function (4 F-13, 6.3, 6.8 item 12). **Test:** below target gives 0; zero debt pays out with an unusable price; pause does not block it (`sim/test/savings.test.ts`; the pause case needs the contract test).

## D28. Keeper demo seed

**Decision.** The keeper demo seed on testnet is 100 mock cUSDC, not 20. Nobody can decrypt `keeperFund`, so `testnet-run.json` records an estimate and says so: seed minus fee times completed paid runs, ignoring the 5% income, with the expected run-out date. With the 5 cUSDC daily limit, one keeper address uses the seed in at least 20 days; the 50 cUSDC total daily limit means many keepers could empty it in 2 days. After that the robot keeps running with a 0 fee.

**Arithmetic** *(implementer)*: the seed pays 5,000 runs, 20 days at 250 paid runs a day, or about 17 days of one position ticked every 5 minutes by two or more addresses (288 runs a day, all paid). Reaching 50 cUSDC a day takes at least 10 addresses.

**Changes spec:** 4 F-18.

# D29 to D32

Same authority as above (2026-12-26).

## D29. Free cash is disclosed, and the claim is shortened

**Decision.** The disclosure gains: "A lender whose withdrawal is cut short, or a borrower with enough collateral, can also learn how much free cash the pool holds at that moment." The claim is "No pool number is ever published." everywhere; "or decrypted" is dropped. The comparison cell is "No pool number is ever published; participants can probe the tier and free cash".

**Why.** *(implementer)* `borrow` pays all or nothing against the free cash and `withdrawSupply` pays at most the free cash, so a participant can measure it from their own result.

D23 is unchanged: no admin or other account is given permission to decrypt a pool value.

**Changes spec:** 1.3, 8 (already updated).

## D30. Sale batches on mainnet are a stated trade-off

**Decision.** Selling in batches is described, not built: the total sold per batch would be visible, individual vaults would not.

**Changes spec:** 9 M-14 (already updated).

## D31. No automation provider is named

**Decision.** Public material names no automation provider and says nothing about any provider's status. The wording is: "a permissionless keeper that anyone can run, with at least two independent operators; an automation service is chosen after checking what is available at launch."

**Changes spec:** 9 M-14 (already updated).

## D32. Runbook steps without scripts stay marked

**Decision.** Keeper and deploy steps in `docs/runbook.md` stay marked as to do until the scripts exist.

# D33

Technical choice by the coordinator, from the G4 measurement (2026-12-26).

## D33. Vault arithmetic

**Decision.**
- A tick is three transactions: accrue, plans (defend and lock plan), settle.
- Public divisors become a multiplier and a right shift. Every rounding goes in the pool's favour, with its error bound written down.
- Rate accumulators count in units of 2^-52 of principal.
- euint64 products only where the largest possible value is proven below 2^64 under enforced limits (stock <= 1e10, price <= 1e7 cents, debt and savings shares <= 1e13, pool totals <= 1e14, choice index < 2 or the default), growth included. Anything else stays euint128. T-20 tests each product at its limits.
- The savings ledger is an index with share accounting inside the vault. The vault holds the cUSDC. `TBillLedger` stays a separate labelled mock that supplies the public compounding index and the pre-funded yield. The solvency check counts only tokens the vault holds or can pull.

The numbers are in `docs/vault-spec.md` sections 1.1, 3 and 4.4.

**Where the implementer departed from the gate prototypes** (`TickCheap.sol`, `TickPhases.sol`), because a product could overflow or a rounding went against the pool:
- Interest and savings shares are capped at 2^44 - 1, and factors at 2^20 (not 1,800,000): the prototype's bounds hold for inputs only, not after growth.
- A profit lock is limited so that savings stay at or below 1e13; its proceeds could otherwise overflow the share credit.
- Separate accumulator units for borrowers (14281) and lenders (14280).
- Savings burns use the reciprocal rounded up, credits rounded down.
- The gross-up factor uses the market's floored net price, and one unit is added after the shift.
- The keeper fee is paid only if the pool shares cover it.
- The 80% test needs no product.
- Health tests are exact (`stock x price x 70` against `debt x HF`).

**Changes spec:** 6.2, 6.4, 6.6, 6.7.


**Amended 2026-12-26, to the ledger as built** (`ITBillLedger`, commits 31e3708 and 5259714):
- `accrue()` raises the index and sends the vault the matching cUSDC in the same call. The vault pulls nothing. It calls `accrue()` first in `supply` and `withdrawSupply`.
- All savings shares, pool cash included, stay at or below the ledger's `capShares`.
- The vault opens its own token balances with a zero wrap.
- Savings credits divide by the public index rounded **up**: with the truncated index, the shares were worth more than the money after the next step.

# D34

Coordinator decision (2026-12-26).

## D34. Lender rates while the yield is paused

**Decision.** While the savings ledger is not accruing, lender tiers are 0 / 2.75 / 7%. They return to 3.25 / 4.5 / 7% by themselves once it is funded again. Borrower rates do not change. Borrowers' savings are safe but do not grow during the pause.

**How the switch is made** *(implementer)*. Each checkpoint pays the normal tier only if `ledger.pendingIndex()` is still below the ceiling seen at the previous checkpoint; otherwise the whole span gets the paused tier. No transaction is needed when the funding ends. Lenders lose the normal tier for a span that was partly funded, and for the first span after a new funding.

**Why.** Without idle yield the normal tiers 3.25% and 4.5% can exceed the pool's income; 7% is covered by borrower interest alone.

**Changes spec:** 6.7.

# D35

Technical choice by the coordinator, from `docs/gates.md` (2026-12-26).

## D35. A tick is five transactions

**Decision.** accrue, defend, lock plan, sell (re-check, sale, stock and debt update), finish (bad debt, action code, keeper pay). This replaces the three steps of D33. The steps are not regrouped unless the real vault leaves at least 20% margin on both HCU limits.

**Why.** Three transactions fail on depth with the corrected arithmetic. With four, the plans transaction keeps only 10.8% of the total limit.

**What follows** *(implementer)*. The calls are `tickAccrue`, `tickDefend`, `tickLockPlan`, `tickSell`, `tickFinish`, phases 0 to 4. Plan expiry (D25) applies to phases 1 to 3. `tickFinish` never expires and uses the price and session of the sale, so a completed sale is always recorded; no new tick starts before it. The keeper fee goes to its sender.

**Changes spec:** 6.6.

# D36

Decision by the coordinator (2026-12-27).

## D36. Anyone can learn the rate tier

**Decision.** The disclosure is:

- "Anyone can learn the current rate tier: opening an empty vault is enough to be allowed to read the rate, and the tier shows whether use of the pool is up to 50%, 50% to 80%, or above 80%. Estimating the totals takes many visible, paid transactions."
- "A keeper that was due a fee and got none learns that the keeper fund is nearly empty."

The claim "No pool number is ever published." stays. The comparison cell is "No pool number is ever published; anyone can learn the rate tier, and participants can probe free cash".

**Why.** *(implementer)* `openVault` allows its caller to read the current rates. A check for a non-zero position would not close this, because a dust amount passes it, so it is disclosed and not built. A keeper can decrypt the amount it received; a fee of 0 when one was due means the fund holds less than 0.02 cUSDC, or the pool has no shares left to pay from.

**Changes:** replaces the leak sentence of D11 and the comparison cell of D29. The free cash sentence of D29 stays.

# D37

Decision by the spec author, passed on by the coordinator (2026-12-27).

## D37. No timelock: M-12 is met by immutability

**Decision.** "No admin-changeable parameters; nothing to delay. The only admin power is the limited pause, under Ownable2Step."

"The owner can give up the admin role (renounceOwnership); after that, pause can never be used again. This is refused while the vault is paused."

**Why.** *(implementer)* A timelock delays a change, and the vault has none to delay: every rate, limit and address is fixed at deployment and there is no upgrade path. Recalibrating means a new vault (`docs/mainnet-plan.md`). If a mainnet version ever adds changeable parameters, the 24 h timelock of M-12 applies to them.

**Checked** *(implementer)*. A stranger is refused only by `pause`, `unpause`, `transferOwnership`, `acceptOwnership` and `renounceOwnership` (`test/vault/admin.test.ts`). The last one comes with OpenZeppelin's `Ownable`; the spec author decided to keep it. Its refusal while paused is tested in `test/review/vault-review.test.ts` (F-5).

**Changes spec:** 4 M-12.

# D38

The owner's request, decided with the spec author; passed on by the coordinator (2026-12-29).

## D38. Loans while the market is closed or about to close (revises D14, D22 and D27)

**Decision.** D14 refused every new loan while the market was closed or in a pre-close window. It now lends a smaller amount.

| State | Price used | `borrow` and `withdrawStock` keep debt within | `withdrawSavings` with debt |
|---|---|---|---|
| Open | current | the caution's target (about 41 / 35 / 30% of value) | unchanged |
| Pre-close window | current | 30% of value | unchanged |
| Night, weekend, holiday | the lower of the closing and the current price | 30% of value | the caution's target, at that lower price |

- 30% is below the limit of every caution (Very careful: 0.7 / 2.3 = 30.4%), so it is also "the smaller of 30% and the caution's limit". The test is exact: `debt * 1000 <= stock * cents * 3`, computed as `debt <= (stock * cents * 3) / 1000` (the same for integers), so that nothing is added to the debt side, the longest chain of `borrow`.
- **Closing price.** Kept in `VenusPriceSource`. `read()` records the oracle price, without any demo scale, when it is confirmed, not possibly stale and at most 30 minutes before the close of a real session (early closes included; a forced test session does not count). A later read in that time replaces it. A reading in that time that is not yet confirmed may only lower this session's record, so that a late fall is not lost; it neither raises one nor makes one. The record names its session and counts only until the next session closes.
- **No valid record.** While closed, `borrow` reverts `NoClosingPrice`; `withdrawStock` and `withdrawSavings` release nothing to a vault with debt, without reverting. A debt-free owner can always take everything out (D22).
- Unchanged: an unusable price or a pause still reverts `borrow`; no shares are sold while closed; savings still repay debt while closed; the robot judges a vault at the current price only.

**PriceBoard (testnet only).** The testnet Venus price is set by hand, so it never moves. `PriceBoard` holds a price posted by one writer, a robot that copies Venus's mainnet price, and answers like the Venus oracle. `VenusPriceSource` is built on it unchanged: the jump guard and the stale heuristic apply to board prices. A price older than 90 minutes is no price (the writer posts at least hourly). Posts are at least 10 minutes apart, renewals included, and each is within 15% of the one before, however old that one is; only the first has no band. The band uses the jump guard's own integer test, so a full step that the source reads is confirmed at once. The owner can replace the writer; nothing else on the board can be changed. A mainnet version reads Venus directly and has no writer. Which oracle a deployment uses is fixed when it is deployed; there is no switch.

**Why.** *(implementer)* The owner wants loans outside market hours. A token price that moves at night is unproven, and the jump guard lets 15% through at once, so a rise counts only up to the close while a fall counts at once.

**Known limits.**
- The "close" is the last price the contract saw in the last 30 minutes, not the exchange's official close. Whoever reads last in that time sets it, within the jump guard; the robot reads just before the close.
- A test session forced to Closed in the last 30 minutes of a real session finds no record, because the record is already today's.
- **What a wrong or stolen writer can still do.** Move the price by 15% every 10 minutes, compounding: about 2.3 times, or down to 38%, in an hour, and confirmed as it goes. That is enough to lend on a false price or to have shares sold. The owner can replace the writer and pause the vault (the pause stops new loans, not sales); neither undoes what was done.
- If the writer has just stopped, loans still use its last price for up to 90 minutes.
- A real move larger than 15% reaches the board in steps 10 minutes apart, so the board trails the market for some minutes. Sales and loans in that time use the trailing price.
- Two steps that nothing reads in between are more than 15% from the source's reference, so the source waits 10 minutes before it confirms them.
- After a deployment no loan is possible while closed until a real session has closed with a read in its last 30 minutes.
- The calendar does not know unplanned closures or halts. After such a day there is no record until the next session.

**Changes spec:** 4 F-03 and F-13, 6.3, 11 T-04 and T-21.

