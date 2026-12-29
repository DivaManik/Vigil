# Vigil

**Vigil replaces liquidation with a guardian: no penalty, no seizure, and profit banked on the way up.**

A confidential vault for tokenised stock on BNB Smart Chain, built on the Zama Protocol. You pledge shares and
borrow test dollars; collateral, debt, savings and your robot's settings stay encrypted. A keeper that can read
none of it keeps watch. Elsewhere the keeper profits when you fail; at Vigil the keeper is paid to keep you safe.

> **Status, 2026-12-27.** Deployed to **BSC testnet (chain 97)**; see [the addresses](#deployed-on-bsc-testnet). One
> scripted run of 45 transactions exercised the vault there, including four ticks of five transactions each and reading the values back.
> Source code is **not yet verified** on any explorer. The keeper ran on testnet for 24.24 hours, to 2026-12-29 01:01
> UTC, without a restart: 39 ticks over three test vaults, with 3 follow-ups instead of the default 15
> ([record](docs/runbook.md#the-continuous-24-hour-run)). The website is not hosted: it has been run on one laptop
> against the deployed contracts, in Edge, with Zama's relayer and a stand-in for the wallet extension. All tokens,
> the T-bill ledger and the buyer are mocks.

| | |
|---|---|
| Contracts on BSC testnet | [Addresses](#deployed-on-bsc-testnet), deployed |
| Live website | *Waits for publication: not hosted yet* |
| Video (3 minutes) | *Waits for publication: not recorded yet* |
| X post or thread | *Waits for publication* |
| Repository and CI badge | *Waits for publication on GitHub* (workflow: `.github/workflows/ci.yml`) |
| Source verification | *Waits for publication: prepared (`node scripts/verify.ts`), not run* |
| Tests | 653 passing at commit `084cf3b`, on the local mock ([detail](#run-it-locally)) |

## Try it without a wallet

These steps are for the hosted website, whose link *waits for publication*: no extension, no faucet, no sign-up.
The expected results were seen in the website's in-memory preview, before deployment; prices are relative to $400.
A build of the website now talks to the deployed contracts, and these exact steps have **not** been followed that way. The same actions, with other amounts, were run
on testnet with `web/scripts/testnet-checklist.mjs`.

| Step | Do | Expected |
|---|---|---|
| 1 | Press **Try as guest** | A guest wallet appears under the menu |
| 2 | **Test the robot** → **Open the market** | The market shows as open, marked "set for testing". The override ends after 1 hour |
| 3 | **Borrow** → **Get 10 test shares**, **Make private** 10, **Open my vault**, **Put in** 10 | A vault exists; its values are hidden |
| 4 | **Borrow** 5000 | "Nothing moved (refused privately)": over the limit, and no error gives the limit away |
| 5 | **Borrow** 1600, then **Show my numbers** | 10 shares locked, you owe $1,600, loan status Safe |
| 6 | **Let a stranger try to read my loan** | Refused. In the preview this is simulated; on chain Zama's access list decides |
| 7 | **Test the robot** → **+25%** → **Check my loan now**, then **History** → **Show what it did** | "Price rose — the robot saved part of the gain." About 0.6 share became about $298 of savings |
| 8 | **Test the robot** → **−30%** → **Check my loan now**, then **History** → **Show what it did** | "Price fell — the robot paid part of your loan from your safety savings." Debt about $1,300, savings $0, no shares sold, no penalty |
| 9 | **Lend** → **Get 1,000 test dollars**, **Put in the pool** 400, **Show my numbers** | $400 in the pool and your lender rate, 3.25% a year |
| 10 | **Test the robot** → **Back to normal** | Real price and session again |

## The five judging criteria

Zama's criteria for this track, as written in
[Zama Developer Program Season 6: Build on BNB Chain](https://www.zama.org/post/zama-developer-program-mainnet-season-6-build-confidential-finance-on-bnb-chain)
(the [hackathon page](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon) lists the same five; both read
on 2026-12-26; no weights are given for this track):

| Criterion, quoted | Where to see it | Not there yet |
|---|---|---|
| "Use case: Does confidentiality unlock something that wasn't possible before?" | A loan whose liquidation point nobody can hunt, and a keeper that protects a position it cannot read. [Comparison](#how-vigil-differs), `/simulate` | |
| "Confidentiality design: What stays encrypted, and who can decrypt it?" | [Privacy table](#privacy), `/privacy`, [`docs/privacy.md`](docs/privacy.md), [`docs/threat-model.md`](docs/threat-model.md) | Not yet looked at on a block explorer |
| "Functionality: Does it work end-to-end on BNB Smart Chain testnet?" | Deployed on chain 97; [`docs/evidence/testnet-run.json`](docs/evidence/testnet-run.json) has a transaction link per step and the decrypted results. Checks before deployment in [`docs/gates.md`](docs/gates.md) | The website and the keeper have not run against it; source not verified; FHE cost used is not reported by the chain |
| "UX: Does it make working with encrypted state feel simple?" | The steps above: hidden values with one **Show my numbers**, one signature for many values, a guest wallet, plain sentences for refusals | Zama's relayer worked from a browser on testnet (encryption, user decryption, a refused stranger), with some 503 answers along the way; no real wallet extension tried |
| "Mainnet readiness: Is the code clean, well-tested, and documented?" | `test/`, `sim/`, `keeper/test/`, `web/test/`, CI workflow, [`docs/slither.md`](docs/slither.md), [`docs/mainnet-plan.md`](docs/mainnet-plan.md), [`docs/runbook.md`](docs/runbook.md), read-only runs against BSC mainnet with the US market [closed](docs/evidence/mainnet-dryrun.json) and [during market hours](docs/evidence/mainnet-dryrun-open-market.json) (the second without the NYSE session check) | No audit: the [security review](docs/security-review.md) is internal. No coverage figure is quoted |

## Deployed on BSC testnet

Chain 97, deployed 2026-12-27 from block 150848249. All 42 settings were read back as expected
([`testnet-deploy.json`](docs/evidence/testnet-deploy.json)). The code on chain matches the production build of this
repository (`scripts/check-bytecode.ts`); it is not yet published on an explorer.

| Contract | Address |
|---|---|
| VigilVault | [`0x71b973aFEBFD303A967649f917c0Ee0381258DEa`](https://testnet.bscscan.com/address/0x71b973aFEBFD303A967649f917c0Ee0381258DEa) |
| UsEquityCalendar | [`0x704B518d0f16D0e4992759B2F8ddfB1C389eC2ac`](https://testnet.bscscan.com/address/0x704B518d0f16D0e4992759B2F8ddfB1C389eC2ac) |
| VenusPriceSource | [`0x16Dd116A667BcD36d00598ba1Ea395F4C3934c4A`](https://testnet.bscscan.com/address/0x16Dd116A667BcD36d00598ba1Ea395F4C3934c4A) |
| ConfidentialTSLAB (cTSLAB wrapper) | [`0x3035Ff7cE7A77edA1e8F23566430CEa279BA6d5b`](https://testnet.bscscan.com/address/0x3035Ff7cE7A77edA1e8F23566430CEa279BA6d5b) |
| TBillLedger (mock) | [`0x577EbA8e48960CDc229311bE913b4d10Ac726A13`](https://testnet.bscscan.com/address/0x577EbA8e48960CDc229311bE913b4d10Ac726A13) |
| DemoMarketMaker (mock) | [`0xE9b7C5b40333772eDE43C1C07071140d96fe12a1`](https://testnet.bscscan.com/address/0xE9b7C5b40333772eDE43C1C07071140d96fe12a1) |
| PositionLib (library) | [`0x4f1EAF504A7C29A32866237a7D9a6508A50ECc12`](https://testnet.bscscan.com/address/0x4f1EAF504A7C29A32866237a7D9a6508A50ECc12) |
| LendingLib (library) | [`0xe7BFd30DaA02Ec8153246B034d62F49E262399Fe`](https://testnet.bscscan.com/address/0xe7BFd30DaA02Ec8153246B034d62F49E262399Fe) |
| TickPlanLib (library) | [`0x39d4eC51612EFb50cA15cE2B5d5891Dbd9530dBF`](https://testnet.bscscan.com/address/0x39d4eC51612EFb50cA15cE2B5d5891Dbd9530dBF) |
| TickSettleLib (library) | [`0xfa73d64D73a25ba43a1886Ba1E31E160770fdc46`](https://testnet.bscscan.com/address/0xfa73d64D73a25ba43a1886Ba1E31E160770fdc46) |

It uses Zama's cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78`, the mock TSLAB `0x10d63B1203E5A0719AbbE927C8BFc87135b2F129` and Venus's testnet oracle.

In the [evidence run](docs/evidence/testnet-run.json), one wallet wrapped and deposited 10 shares, borrowed, was
refused a second borrow (mined, moved nothing), saw part of a demo price rise saved, a fall repaid from savings, a
capped sale of 5% and an emergency sale, repaid, took collateral back, lent and withdrew. A second key was refused
when it tried to read the debt.

The [safety checks](docs/evidence/testnet-safety.json) paused the deployed vault: borrow and supply were refused,
while ticks, repayment and every withdrawal kept working. The [price jump guard](docs/evidence/testnet-jump-guard.json)
was checked on a second, throwaway deployment with a mock oracle: an unconfirmed 40% fall stopped borrowing and
selling until it was confirmed 10 minutes later.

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

## Privacy

| Data | Status | Who can read it |
|---|---|---|
| Shares, debt, savings, price anchor | Encrypted | The vault owner |
| Robot settings, robot action codes | Encrypted | The vault owner |
| A lender's balance | Encrypted | That lender |
| Interest rate applying now | Encrypted | A borrower or lender, once their position is touched; anyone can become one by opening an empty vault |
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
- **We depend on Zama's coprocessor and key management**, which we have not audited. A stolen wallet key reads
  everything that wallet may read.

## What is mock

| Part | What it is here |
|---|---|
| Preview adapter | Used only when the deployment file names no vault: everything stays in the browser tab. The committed file names the testnet vault |
| Share buyer (`DemoMarketMaker`) | A mock that buys at the oracle price minus 0.5% |
| Savings (`TBillLedger`) | A mock standing in for short-term US government bonds, 3.5% a year |
| Demo switches | Public buttons that move the price or force the market session for 1 hour. A deployment with `demoMode = false` has none |
| Test money | Venus's test TSLAB and a USDC mock. No value |
| Testnet price | Venus's testnet oracle returns a fixed $400, so staleness cannot be detected there |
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

At commit `084cf3b` each part of `npm test` was run separately, not as one command: contracts and offline
deployment tests 334 passing (1 skipped, 2 todo), simulation 141, keeper 68 and 13 on a local chain (under Linux),
website 97 (under Windows). That is 653 passing and none failing, all on the local mock or in plaintext.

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
- **When it ticks.** On testnet the keeper ticks a vault when public data changes (price, market session, an owner's
  call, an unfinished plan), follows up possible capped sales a cooldown apart, and otherwise once every 6 hours. The
  mainnet design is a tick every 5 minutes, with the gas covered by the fee from the keeper fund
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
