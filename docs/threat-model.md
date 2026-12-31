# Threat model

**Status, 2026-12-31.** No audit. The `VigilVault` in use is deployed to BSC testnet (2026-12-29); what was
recorded on it is listed in the README. The source is verified on BscScan testnet and Sourcify. The tests named on this page run
on a local FHE mock, which keeps values in cleartext and measures no real encryption service.

An **internal review, not an audit**, by a team member who did not write the vault, is
in [`security-review.md`](security-review.md), with proofs in `test/review/`. Its five
findings: F-1, F-2 and F-5 were fixed in `2b319bc`; F-3 (the rate tier) is accepted and
disclosed (D36); F-4 (a rounding shortfall) is accepted.

Status words:

- **tested**: the code is committed, and the test named in the row is committed and
  passed when run for this page;
- **not tested**: the code is committed and no contract test was found for it;
- **not tested by us**: it depends on something outside our contracts.

Test files: `positions`, `phases`, `tick`, `rates`, `hcu`, `admin` and `checklist` are in `test/vault/`.
`DemoMarketMaker` and `TBillLedger` are in `test/tokens/`. `VenusPriceSource` and
`UsEquityCalendar` are in `test/plain/`. Quoted words are test or group names.
`review` is `test/review/vault-review.test.ts`.
The plaintext model in `sim/` has its own tests; they do not count here.

## Threats

| Threat | Protection | Status | Test | What remains |
|---|---|---|---|---|
| Hunter looks for vaults near a limit | Positions and settings encrypted; no public liquidation price | tested | `positions`: "lets the owner decrypt the position and nobody else" (T-06), "stores choices the owner alone can read"; `admin`: "puts no amount in any event", "never marks a value publicly decryptable" | Owner calls and wraps are visible ([`privacy.md`](privacy.md)) |
| Events and call traces show what happened | The same calls, events and token calls whether or not anything happens | tested | `phases`: "the same calls, events and token calls whether or not anything happens" | `hcu` measures each function ([`hcu-costs.md`](hcu-costs.md)) but no test compares gas between outcomes. Nothing was measured on testnet |
| Owner griefing: small calls to block a sale | Owner calls never cancel a sale; the last phase re-checks and clamps (D20) | tested | `phases`: "owner calls between steps (D20)" | An owner can stop a sale by making the vault safe, which is intended |
| Owner empties savings before they repay debt | `withdrawSavings` needs the target health or zero debt, and pays 0 between accrual and layer 1 (D27) | tested | `phases`: "withdrawSavings during a tick (D27)" | Between ticks an owner may lower the caution, withdraw and raise it again; the next tick then sells shares instead |
| Stale plan executed | Plan expires after 120 s, a move over 200 bps, or a change of flags or session (D25) | tested | `phases`: "expires a plan after 121 s at any step before the sale, and sells nothing", "changes between steps (D25)" | A fast market can expire plans repeatedly, which delays a sale |
| Keeper races, restarts, abandoned plans | Each step runs once; a fresh plan cannot be restarted | tested | `phases`: "keepers and interruptions" | A keeper can delay a tick up to 120 s at a time |
| Keeper sells again and again | 30 minute cooldown (2 minutes with `demoMode`, as on testnet) and 5% cap (D13) | tested | `tick`: "sells 5% when savings are empty and HF is above 1.05, code 4, then waits, code 7" | An emergency sale (health below 1.05, price confirmed and not flagged) has no cap or cooldown |
| Keeper picks the moment | Sale price is the oracle price minus 50 bps; the amount is never above the plan | tested | `DemoMarketMaker`: "buys at the oracle price minus 50 bps and pays cUSDC"; `phases`: "never sells more than planned, however much more the owner takes on" | The keeper chooses when, within the 200 bps band |
| Keeper fund drained | 5 cUSDC per address and 50 in total per day (D24) | tested | `tick`: "keeper pay (T-30)" | Anyone can tick the same vault repeatedly and be paid. Ten addresses can empty the 100 cUSDC testnet seed in 2 days (D28). Ticks then run unpaid |
| A price source or token used to re-enter or to skew the books | Reentrancy guard; unasked transfers change no book value | tested | `phases`: "a price source that calls back into the vault is stopped by the guard", "tokens sent to the vault unasked change no position and no pool value" | Token and ledger addresses are fixed at deployment and trusted |
| Wrong price: zero, reverting, out of range | `valid = false`: no action that needs a price | tested | `VenusPriceSource`: `test_T15_*`, `test_revertingOracleIsNotValid`; `positions`: "reverts on public conditions", "with an unusable price releases shares only without debt" | A wrong value inside the range is not detected by this check |
| Wrong price: sudden jump over 15% | Unconfirmed for 10 minutes: only repayment from savings (D2) | tested | `VenusPriceSource`: `test_T17_*` (committed); `tick`: "sells nothing on an unconfirmed price" | A bad print that lasts past the wait is confirmed; slow drift passes |
| Wrong price: feeds disagree | Venus's own cross-check, then revert ([source](https://docs-v4.venus.io/technical-reference/reference-oracle/resilient-oracle)) | not tested by us | none; `deploy/mainnet-dryrun.ts` reads the bounds | Venus governance can change it. Feeds that agree on a wrong value pass |
| Stale price | Venus reverts past its feed's max age; our flag blocks borrow and withdrawals with debt, stops the profit lock and caps emergency sales (D3, D4) | tested | `VenusPriceSource`: `test_heuristic_*`, `test_T16_*` (committed); `tick`: "keeps the cap and cooldown in an emergency while the price may be stale" | See below |
| Loan or withdrawal on a price pumped while the market is closed | Measured at the lower of the closing and the current price; new loans and share withdrawals also keep debt within 30% of value (D38) | tested | `closed`: "measures against the lower price", "releases nothing on a price pumped above the close", "pays nothing on a pumped night price"; `closed-real`: "lends 30% of the close at night, with a pumped test price held down" | A real fall larger than the buffer at the next open still leaves bad debt; no share is sold while closed |
| The closing price is chosen or pushed | Only confirmed prices in the last 30 real minutes count, and an unconfirmed lower one may only lower the record; a later read replaces an earlier one; a record lasts until the next close | tested | `ClosingPriceTest`; `closed-real` | It is the last price the contract saw, not the official close. A push of up to 15% read last is taken. If nobody reads in that time there is no record and no closed-market loan |
| The testnet price writer is wrong, stops or is stolen | Posts 10 minutes and at most 15% apart, also after a price has expired; a price lasts 90 minutes; the jump guard and stale checks apply; the owner can replace the writer and pause (D38) | tested for the contract, not the robot | `ClosingPriceTest`: "test_board*", "test_whatAWrongWriterCanStillDo", "test_aRealCrashReachesTheBoardInSteps" | **The writer is trusted, and the limits only slow it.** It can move the confirmed price by 15% every 10 minutes, compounding (about 2.3 times, or down to 38%, in an hour), enough to lend on a false price or have shares sold; replacing it or pausing undoes nothing. After it stops, loans still use its last price for up to 90 minutes, then nothing that needs a price works |
| Market closed or gap at the open | Stricter target before and during long closes (D5); no sale while closed | tested | `UsEquityCalendar`: `test_strict_*` (committed); `tick`: "sells nothing with the market closed, code 6" | A large gap can pass every layer. Trading halts and unplanned closures are unknown to the calendar. It reports closed outside 2026 and 2027 |
| Reserve shortfall | 10% of borrower interest; pays only when a vault has no shares and no savings (D17) | tested | `tick`: "bad debt (T-29)" | The reserve starts at zero. Debt above it stays on the books and the last lenders cannot withdraw it (D26). Nobody can check its size |
| Lender bank run | Withdrawals pay what cash there is and keep the rest as balance; the lender rate rises with use, to 7% above 80% | tested | `positions`: "pays at most the pool cash and keeps the rest as balance" (T-22); `rates`: "pays lenders ... bps", "cannot take money that is lent out, at any tier" | No queue and no forced repayment: first come, first served, and lenders may wait a long time. A lender cannot take back the whole deposit at once when no interest has accrued yet: rounding keeps a few millionths (review finding F-4, accepted, D33) |
| Ledger cannot pay its yield | The index stops at the funded ceiling; lender tiers drop to 0 / 2.75 / 7% (D34, [`rates.md`](rates.md)) | tested | `TBillLedger`: "freezes at the funded ceiling, having paid no more than was funded"; `rates`: "paused yield (D34)" | The first span after new funding still pays the lower rate. The ledger is a mock and its funding cannot be taken back |
| Rates that the pool cannot pay, or a rate applied to the past | Lender rates stay below borrower income at every tier; a new rate applies only from the change | tested | `rates`: "solvency (T-27)", "applies a new rate from the moment of the change, never to the time before", "charges ... bps at ... and splits the interest exactly" | Proven for the cases run, on a mock |
| A full savings ledger strands lenders | A supply or profit lock leaves shares free for today's debt and a quarter more | tested | `rates`: "keeps room for repayments, so a full ledger cannot strand a lender", "is never passed, whatever tries to create shares"; `review`: "F-1: deposits up to the share cap do not stop a lender being repaid" | Fixed finding F-1. Interest beyond the extra quarter is not reserved for. On a demo deployment the keeper seed ignores this room |
| A stranger takes a lender's interest by calling `accrueLender` often | The fraction that cannot be booked is carried to the next call | tested | `review`: "F-2: calls by a stranger do not take away a lender interest" | Fixed finding F-2 of the internal review |
| Market maker out of cash | The shares are returned when the payment moves nothing | tested | `DemoMarketMaker`: "takes no shares when it was never funded" | No sale happens; the debt stays. Keep it funded |
| Demo switches abused | Price and session overrides only with `demoMode` (fixed at deployment); they last 1 hour | tested | `test_T23_*`, `test_T31_*` in `VenusPriceSource` and `UsEquityCalendar` | On testnet anyone can move the price and session, and a sale made at a test price is real. Our keeper checks a press for the presser's vault only, on its own daily gas budget (`keeper/test/`); other keepers may not. Never deploy mainnet with `demoMode` |
| Wrap and unwrap leak | None: amounts are public by the token standard | n/a | n/a | Users must be told |
| Pool numbers inferred | No pool value is ever published or opened to an account. **Anyone can learn the current rate tier:** opening an empty vault is enough to be allowed to read the rate, and the tier shows whether use of the pool is up to 50%, 50% to 80%, or above 80% (D36) | tested for who is refused | `rates`: "lets borrowers and lenders decrypt the rates in force, and no stranger" (T-33), where the stranger has sent no transaction | Estimating the totals takes many visible, paid transactions. A lender whose withdrawal is cut short, or a borrower with enough collateral, can learn the free cash. Not fixed by design: a dust amount would pass a position check (review finding F-3, accepted, D36) |
| An unpaid keeper | None | n/a | n/a | A keeper that was due a fee and got none learns that the keeper fund is nearly empty (D36) |

## The stale-price check is a guess

The oracle call returns no time, so our contract cannot prove a price is fresh.
The flag is set when the price has not changed for more than 2 hours of open market
time. **The 2 hours are not calibrated.** Calibration means measuring, over several
weeks, how long the mainnet price normally stays unchanged in open sessions, then
setting the limit comfortably above the longest normal gap (D6).

At the block in `docs/evidence/mainnet-dryrun.json`, Venus rejected its own TSLAB
feeds after 3800 s and 3900 s. A feed that stops updating therefore reverts before
our flag trips. The flag matters only if a feed keeps updating with the same value.
It is off (0) on testnet. On a testnet deployment with a `PriceBoard` an old price is
caught by the board's 90 minute limit instead.

## Admin powers

| Who | Can | Cannot | Status and test |
|---|---|---|---|
| Deployer of `TBillLedger` and `DemoMarketMaker` | set the vault address once | change it later, take funds out | tested: "lets only the deployer set the vault, once" (`TBillLedger`), "lets only the vault sell, and only the deployer set it once" (`DemoMarketMaker`). Check `vault()` after deployment |
| Vault owner (admin) | pause `borrow` and `supply` | block repay, withdrawals or ticks, or give up ownership while paused | tested: `admin` "stops new borrowing and new supply only"; `phases` "while paused", "works while paused"; `review` "F-5: a pause does not outlive the owner" (fixed finding F-5) |
| Vault owner (admin) | hand over ownership in two steps | change a constant, a rate or an address; decrypt a position or a pool value | tested: `admin` "lets only the owner pause, and hands over in two steps", "has no call that changes a constant, a rate or an address", "lets nobody decrypt a pool value, the admin included"; `positions` "lets the owner decrypt the position and nobody else" |
| Anyone, without demo mode | nothing over price or calendar | override them | tested: `testFuzz_T23_noCallerCanOverrideOutsideDemoMode`, `test_T23_overrideRevertsWhenDemoModeIsOff`; `admin` "refuses every demo override and the demo seed" |
| Venus governance | change oracle feeds, bounds and max age; set the testnet price | | outside our contracts |
| Price writer (testnet only) | post the price the testnet vault runs on | post sooner than 10 minutes after the last post, or more than 15% from it | trusted. A mainnet version reads Venus directly and has no writer |
| Owner of `PriceBoard` | replace the writer | change the asset, the maximum age, the interval or the step | tested: `ClosingPriceTest` "test_onlyTheWriterPostsAndOnlyTheOwnerReplacesThem" |
| TSLAB issuer | may freeze or restrict holdings (reported by [Binance's FAQ](https://www.binance.com/en/support/faq/detail/f0c03cd6509a4085b4cce1636f16be38), seen only as a search result) | | outside our contracts; not checked on chain |
| Zama Protocol | runs encryption and decryption services | | trusted, not audited by us |

No admin-changeable parameters; nothing to delay. The only admin power is the limited
pause, under Ownable2Step (spec M-12, `docs/decisions.md` D37). The owner can give up
the admin role (renounceOwnership); after that, pause can never be used again. This is
refused while the vault is paused. The vault has no upgrade path.

## Not covered

Stolen user keys, front-end or RPC compromise, phishing, chain halts and
reorganisations, legal limits on who may hold the tokens.
