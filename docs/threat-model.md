# Threat model

**Status, 2026-12-26.** No audit. Nothing is deployed. `VigilVault` is written and
tested on a local FHE mock only, which keeps values in cleartext and measures no real
encryption service.

Status words:

- **tested**: the code is committed, and the test named in the row is committed and
  passed when run for this page;
- **test not committed**: the code is committed and the named test passed, but the
  test file is not in git yet;
- **not tested**: the code is committed and no contract test was found for it;
- **not tested by us**: it depends on something outside our contracts.

Test files: `positions` and `phases` are in `test/vault/`, as is `tick`.
`DemoMarketMaker` and `TBillLedger` are in `test/tokens/`. `VenusPriceSource` and
`UsEquityCalendar` are in `test/plain/`. Quoted words are test or group names.
The plaintext model in `sim/` has its own tests; they do not count here.

## Threats

| Threat | Protection | Status | Test | What remains |
|---|---|---|---|---|
| Hunter looks for vaults near a limit | Positions and settings encrypted; no public liquidation price | tested | `positions`: "lets the owner decrypt the position and nobody else" (T-06), "stores choices the owner alone can read" | Owner calls and wraps are visible ([`privacy.md`](privacy.md)) |
| Events and call traces show what happened | The same calls, events and token calls whether or not anything happens | tested | `phases`: "the same calls, events and token calls whether or not anything happens" | Gas and HCU were not compared between outcomes, and nothing was measured on testnet |
| Owner griefing: small calls to block a sale | Owner calls never cancel a sale; the last phase re-checks and clamps (D20) | tested | `phases`: "owner calls between steps (D20)" | An owner can stop a sale by making the vault safe, which is intended |
| Owner empties savings before they repay debt | `withdrawSavings` needs the target health or zero debt, and pays 0 between accrual and layer 1 (D27) | tested | `phases`: "withdrawSavings during a tick (D27)" | Between ticks an owner may lower the caution, withdraw and raise it again; the next tick then sells shares instead |
| Stale plan executed | Plan expires after 120 s, a move over 200 bps, or a change of flags or session (D25) | tested | `phases`: "expires a plan after 121 s at any step before the sale, and sells nothing", "changes between steps (D25)" | A fast market can expire plans repeatedly, which delays a sale |
| Keeper races, restarts, abandoned plans | Each step runs once; a fresh plan cannot be restarted | tested | `phases`: "keepers and interruptions" | A keeper can delay a tick up to 120 s at a time |
| Keeper sells again and again | 30 minute cooldown and 5% cap (D13) | test not committed | `tick`: "sells 5% when savings are empty and HF is above 1.05, code 4, then waits, code 7" | An emergency sale (health below 1.05, price confirmed and not flagged) has no cap or cooldown |
| Keeper picks the moment | Sale price is the oracle price minus 50 bps; the amount is never above the plan | tested | `DemoMarketMaker`: "buys at the oracle price minus 50 bps and pays cUSDC"; `phases`: "never sells more than planned, however much more the owner takes on" | The keeper chooses when, within the 200 bps band |
| Keeper fund drained | 5 cUSDC per address and 50 in total per day (D24) | test not committed | `tick`: "keeper pay (T-30)" | Anyone can tick the same vault repeatedly and be paid. Ten addresses can empty the 100 cUSDC testnet seed in 2 days (D28). Ticks then run unpaid |
| A price source or token used to re-enter or to skew the books | Reentrancy guard; unasked transfers change no book value | tested | `phases`: "a price source that calls back into the vault is stopped by the guard", "tokens sent to the vault unasked change no position and no pool value" | Token and ledger addresses are fixed at deployment and trusted |
| Wrong price: zero, reverting, out of range | `valid = false`: no action that needs a price | tested | `VenusPriceSource`: `test_T15_*`, `test_revertingOracleIsNotValid`; `positions`: "reverts on public conditions", "with an unusable price releases shares only without debt" | A wrong value inside the range is not detected by this check |
| Wrong price: sudden jump over 15% | Unconfirmed for 10 minutes: only repayment from savings (D2) | test not committed | `VenusPriceSource`: `test_T17_*` (committed); `tick`: "sells nothing on an unconfirmed price" | A bad print that lasts past the wait is confirmed; slow drift passes |
| Wrong price: feeds disagree | Venus's own cross-check, then revert ([source](https://docs-v4.venus.io/technical-reference/reference-oracle/resilient-oracle)) | not tested by us | none; `deploy/mainnet-dryrun.ts` reads the bounds | Venus governance can change it. Feeds that agree on a wrong value pass |
| Stale price | Venus reverts past its feed's max age; our flag blocks borrow and withdrawals with debt, stops the profit lock and caps emergency sales (D3, D4) | test not committed | `VenusPriceSource`: `test_heuristic_*`, `test_T16_*` (committed); `tick`: "keeps the cap and cooldown in an emergency while the price may be stale" | See below |
| Market closed or gap at the open | Stricter target before and during long closes (D5); no sale while closed | test not committed | `UsEquityCalendar`: `test_strict_*` (committed); `tick`: "sells nothing with the market closed, code 6" | A large gap can pass every layer. Trading halts and unplanned closures are unknown to the calendar. It reports closed outside 2026 and 2027 |
| Reserve shortfall | 10% of borrower interest; pays only when a vault has no shares and no savings (D17) | test not committed | `tick`: "bad debt (T-29)" | The reserve starts at zero. Debt above it stays on the books and the last lenders cannot withdraw it (D26). Nobody can check its size |
| Lender bank run | Withdrawals pay what cash there is and keep the rest as balance | tested | `positions`: "pays at most the pool cash and keeps the rest as balance" (T-22) | No queue and no forced repayment: first come, first served, and lenders may wait a long time. The rate rise above 80% use has no committed contract test |
| Ledger cannot pay its yield | The index stops at the funded ceiling; lender tiers drop (D34, [`rates.md`](rates.md)) | tested for the ledger only | `TBillLedger`: "freezes at the funded ceiling, having paid no more than was funded" | The lower lender tiers in the vault have no committed test. The ledger is a mock and its funding cannot be taken back |
| Market maker out of cash | The shares are returned when the payment moves nothing | tested | `DemoMarketMaker`: "takes no shares when it was never funded" | No sale happens; the debt stays. Keep it funded |
| Demo switches abused | Price and session overrides only with `demoMode` (fixed at deployment); they last 1 hour | tested | `test_T23_*`, `test_T31_*` in `VenusPriceSource` and `UsEquityCalendar` | On testnet anyone can move the price and session. Never deploy mainnet with `demoMode` |
| Wrap and unwrap leak | None: amounts are public by the token standard | n/a | n/a | Users must be told |
| Pool numbers inferred by a participant | Each probe is a visible, paid transaction | n/a | n/a | Participants can probe the tier and totals. A lender whose withdrawal is cut short, or a borrower with enough collateral, can also learn the free cash at that moment ([`privacy.md`](privacy.md)) |

## The stale-price check is a guess

The oracle call returns no time, so our contract cannot prove a price is fresh.
The flag is set when the price has not changed for more than 2 hours of open market
time. **The 2 hours are not calibrated.** Calibration means measuring, over several
weeks, how long the mainnet price normally stays unchanged in open sessions, then
setting the limit comfortably above the longest normal gap (D6).

At the block in `docs/evidence/mainnet-dryrun.json`, Venus rejected its own TSLAB
feeds after 3800 s and 3900 s. A feed that stops updating therefore reverts before
our flag trips. The flag matters only if a feed keeps updating with the same value.
It is off (0) on testnet, where the price is fixed.

## Admin powers

| Who | Can | Cannot | Status and test |
|---|---|---|---|
| Deployer of `TBillLedger` and `DemoMarketMaker` | set the vault address once | change it later, take funds out | tested: "lets only the deployer set the vault, once" (`TBillLedger`), "lets only the vault sell, and only the deployer set it once" (`DemoMarketMaker`). Check `vault()` after deployment |
| Vault owner (admin) | pause `borrow` and `supply` | block the last tick step or `withdrawSavings` | tested: `phases` "while paused", "works while paused". That a pause does block `borrow` and `supply`, and leaves repay and the other withdrawals open, is **not tested** |
| Vault owner (admin) | hand over ownership in two steps | decrypt a position | tested for decryption: `positions` "lets the owner decrypt the position and nobody else". The two-step handover is **not tested** |
| Anyone, without demo mode | nothing over price or calendar | override them | tested: `testFuzz_T23_noCallerCanOverrideOutsideDemoMode`, `test_T23_overrideRevertsWhenDemoModeIsOff` |
| Venus governance | change oracle feeds, bounds and max age; set the testnet price | | outside our contracts |
| TSLAB issuer | may freeze or restrict holdings (reported by [Binance's FAQ](https://www.binance.com/en/support/faq/detail/f0c03cd6509a4085b4cce1636f16be38), seen only as a search result) | | outside our contracts; not checked on chain |
| Zama Protocol | runs encryption and decryption services | | trusted, not audited by us |

The vault has no upgrade path and no changeable constant, so there is nothing to put
behind a delay (spec M-12).

## Not covered

Stolen user keys, front-end or RPC compromise, phishing, chain halts and
reorganisations, legal limits on who may hold the tokens.
