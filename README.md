# Vigil

[![ci](https://github.com/DivaManik/Vigil/actions/workflows/ci.yml/badge.svg)](https://github.com/DivaManik/Vigil/actions/workflows/ci.yml)

**Vigil replaces liquidation with a guardian: no penalty, no seizure, and profit banked on the way up.**

A confidential vault for tokenised stock on BNB Smart Chain, built on the Zama Protocol. You pledge shares and
borrow test dollars; collateral, debt, savings and your robot's settings stay encrypted. A keeper that can read
none of it keeps watch. Elsewhere the keeper profits when you fail; at Vigil the keeper is paid to keep you safe.

> **Status, 2026-12-31.** Deployed to **BSC testnet (chain 97)** on 2026-12-29; see [the addresses](#deployed-on-bsc-testnet).
> Recorded on this vault, with transaction links: a [loan while the US market was open](docs/evidence/testnet-d38-loan.json);
> a [loan while it was closed, at the 30% limit, with a lend and take-back](docs/evidence/testnet-d38-closed-loan.json);
> [shares taken out while it was closed](docs/evidence/testnet-d38-closed-withdraw.json);
> [the 30% limit in the last hour before a close](docs/evidence/testnet-d38-last-hour.json); the keeper on a server
> [saving a gain, repaying from savings and selling 5%](docs/evidence/testnet-d38-robot.json) at test prices, and
> [checking the presser's vault after a test switch](docs/evidence/testnet-d38-press.json); and
> [a new guest going through the website](docs/evidence/testnet-d38-site-visit.json) on a laptop: loan, refusal, robot
> check, History, a refused stranger, lending. A [24-hour keeper run](docs/evidence/testnet-keeper-run-d38.json) ran
> without a restart, but its daily gas cap held back ordinary checks for the last two hours. The source of all
> eleven contracts is **verified** on BscScan testnet and Sourcify, and the website is not hosted. All tokens, the T-bill ledger and the buyer are
> mocks. The testnet share price is copied from the Venus price on BNB Chain mainnet by our own robot, its only writer.

| | |
|---|---|
| Contracts on BSC testnet | [Addresses](#deployed-on-bsc-testnet), deployed |
| Live website | *Waits for publication: not hosted yet* |
| Video (3 minutes) | *Waits for publication: not recorded yet* |
| X post or thread | *Waits for publication* |
| Repository | [github.com/DivaManik/Vigil](https://github.com/DivaManik/Vigil), with its [CI runs](https://github.com/DivaManik/Vigil/actions/workflows/ci.yml) (workflow: `.github/workflows/ci.yml`) |
| Source verification | All eleven contracts, exact match on BscScan testnet and Sourcify ([links](#deployed-on-bsc-testnet)) |
| Tests | 931 passing at commit `2662736`, on a local mock or in plaintext ([detail](#run-it-locally)) |

## Try it without a wallet

These steps are for the hosted website, whose link *waits for publication*: no extension, no faucet, no sign-up.
Each step on the chain waits for the network, usually under a minute. Amounts depend on the price of the day.

| Step | Do | Expected |
|---|---|---|
| 1 | **Borrow** page → **Try as guest** | A guest wallet appears at the top right and receives coins for fees and 10 test shares |
| 2 | **Make 10 shares private**, **Open my vault**, **Lock 10 shares** | A vault exists; its values are hidden |
| 3 | **Borrow** the amount the page offers | The page states the limit in force. Market closed: 30% of the value, at the lower of the closing price and the price now (about $1,150 for 10 shares at $385). Market open: about 41% with the Balanced setting |
| 4 | **Show my numbers** | 10 shares locked, what you owe, "Your loan is safe" |
| 5 | **Borrow** 1000 more | "Nothing moved (refused privately)": over the limit, and no error gives the limit away |
| 6 | **Lend** → **Put in** 100, then **Take back** | The money goes into the pool and comes back |
| 7 | **Test** → if the market is closed, **Open** it first; change the price; **Check my loan now**, then **History** | The robot runs its five steps and reports what it did. A switch counts for every visitor and ends after 1 hour. About 5 minutes after a press the keeper may check your vault by itself |
| 8 | **Test** → **Back to normal** | Real price and session again |

All eight steps were followed on 2026-12-31, with the market closed, on a production build on a laptop (headless
Chrome, a new guest, real clicks) against the deployed vault
([record](docs/evidence/testnet-d38-site-visit.json)). Nothing has been tried on a hosted site.

## The five judging criteria

Zama's criteria for this track, as written in
[Zama Developer Program Season 6: Build on BNB Chain](https://www.zama.org/post/zama-developer-program-mainnet-season-6-build-confidential-finance-on-bnb-chain)
(the [hackathon page](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon) lists the same five; both read
on 2026-12-26; no weights are given for this track):

| Criterion, quoted | Where to see it | Not there yet |
|---|---|---|
| "Use case: Does confidentiality unlock something that wasn't possible before?" | A loan whose liquidation point nobody can hunt, and a keeper that protects a position it cannot read. [Comparison](#how-vigil-differs), `/simulate` | |
| "Confidentiality design: What stays encrypted, and who can decrypt it?" | [Privacy table](#privacy), `/privacy`, [`docs/privacy.md`](docs/privacy.md), [`docs/threat-model.md`](docs/threat-model.md) | Not yet looked at on a block explorer |
| "Functionality: Does it work end-to-end on BNB Smart Chain testnet?" | Deployed on chain 97; the records named in the status above have transaction links, and most have decrypted results, as does [`testnet-run.json`](docs/evidence/testnet-run.json) for the earlier vault. Checks before deployment in [`docs/gates.md`](docs/gates.md) | The website has run on one laptop only; no emergency sale or pause is recorded on the current vault; FHE cost used is not reported by the chain |
| "UX: Does it make working with encrypted state feel simple?" | The steps above: hidden values with one **Show my numbers**, one signature for many values, a guest wallet, plain sentences for refusals | Zama's relayer worked from a browser on testnet (encryption, user decryption, a refused stranger), with some 503 answers along the way; no successful run with a real wallet extension is recorded |
| "Mainnet readiness: Is the code clean, well-tested, and documented?" | `test/`, `sim/`, `keeper/test/`, `web/test/`, CI workflow, [`docs/slither.md`](docs/slither.md), [`docs/mainnet-plan.md`](docs/mainnet-plan.md), [`docs/runbook.md`](docs/runbook.md), read-only runs against BSC mainnet with the US market [closed](docs/evidence/mainnet-dryrun.json) and [during market hours](docs/evidence/mainnet-dryrun-open-market.json) (the second without the NYSE session check) | No audit: the [security review](docs/security-review.md) is internal. Coverage (98.7% of lines) is of a local mock; the [CI run on GitHub](https://github.com/DivaManik/Vigil/actions/runs/52895978086) passed on 2026-12-31 (commit `c3c7cbe`) |

## Deployed on BSC testnet

Chain 97, deployed 2026-12-29 from block 151332666. All 50 settings were read back as expected
([`testnet-deploy-d38.json`](docs/evidence/testnet-deploy-d38.json)). The code on chain matches the production build of
this repository (`scripts/check-bytecode.ts`). The source of all eleven is verified, with an exact match, on BscScan
testnet (each address below) and on Sourcify (checked on 2026-12-31).

| Contract | Address (BscScan) | Sourcify |
|---|---|---|
| VigilVault | [`0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93`](https://testnet.bscscan.com/address/0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93#code) | [source](https://sourcify.dev/server/repo-ui/97/0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93) |
| UsEquityCalendar | [`0x622911053475471A298C1B8373dAfb3Cc1DCDb20`](https://testnet.bscscan.com/address/0x622911053475471A298C1B8373dAfb3Cc1DCDb20#code) | [source](https://sourcify.dev/server/repo-ui/97/0x622911053475471A298C1B8373dAfb3Cc1DCDb20) |
| PriceBoard (testnet price) | [`0x1deAE021da4b6E0fbB503D017A15Ac789f5F1FD1`](https://testnet.bscscan.com/address/0x1deAE021da4b6E0fbB503D017A15Ac789f5F1FD1#code) | [source](https://sourcify.dev/server/repo-ui/97/0x1deAE021da4b6E0fbB503D017A15Ac789f5F1FD1) |
| VenusPriceSource | [`0x78ece5bf5847e473E67c1eff561F1E4fEf200762`](https://testnet.bscscan.com/address/0x78ece5bf5847e473E67c1eff561F1E4fEf200762#code) | [source](https://sourcify.dev/server/repo-ui/97/0x78ece5bf5847e473E67c1eff561F1E4fEf200762) |
| ConfidentialTSLAB (cTSLAB wrapper) | [`0xFea4fe379aE40d4aa27989026881B5Bd90d06417`](https://testnet.bscscan.com/address/0xFea4fe379aE40d4aa27989026881B5Bd90d06417#code) | [source](https://sourcify.dev/server/repo-ui/97/0xFea4fe379aE40d4aa27989026881B5Bd90d06417) |
| TBillLedger (mock) | [`0x7584722f43BB6c8Bec9398164F36e3488EaC287c`](https://testnet.bscscan.com/address/0x7584722f43BB6c8Bec9398164F36e3488EaC287c#code) | [source](https://sourcify.dev/server/repo-ui/97/0x7584722f43BB6c8Bec9398164F36e3488EaC287c) |
| DemoMarketMaker (mock) | [`0x15f985079D194465f701BBc70F2959a7b887bC03`](https://testnet.bscscan.com/address/0x15f985079D194465f701BBc70F2959a7b887bC03#code) | [source](https://sourcify.dev/server/repo-ui/97/0x15f985079D194465f701BBc70F2959a7b887bC03) |
| PositionLib (library) | [`0xdf0D42Cc7662CcECb3509aA489E9757A88a1FE79`](https://testnet.bscscan.com/address/0xdf0D42Cc7662CcECb3509aA489E9757A88a1FE79#code) | [source](https://sourcify.dev/server/repo-ui/97/0xdf0D42Cc7662CcECb3509aA489E9757A88a1FE79) |
| LendingLib (library) | [`0xb6BcbE0da86E70fD6979ACdbDAD2a9A7e4D47A5A`](https://testnet.bscscan.com/address/0xb6BcbE0da86E70fD6979ACdbDAD2a9A7e4D47A5A#code) | [source](https://sourcify.dev/server/repo-ui/97/0xb6BcbE0da86E70fD6979ACdbDAD2a9A7e4D47A5A) |
| TickPlanLib (library) | [`0xf64DEE0f0b08c10e11c0a337F184754F9489E1Ce`](https://testnet.bscscan.com/address/0xf64DEE0f0b08c10e11c0a337F184754F9489E1Ce#code) | [source](https://sourcify.dev/server/repo-ui/97/0xf64DEE0f0b08c10e11c0a337F184754F9489E1Ce) |
| TickSettleLib (library) | [`0x2bd91fDc07d40F21745aaE116fed7650d826C2Ce`](https://testnet.bscscan.com/address/0x2bd91fDc07d40F21745aaE116fed7650d826C2Ce#code) | [source](https://sourcify.dev/server/repo-ui/97/0x2bd91fDc07d40F21745aaE116fed7650d826C2Ce) |

It uses Zama's cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78`, the mock TSLAB `0x10d63B1203E5A0719AbbE927C8BFc87135b2F129` and, for the price, `PriceBoard`: our
robot copies the Venus price on BNB Chain mainnet to it. A posted price is not used after 90 minutes, one post is
accepted per 10 minutes, and one post can move the price by at most 15%. The robot is the only writer and is trusted:
a wrong or stolen writer key could move the price by that step every 10 minutes (D38 in [`docs/decisions.md`](docs/decisions.md)).

**Earlier vault.** The records below come from the vault deployed on 2026-12-27
(`0x71b973aFEBFD303A967649f917c0Ee0381258DEa`), which had Venus's testnet oracle and lent nothing while the market was closed. Its emergency
sale, pause checks and jump guard check were not repeated on the vault above. In the [evidence run](docs/evidence/testnet-run.json), one wallet wrapped and deposited 10
shares, borrowed, was refused a second borrow (mined, moved nothing), saw part of a demo price rise saved, a fall repaid
from savings, a capped sale of 5% and an emergency sale, repaid, took collateral back, lent and withdrew. A second key
was refused when it tried to read the debt.

The [safety checks](docs/evidence/testnet-safety.json) paused that vault: borrow and supply were refused, while ticks,
repayment and every withdrawal kept working. The [price jump guard](docs/evidence/testnet-jump-guard.json) was checked
on a second, throwaway deployment with a mock oracle: an unconfirmed 40% fall stopped borrowing and selling until it was
confirmed 10 minutes later.

## How Vigil differs

Vigil's column describes its design.

| | Typical public lending | Liquidation-based lending | **Vigil** |
|---|---|---|---|
| Collateral, debt and liquidation point | Public | Varies | **Encrypted** |
| Health status | Anyone can work it out | Varies | **No health bit is decrypted** |
| Pool figures | Public | Varies | **No pool number is ever published; anyone can learn the rate tier, and participants can probe free cash** |
| When the price falls | Liquidation | Liquidation | **Repay from savings, then sell a slice, then sell what is needed. No penalty** |
| Banks profit on the way up | No | No | **Yes** |
| Private robot settings | No | No | **Yes** |
| Idle money earns | Varies | Varies | **Yes (savings ledger, a mock here)** |
| Paid to watch the loan | A liquidator, when you fail | A liquidator, when you fail | **A keeper, from a share of borrower interest** |

## While the US market is closed

While open, the limit is about 41%, 35% or 30% of value, by the robot's caution setting. Loans stay available while
closed. New loans while the US market is closed are capped at 30% of your shares' value, because shares
cannot be sold until it reopens. A price gap of more than 70% before the open could still cause a loss that the reserve
may not fully cover. The value is counted at the lower of the closing price and the price now. In the last hour before
a close (four hours before a long one) the cap is 30% at the price now. Taking shares out with a loan open follows the
same cap. The closing price is the last price the vault read in the last 30 minutes of a session, not the exchange's
official close. If it was not recorded, new loans wait until the market opens; paying back works. A price that is too
old or not yet confirmed also stops new loans (decision D38 in [`docs/decisions.md`](docs/decisions.md)).

## Privacy

| Data | Status | Who can read it |
|---|---|---|
| Shares, debt, savings, price anchor | Encrypted | The vault owner |
| Robot settings, robot action codes | Encrypted | The vault owner |
| A lender's balance | Encrypted | That lender |
| Interest rate applying now | Encrypted | A borrower or lender, from their own call until another call changes the pool; anyone can become one by opening an empty vault |
| Total debt, total supplied, share of the pool in use | Encrypted | Nobody |
| Reserve fund, keeper fund, pool savings | Encrypted | Nobody, the admin included |
| Rate rules, limits, price, market session, keeper fee | Public | Everyone |
| Which addresses have a vault or lend; time, sender and function of every call | Public | Everyone |

**What leaks:**

- **Wrap and unwrap amounts are public**, by the token standard. A wrap is an upper bound on a deposit, and a
  strong hint if the deposit follows at once.
- **Anyone can learn the current rate tier:** opening an empty vault is enough to be allowed to read the rate, and the tier shows whether use of the pool is up to 50%, 50% to 80%, or above 80%.
  Estimating the totals takes many visible, paid transactions.
- **A cut-short withdrawal reveals how much cash is free**, and so can a large borrow that moves nothing.
- **A keeper that was due a fee and got none learns that the keeper fund is nearly empty.**
- **Behaviour shows.** A repayment right after a price fall suggests the vault was close to a limit.
- **We depend on Zama's coprocessor, key management and relayer**, which we have not audited. The browser sends
  encrypted inputs and decryption requests through the relayer, so its operator can see which address asks for which
  encrypted value, and when, with the usual network data. By Zama's design it does not see the values; we have not
  checked that. A stolen wallet key reads everything that wallet may read.
- **A lender learns** their own balance and the rate tier, and can find out how much cash is free by withdrawing.

## What is mock

| Part | What it is here |
|---|---|
| Preview adapter | Used only when the deployment file names no vault: everything stays in the browser tab. The committed file names the testnet vault |
| Share buyer (`DemoMarketMaker`) | A mock that buys at the oracle price minus 0.5% |
| Savings (`TBillLedger`) | A mock standing in for short-term US government bonds, 3.5% a year |
| Demo switches | Public buttons that move the price or force the market session for 1 hour. A deployment with `demoMode = false` has none |
| Test money | Venus's test TSLAB and a USDC mock. No value |
| Testnet price | The share price follows the Venus price on BNB Chain mainnet, copied to the test network by our own robot, its only writer. A price that is too old is not used, and new loans wait until the robot is back |
| Encryption in local tests | The fhevm cleartext mock: no real FHE |
| Website chain tests | The real vault and libraries; the stock token, cUSDC wrapper and price oracle are test doubles (`web/chain/contracts/TestDoubles.sol`); encryption is the local mock |

This is a hackathon prototype, not a licensed financial product.

## Simulation: Vigil and a typical liquidation-based loan

Daily TSLA closes, 100 shares, debt of 30% of the share value on both sides, 7% borrow interest. The typical loan
is liquidated above 70% with a 10% penalty. Figures are final equity as a share of starting equity. This is a
plaintext model of the rules, not the contracts; method and every row in [`sim/README.md`](sim/README.md).

| Period (TSLA close) | Vigil | Typical loan | Difference |
|---|---|---|---|
| 2022 crash, $409.97 to $108.10 | 8.9% | 1.9% | Vigil ahead by $1,994 |
| **Crash and recovery, $479.86 to $221.86 to $449.72** | 74.9% | 87.8% | **Vigil behind by $4,343** |
| **2023 rally, $108.10 to $293.34** | 312.9% | 343.2% | **Vigil behind by $2,287** |

**Vigil does not protect against the price falling.** In 2022 it keeps about a tenth of the starting equity; what
it avoids is the penalty and the forced seizure. It does worse when the price rises (it sold some shares on the
way up) and when a fall stops short of liquidating the other loan and then recovers (Vigil had already sold).
Much of the difference comes from repaying early, which a careful borrower could also do by hand.

Price data: the DoltHub database `post-no-preference/stocks`, CC BY-SA 4.0 ([`sim/data/README.md`](sim/data/README.md)).

## Run it locally

The website alone (Node 22.18 or later):

```sh
cd web && npm ci && npm run build && npm start   # http://localhost:3000
```

Everything (Node 22.24.0, see `.nvmrc`; we use Linux under WSL2):

```sh
npm run setup   # root and web packages
npm test        # contracts, simulation, keeper, website
```

At commit `2662736`, `npm test` on a fresh clone (Linux under WSL2) gave: contracts and offline deployment tests 412
passing (1 skipped, 2 todo), simulation 142, keeper 175 and 20 on a local chain, website 182. That is 931 passing and
none failing. `npm run test:web:chain`, not part of `npm test`, passed 18 more; `npm run coverage` reported 98.7% of
lines covered. **What is mocked:** encryption is the fhevm cleartext mock, the chain is local, and the website's chain
tests use test doubles for the stock token, the dollar wrapper and the price oracle; the fork tests were not run. After
later fixes to website text and lint, up to commit `e3b2118`, the website tests (182), its chain tests, lint, the type
check and the website build were run again and passed.

Other commands: `npm run lint`, `npm run coverage`, `npm run slither`, `npm run secrets`. The website's local
chain and browser tests are described in [`web/README.md`](web/README.md), the keeper in
[`keeper/README.md`](keeper/README.md). Nothing above sends a transaction to a public network.

## Architecture in short

```
browser (web/)  --encrypted input, user decryption-->  Zama relayer
      |                                                     |
      v                                                     v
  VigilVault  <---- five tick steps ----  keeper/ (reads public data only)
      |
      +-- cTSLAB, confidential dollars   ERC-7984 wrappers
      +-- VenusPriceSource               Venus oracle, with price guards
      +-- UsEquityCalendar               New York session, holidays, DST
      +-- TBillLedger (mock)             savings yield
      +-- DemoMarketMaker (mock)         buys the shares a tick sells
```

- **Blind keeper.** Anyone may tick any vault. Every decision is taken inside the encryption (compare and select),
  so each vault goes through the same calls whether or not anything happens. One tick is five transactions,
  because one does not fit the FHE cost limit ([`docs/gates.md`](docs/gates.md), G4).
- **When it ticks.** On testnet the keeper works from public data only: it ticks a vault that borrowed when the
  price crosses that vault's public safe price, when a capped sale or a profit lock may be due, when a change of
  choices forces it, or after 3 days. It waits 5 minutes beside an owner who just acted or pressed a test switch. A
  press is checked for the vault of whoever pressed, on a separate daily gas budget. The mainnet design is a tick
  every 5 minutes paid from the keeper fund; whether the fee covers the gas is not calibrated
  ([`keeper/README.md`](keeper/README.md)).
- **What a tick does.** Adds interest; banks part of a gain; on a fall repays from savings, then sells at most 5%
  while the market is open, then in an emergency as much as needed; before a long market close asks for more
  safety; covers bad debt from a reserve before lenders are touched.
- **Confidential interest curve.** The pool's use picks 5%, 7% or 12% without revealing it; lenders get 3.25%,
  4.5% or 7%; borrower interest splits 85% lenders, 10% reserve, 5% keeper ([`docs/rates.md`](docs/rates.md)).
- The vault's logic is in linked libraries (contract size limit). No proxy, nothing upgradeable. The admin can
  pause new loans and deposits and nothing else; repaying, withdrawing and ticks are never paused.
- Design and decisions: [`docs/vault-spec.md`](docs/vault-spec.md), [`docs/decisions.md`](docs/decisions.md).

License: BSD-3-Clause-Clear (`package.json`). The price data file has its own licence, above.
