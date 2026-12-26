# Threat model

**Status, 2026-12-26.** No audit. Nothing is deployed. `VigilVault` is not written,
so every protection that lives in the vault is **planned**.

Status words:

- **built**: the code is committed and a test exists;
- **built, uncommitted**: code and test are in the working tree, not yet in git;
- **planned**: designed in [`vault-spec.md`](vault-spec.md), no contract code.

Tests named `sim/...` run the plaintext model, not a contract. They passed when
this page was written (`cd sim && node --test "test/*.test.ts"`). The Solidity
tests were not run again for this page.

## Threats

| Threat | Protection | Status | Test | What remains |
|---|---|---|---|---|
| Hunter looks for vaults near a limit | Positions and settings encrypted; no public liquidation price | planned | T-06 (planned) | Owner calls and wraps are visible ([`privacy.md`](privacy.md)) |
| Owner griefing: small calls to block a sale | Owner calls never cancel a sale; the last phase re-checks and clamps (D20) | planned | `sim/test/phases.test.ts` | An owner can stop a sale by making the vault safe, which is intended |
| Owner empties savings before they repay debt | `withdrawSavings` needs the target health or zero debt, and pays 0 between accrual and layer 1 (D27) | planned | `sim/test/savings.test.ts` | Between ticks an owner may lower the caution, withdraw and raise it again; the next tick then sells shares instead |
| Stale plan executed | Plan expires after 120 s, a move over 200 bps, or a change of flags or session (D25) | planned | `sim/test/phases.test.ts` | A fast market can expire plans repeatedly, which delays a sale |
| Keeper races, restarts, abandoned plans | Each phase runs once; a fresh plan cannot be restarted; keeper paid once per completed tick | planned | planned (vault-spec 4.6) | A keeper can delay a tick up to 120 s at a time |
| Keeper sells again and again | 30 minute cooldown and 5% cap (D13) | planned | `sim/test/phases.test.ts` (cap, cooldown) | An emergency sale (health below 1.05, price confirmed and not flagged) has no cap or cooldown |
| Keeper picks the moment | Sale price is the oracle price minus 50 bps; amount never above the plan | planned (market mock built, uncommitted) | `test/tokens/DemoMarketMaker.test.ts` | The keeper chooses when, within the 200 bps band |
| Keeper fund drained | 5 cUSDC per address and 50 in total per day (D24) | planned | `sim/test/keeper.test.ts` | Anyone can tick the same vault repeatedly and be paid. Ten addresses can empty the 100 cUSDC testnet seed in 2 days (D28). Ticks then run unpaid |
| Wrong price: zero, reverting, out of range | `valid = false`: no action that needs a price | built (price source) | `test/plain/VenusPriceSource.t.sol` | The vault must obey the flags (planned) |
| Wrong price: sudden jump over 15% | Unconfirmed for 10 minutes: only repayment from savings (D2) | built (price source) | same, `test_T17_*` | A bad print that lasts past the wait is confirmed; slow drift passes |
| Wrong price: feeds disagree | Venus's own cross-check, then revert ([source](https://docs-v4.venus.io/technical-reference/reference-oracle/resilient-oracle)) | Venus's, not ours | `deploy/mainnet-dryrun.ts` reads the bounds | Venus governance can change it. Feeds that agree on a wrong value pass |
| Stale price | Venus reverts past its feed's max age; our flag blocks borrow, withdrawals with debt, lock, and caps emergency sales (D3, D4) | built (price source) | `test_heuristic_*`, `test_T16_*` | See below |
| Market closed or gap at the open | Stricter target before and during long closes (D5); no sale while closed | calendar built; vault planned | `test/plain/UsEquityCalendar.t.sol` | A large gap can pass every layer. Trading halts and unplanned closures are unknown to the calendar. It reports closed outside 2026 and 2027 |
| Reserve shortfall | 10% of borrower interest; pays only when a vault has no shares and no savings (D17) | planned | T-29 (planned) | The reserve starts at zero. Debt above it stays on the books and the last lenders cannot withdraw it (D26). Nobody can check its size |
| Lender bank run | Withdrawals pay what cash there is, the rest later; rate rises to 12% above 80% use | planned | T-22 (planned) | No queue and no forced repayment: first come, first served, and lenders may wait a long time |
| Ledger cannot pay its yield | Index stops at the funded ceiling; lender tiers keep accruing, so keep it funded (D33, `rates.md`) | built, uncommitted | `test/tokens/TBillLedger.test.ts` | The ledger is a mock. Its funding cannot be taken back |
| Market maker out of cash | The shares are returned when the payment moves nothing | built, uncommitted | `test/tokens/DemoMarketMaker.test.ts` | No sale happens; the debt stays. Keep it funded |
| Demo switches abused | Only with `demoMode` (fixed at deployment); override lasts 1 hour | built | `test_T23_*`, `test_T31_*` | On testnet anyone can move the price and session. Never deploy mainnet with `demoMode` |
| Gas or call-trace side channel | No branching on encrypted values; same calls for every vault | planned | planned (vault-spec 4.6) | Not measured |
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

| Who | Can | Cannot | Status |
|---|---|---|---|
| Deployer of `TBillLedger` and `DemoMarketMaker` | set the vault address once | change it later, take funds out | built, uncommitted. Check `vault()` after deployment |
| Vault owner (admin) | pause `borrow` and `supply` | decrypt any pool value; block repay, withdrawals or ticks | planned |
| Anyone, after mainnet | nothing over price or calendar | override them | built (no owner in either contract) |
| Venus governance | change oracle feeds, bounds and max age; set the testnet price | | outside our contracts |
| TSLAB issuer | may freeze or restrict holdings (reported by [Binance's FAQ](https://www.binance.com/en/support/faq/detail/f0c03cd6509a4085b4cce1636f16be38), seen only as a search result) | | outside our contracts; not checked on chain |
| Zama Protocol | runs encryption and decryption services | | trusted, not audited by us |

Planned for mainnet (spec M-12): two-step ownership, a delay of at least 24 hours
on any changeable constant, no upgradeability.

## Not covered

Stolen user keys, front-end or RPC compromise, phishing, chain halts and
reorganisations, legal limits on who may hold the tokens.
