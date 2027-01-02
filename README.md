# Vigil

**Vigil replaces liquidation with a guardian: no penalty, no seizure, and profit banked on the way up.**

[![ci](https://github.com/DivaManik/Vigil/actions/workflows/ci.yml/badge.svg)](https://github.com/DivaManik/Vigil/actions/workflows/ci.yml)

> ⚠️ **Testnet only. Not audited. No real money.** The transaction hashes here are real transactions on BSC testnet
> (chain 97). Every mock is marked 🧪. The keeper is a program that decides with fixed numbers; it uses no language
> model. This is a hackathon prototype, not a licensed financial product.

| Item | Where it stands |
|---|---|
| Live website | <https://vigil-testnet.vercel.app> (BSC testnet) |
| Demo video | **TODO:** not recorded yet |
| X post | **TODO** |
| Website | Hosted on Vercel. Its price chart shows the history the price writer has stored since 2026-12-29 |
| Keeper and price writer | Two services on a small Linux server |

Vigil is a confidential vault for tokenised stock on BNB Smart Chain, built on the Zama Protocol. You pledge shares
and borrow test dollars. Collateral, debt, savings and your robot's settings stay encrypted.

- **Encrypted borrowing** against tokenised stock.
- **Three-layer defence with no penalty:** repay from savings, then sell a small slice, then sell what is needed.
- **Gain lock:** part of a price rise moves into mock T-bill savings 🧪.
- **Private lending pool.** Anyone can lend.
- **Closed-market rules:** you can still borrow at night and on weekends, within a smaller limit.

**The three presets** ("caution"). Health is 70% of the share value divided by the debt. The numbers are compiled
into the contracts ([`PositionLib`](contracts/vault/PositionLib.sol), [`TickPlanLib`](contracts/vault/TickPlanLib.sol)).

| Caution | Target after a borrow or a sale | Defend line | Weekend line (long closes) | Most you can borrow, market open | Market closed or closing |
|---|---|---|---|---|---|
| Balanced | 170% | 140% | 160% | about 41% of share value | 30% |
| Careful | 200% | 160% | 190% | 35% | 30% |
| Very careful | 230% | 180% | 210% | about 30% | 30% |

Read more: [specification](docs/vault-spec.md) · [decisions](docs/decisions.md) · [privacy](docs/privacy.md) ·
[threat model](docs/threat-model.md) · [early gates](docs/gates.md) · [evidence](docs/evidence) ·
[future work](docs/roadmap.md)

**Contents:** [1 Overview](#vigil) · [2 For judges](#2-for-judges) · [3 Problem](#3-the-problem) ·
[4 How it works](#4-how-it-works) · [5 The app](#5-what-the-app-does) · [6 Addresses](#6-addresses) ·
[7 Proof](#7-proof) · [8 Mocks](#8-mocks-and-fallbacks) · [9 Run](#9-how-to-run) · [10 New](#10-what-is-new) ·
[11 Limits](#11-limitations) · [12 Repository](#12-repository-money-rules-credits-licence)

## 2. For judges

**Try it with no install:** <https://vigil-testnet.vercel.app>. To run your own copy, see [section 9](#9-how-to-run).
Repository: <https://github.com/DivaManik/Vigil>.

As a guest, no browser extension is needed. The hosted guest faucet holds a limited amount of test BNB and gives one grant per address a day;
if it says it is empty, connect your own wallet. Each step on the chain waits
for the network, usually under a minute. Amounts depend on the price of the day.

| Step | Do | Expected |
|---|---|---|
| 1 | **Launch the app** → **Try as guest** | A guest wallet appears and receives coins for fees and 10 test shares 🧪 |
| 2 | **Make 10 shares private**, **Open my vault**, **Lock 10 shares** | A vault exists. Its values are hidden |
| 3 | **Borrow** the amount the page offers | The page states the limit in force (30% if the market is closed) |
| 4 | **Show my numbers** | What you locked, what you owe, "Your loan is safe" |
| 5 | **Borrow** 1000 more | "Nothing moved (refused privately)": no error gives the limit away |
| 6 | **Lend** → **Put in** 100, then **Take back** | The money goes into the pool and comes back |
| 7 | **Test** → open the market if it is closed, change the price, **Check my loan now**, then **History** | The robot runs five steps and reports what it did |
| 8 | **Test** → **Back to normal** | Real price and market hours again |

These steps were followed once, on 2026-12-31, with the market closed, on a production build on one laptop (headless
Chrome, a new guest, real clicks): [record](docs/evidence/testnet-d38-site-visit.json). A test switch counts for every
visitor and ends after 1 hour.

On 2027-01-02 one new guest did steps 1 to 4 on the hosted site (borrowing $100), disconnected, came back to the same
loan and paid it back: [record](docs/evidence/testnet-d38-hosted-visit.json). Steps 5 to 8 were not repeated there.

**Key addresses** (all 11 in [section 6](#6-addresses)):

| What | Address |
|---|---|
| Vault | [`0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93`](https://testnet.bscscan.com/address/0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93#code) |
| Share wrapper (cTSLAB) | [`0xFea4fe379aE40d4aa27989026881B5Bd90d06417`](https://testnet.bscscan.com/address/0xFea4fe379aE40d4aa27989026881B5Bd90d06417#code) |
| Dollar wrapper (cUSDCMock 🧪, not ours) | [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |
| T-bill ledger 🧪 | [`0x7584722f43BB6c8Bec9398164F36e3488EaC287c`](https://testnet.bscscan.com/address/0x7584722f43BB6c8Bec9398164F36e3488EaC287c#code) |
| Price board | [`0x1deAE021da4b6E0fbB503D017A15Ac789f5F1FD1`](https://testnet.bscscan.com/address/0x1deAE021da4b6E0fbB503D017A15Ac789f5F1FD1#code) |

**Transactions of the demo video:** **TODO**, to be listed when it is recorded. **Recording note:** **TODO**. The
existing records are in [section 7](#7-proof).

**The five judging criteria.** Zama's criteria for this track, as written in
[Zama Developer Program Season 6: Build on BNB Chain](https://www.zama.org/post/zama-developer-program-mainnet-season-6-build-confidential-finance-on-bnb-chain)
(the [hackathon page](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon) lists the same five; both read on
2026-12-26; no weights are given for this track):

| Criterion, quoted | Where to see it | Not there yet |
|---|---|---|
| "Use case: Does confidentiality unlock something that wasn't possible before?" | A loan whose liquidation point nobody can read, and a keeper that protects a position it cannot read. [Section 3](#3-the-problem), `/simulate` | |
| "Confidentiality design: What stays encrypted, and who can decrypt it?" | [Privacy table](#what-is-encrypted-and-who-can-decrypt-it), `/privacy`, [`docs/privacy.md`](docs/privacy.md), [`docs/threat-model.md`](docs/threat-model.md) | Vault transactions have not been inspected on a block explorer |
| "Functionality: Does it work end-to-end on BNB Smart Chain testnet?" | Deployed on chain 97, with [records](#7-proof) that have transaction links and, in most, decrypted results | The website has run on one laptop only; no emergency sale or pause is recorded on the current vault; the FHE cost used is not reported by the chain |
| "UX: Does it make working with encrypted state feel simple?" | The steps above: hidden values with one **Show my numbers**, a guest wallet, plain sentences for refusals | No successful run with a real wallet extension is recorded; Zama's relayer answered some requests with a 503 |
| "Mainnet readiness: Is the code clean, well-tested, and documented?" | [Tests](#test-results), [`docs/slither.md`](docs/slither.md), [`docs/mainnet-plan.md`](docs/mainnet-plan.md), [`docs/runbook.md`](docs/runbook.md), read-only runs against BSC mainnet with the US market [closed](docs/evidence/mainnet-dryrun.json) and [during market hours](docs/evidence/mainnet-dryrun-open-market.json) (the second without the NYSE session check) | No audit: the [security review](docs/security-review.md) is internal. Coverage is of a local mock |

## 3. The problem

On public lending, anyone can read your collateral and your debt, and so work out the price at which you are
liquidated. That price can be hunted. When it is reached, someone else is paid to take your shares at a penalty.

Stock markets also close. At night and on weekends the shares cannot be sold, and the price can open far from where
it closed.

Vigil's column below describes its design.

| | Typical public lending | Liquidation-based lending | **Vigil** |
|---|---|---|---|
| Collateral, debt and liquidation point | Public | Varies | **Encrypted** |
| Health status | Anyone can work it out | Varies | **No health bit is decrypted** |
| Pool figures | Public | Varies | **No pool number is ever published; anyone can learn the rate tier, and participants can probe free cash** |
| When the price falls | Liquidation | Liquidation | **Repay from savings, then sell a slice, then sell what is needed. No penalty** |
| Banks profit on the way up | No | No | **Yes** |
| Private robot settings | No | No | **Yes** |
| Idle money earns | Varies | Varies | **Yes (savings ledger, a mock 🧪 here)** |
| Paid to watch the loan | A liquidator, when you fail | A liquidator, when you fail | **A keeper, from a share of borrower interest** |

## 4. How it works

```mermaid
flowchart LR
  subgraph browser["Your browser"]
    W["Website and wallet<br/>(guest key stays here)"]
  end
  Z["Zama relayer and coprocessor"]
  subgraph chain["BSC testnet, chain 97"]
    V["VigilVault + 4 libraries"]
    T["cTSLAB and cUSDCMock wrappers"]
    L["T-bill ledger (mock)"]
    M["Share buyer (mock)"]
    P["VenusPriceSource"]
    C["UsEquityCalendar"]
    B["PriceBoard"]
  end
  K["Keeper<br/>(public data only)"]
  R["Price writer"]
  X["Venus price on BNB Chain mainnet"]
  W -- "encrypted input, user decryption" --> Z
  W -- "open, deposit, borrow, repay, lend" --> V
  Z <--> V
  K -- "five tick steps" --> V
  V --> T
  V --> L
  V --> M
  V --> P
  V --> C
  P --> B
  R -- "reads" --> X
  R -- "posts the price" --> B
```

### What is encrypted, and who can decrypt it

| Data | Status | Who can read it |
|---|---|---|
| Shares, debt, savings, price anchor | Encrypted | The vault owner |
| Robot settings, robot action codes | Encrypted | The vault owner |
| Amount moved by your last call | Encrypted | That account |
| A lender's balance | Encrypted | That lender |
| Interest rate applying now | Encrypted | A borrower or lender, once their account is touched. Anyone can become one with an empty vault |
| Total debt, total supplied, share of the pool in use | Encrypted | Nobody |
| Reserve fund, keeper fund, pool savings | Encrypted | Nobody, the admin included |
| Whether a keeper was paid | Encrypted | That keeper |
| Rate rules, limits, price, market session, keeper fee | Public | Everyone |
| Which addresses have a vault or lend; time, sender and function of every call | Public | Everyone |
| Wrap and unwrap amounts | Public | Everyone |

**What leaks:**

- **Wrap and unwrap amounts are public**, by the token standard. A wrap is an upper bound on a deposit, and a strong
  hint if the deposit follows at once.
- **Anyone can learn the current rate tier:** opening an empty vault is enough to be allowed to read the rate, and the
  tier shows whether use of the pool is up to 50%, 50% to 80%, or above 80%. Estimating the totals takes many visible,
  paid transactions.
- **A cut-short withdrawal reveals how much cash is free**, and so can a large borrow that moves nothing. A lender
  can find this out by withdrawing.
- **A keeper that was due a fee and got none learns that the keeper fund is nearly empty.**
- **Behaviour shows.** A repayment right after a price fall suggests the vault was close to a limit.
- **We depend on Zama's coprocessor, key management and relayer**, which we have not audited. The relayer's operator
  can see which address asks for which encrypted value, and when, with the usual network data. By Zama's design it
  does not see the values; we have not checked that. A stolen wallet key reads everything that wallet may read.

### Where the truth is

The chain holds all positions and money. The website and the keeper can be restarted or replaced: the vault keeps the
progress of a robot run. The keeper's state file, the price history database and the cached Zama key files are caches.
The vault reads none of them.

**The server never holds a user's key.** A guest key is made in the browser and kept in that browser's storage
([`web/src/lib/guest/client.ts`](web/src/lib/guest/client.ts)). The website's server is sent the address only. The
server's keys are its own: faucet, keeper and price writer.

### Contracts

| Contract | Job |
|---|---|
| `VigilVault` + `PositionLib`, `LendingLib`, `TickPlanLib`, `TickSettleLib` | Vaults, the pool, the robot's steps. Libraries because of the contract size limit |
| `ConfidentialTSLAB` | Makes TSLAB private (an ERC-7984 wrapper) |
| `VenusPriceSource` | The price, with guards |
| `PriceBoard` | The testnet price our writer posts |
| `UsEquityCalendar` | New York session, holidays, daylight saving, for 2026 and 2027 |
| `TBillLedger` 🧪, `DemoMarketMaker` 🧪 | Savings interest, and the buyer of sold shares |

No proxy; nothing is upgradeable. The admin can pause new loans and deposits and nothing else. Repaying, withdrawing
and ticks are never paused.

**Interest.** The pool's use picks 5%, 7% or 12% for borrowers without revealing it; lenders get 3.25%, 4.5% or 7%.
Borrower interest splits 85% lenders, 10% reserve, 5% keeper ([`docs/rates.md`](docs/rates.md)).

### While the US market is closed

- A new loan, or taking shares out with a loan open, is capped at 30% of value, at the **lower** of the closing price
  and the price now. Shares cannot be sold until the market reopens.
- In the last hour before a close (four hours before a long one) the cap is 30% at the price now.
- The closing price is the last price the vault read in the last 30 minutes of a session, not the exchange's official
  close. If it was not recorded, new loans wait until the market opens. Paying back works.
- The robot sells nothing while closed. It can still repay from savings.
- A price gap of more than 70% before the open could still cause a loss that the reserve may not fully cover.

### The keeper

Anyone may run a keeper, and several can run at once. One robot run ("tick") is five transactions, because one does
not fit Zama's limit on FHE work per transaction ([`docs/gates.md`](docs/gates.md), G4).

A tick adds interest. When health is under the defend line (or the weekend line), it works in three steps:

1. **Repay from savings**, also while the market is closed.
2. **Sell at most 5%** of the shares, once per cooldown (30 minutes; 2 minutes on this demo deployment).
3. **Sell what is needed** if health is below 105% and the price is not possibly stale.

Sales happen only while the market is open and the price is confirmed. The buyer pays the price minus 0.5%. There is
no liquidation penalty. On a rise, a tick moves part of the gain into savings. If a vault has no shares and no savings
left, the reserve covers what it can of the debt.

On testnet the keeper decides from **public data only**: it checks a vault that borrowed when the price crosses that
vault's public "safe price", when a capped sale or a gain lock may be due, when a change of settings forces it, or
after 3 days ([`keeper/README.md`](keeper/README.md)).

**What a keeper cannot do:**

- **Read a position.** It is never allowed on the values
  ([`test/vault/positions.test.ts`](test/vault/positions.test.ts), "lets the owner decrypt the position and nobody else").
- **Take your shares or money.** Borrow and withdraw act on the sender's own position. A tick moves value only between
  the vault, the ledger and the buyer, and pays the keeper a fee of 0.02 cUSDC, capped at 5 cUSDC per address and 50 in
  total per day ([`test/vault/tick.test.ts`](test/vault/tick.test.ts), "keeper pay").
- **Sell more than the rules allow.** The vault computes the amount
  ([`test/vault/phases.test.ts`](test/vault/phases.test.ts), "never sells more than planned").

What it **can** do: choose when to run a tick, and delay one by up to 120 seconds at a time.

### Price, and what happens when it is bad

The price writer reads the **Venus price on BNB Chain mainnet** from two public servers, which must agree within 0.5%,
and posts it to `PriceBoard`. It makes no price up. The board accepts one post per 10 minutes, at most 15% from the
last, and refuses to give out a price older than 90 minutes. **There is no second price source.**

| State of the price | What the contracts do |
|---|---|
| Older than 90 minutes, or no price | New loans are refused. No sale. A tick only adds interest. Repay and deposit work; only a vault without debt can withdraw |
| Jumped more than 15%, not yet confirmed (10 minutes) | No new loans, no sale, no gain lock. A tick can still repay from savings |
| Unchanged for too long in open hours | A flag blocks new loans and withdrawals with debt, stops the gain lock and caps emergency sales. It is off on testnet, where the 90-minute age limit applies instead. Its mainnet value is a guess, not measured |

**The price writer is trusted.** A stolen writer key could move the price by 15% every 10 minutes, compounding (about
2.3 times, or down to 38%, in an hour), enough to lend on a false price or to have shares sold. The owner can replace
the writer or pause; neither undoes what was done (D38 in [`docs/decisions.md`](docs/decisions.md)).

### Guest wallet

"Launch the app" asks how to start. "Try as guest" makes a testnet wallet in the browser. The server sends it 0.006 tBNB and 10 test TSLAB 🧪, with limits
per address, per network and per day.
"Connect wallet" uses the wallet in the visitor's browser instead. That wallet needs its own test BNB
([faucets](https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/)); test shares and test dollars come from
buttons on the Borrow and Lend pages.

### Zama and BNB components

- **Zama:** FHEVM Solidity library 0.14.9, OpenZeppelin confidential contracts 0.5.3 (ERC-7984), the cUSDCMock wrapper
  🧪, the relayer (encrypted inputs and user decryption) through `@zama-fhe/sdk` 3.10.0 in the browser and
  `@fhevm/sdk` 0.14.9 in scripts.
- **BNB Chain:** BSC testnet (chain 97), the Venus price oracle on mainnet, Venus's test TSLAB and its faucet 🧪.

## 5. What the app does

| Page | What you can do |
|---|---|
| Front page | See who can read what, how Vigil compares, and start as a guest or with your own wallet |
| Borrow `/app` | Get test shares, make them private, set the robot (rise that triggers a save, share of the gain, caution), open a vault, lock shares, borrow, pay back, unlock, **Show my numbers**, price chart (needs a price history store) |
| Lend `/lend` | Get test dollars, put in, take back, read your rates, see where interest goes and what others can learn |
| Test the robot `/demo` | Change the test price, open or close the market, run the robot on your vault |
| History `/history` | What the robot did, readable only by you |
| Privacy `/privacy` | Let a stranger wallet try to read your vault; what can still be worked out |
| Replay `/simulate` | The rules on past prices, including periods where Vigil ends behind |
| Before real money `/mainnet` | What is missing before real money |

A guest wallet signs by itself. With your own wallet you are asked to switch to chain 97 and approve each step.

## 6. Addresses

Chain 97, deployed 2026-12-29 from block 151332666. All 50 settings were read back as expected
([`testnet-deploy-d38.json`](docs/evidence/testnet-deploy-d38.json)). 11 deployments, 7 contracts and 4 libraries. All
are **verified with an exact match** on BscScan testnet and Sourcify (checked 2026-12-31).

| Contract | Address (BscScan) | Sourcify |
|---|---|---|
| VigilVault | [`0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93`](https://testnet.bscscan.com/address/0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93#code) | [source](https://sourcify.dev/server/repo-ui/97/0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93) |
| UsEquityCalendar | [`0x622911053475471A298C1B8373dAfb3Cc1DCDb20`](https://testnet.bscscan.com/address/0x622911053475471A298C1B8373dAfb3Cc1DCDb20#code) | [source](https://sourcify.dev/server/repo-ui/97/0x622911053475471A298C1B8373dAfb3Cc1DCDb20) |
| PriceBoard | [`0x1deAE021da4b6E0fbB503D017A15Ac789f5F1FD1`](https://testnet.bscscan.com/address/0x1deAE021da4b6E0fbB503D017A15Ac789f5F1FD1#code) | [source](https://sourcify.dev/server/repo-ui/97/0x1deAE021da4b6E0fbB503D017A15Ac789f5F1FD1) |
| VenusPriceSource | [`0x78ece5bf5847e473E67c1eff561F1E4fEf200762`](https://testnet.bscscan.com/address/0x78ece5bf5847e473E67c1eff561F1E4fEf200762#code) | [source](https://sourcify.dev/server/repo-ui/97/0x78ece5bf5847e473E67c1eff561F1E4fEf200762) |
| ConfidentialTSLAB | [`0xFea4fe379aE40d4aa27989026881B5Bd90d06417`](https://testnet.bscscan.com/address/0xFea4fe379aE40d4aa27989026881B5Bd90d06417#code) | [source](https://sourcify.dev/server/repo-ui/97/0xFea4fe379aE40d4aa27989026881B5Bd90d06417) |
| TBillLedger 🧪 | [`0x7584722f43BB6c8Bec9398164F36e3488EaC287c`](https://testnet.bscscan.com/address/0x7584722f43BB6c8Bec9398164F36e3488EaC287c#code) | [source](https://sourcify.dev/server/repo-ui/97/0x7584722f43BB6c8Bec9398164F36e3488EaC287c) |
| DemoMarketMaker 🧪 | [`0x15f985079D194465f701BBc70F2959a7b887bC03`](https://testnet.bscscan.com/address/0x15f985079D194465f701BBc70F2959a7b887bC03#code) | [source](https://sourcify.dev/server/repo-ui/97/0x15f985079D194465f701BBc70F2959a7b887bC03) |
| PositionLib (library) | [`0xdf0D42Cc7662CcECb3509aA489E9757A88a1FE79`](https://testnet.bscscan.com/address/0xdf0D42Cc7662CcECb3509aA489E9757A88a1FE79#code) | [source](https://sourcify.dev/server/repo-ui/97/0xdf0D42Cc7662CcECb3509aA489E9757A88a1FE79) |
| LendingLib (library) | [`0xb6BcbE0da86E70fD6979ACdbDAD2a9A7e4D47A5A`](https://testnet.bscscan.com/address/0xb6BcbE0da86E70fD6979ACdbDAD2a9A7e4D47A5A#code) | [source](https://sourcify.dev/server/repo-ui/97/0xb6BcbE0da86E70fD6979ACdbDAD2a9A7e4D47A5A) |
| TickPlanLib (library) | [`0xf64DEE0f0b08c10e11c0a337F184754F9489E1Ce`](https://testnet.bscscan.com/address/0xf64DEE0f0b08c10e11c0a337F184754F9489E1Ce#code) | [source](https://sourcify.dev/server/repo-ui/97/0xf64DEE0f0b08c10e11c0a337F184754F9489E1Ce) |
| TickSettleLib (library) | [`0x2bd91fDc07d40F21745aaE116fed7650d826C2Ce`](https://testnet.bscscan.com/address/0x2bd91fDc07d40F21745aaE116fed7650d826C2Ce#code) | [source](https://sourcify.dev/server/repo-ui/97/0x2bd91fDc07d40F21745aaE116fed7650d826C2Ce) |

**Tokens that are not ours** 🧪: TSLAB (Venus's test token) `0x10d63B1203E5A0719AbbE927C8BFc87135b2F129`, "USD Coin
(Mock)" (USDCMock) `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`, and its confidential wrapper cUSDCMock
`0xbD875FBC6048461f703691793049Da082CeF9e78`.

| Account | Address | Power |
|---|---|---|
| Deployer and admin | `0x9b5208D4c5AEdd02698B2E29d1d6F09764a91ac8` | Pause new loans and deposits; replace the price writer |
| Keeper | `0x044152072aAEe0ed27C49776f830dac69f630C1f` | None beyond anyone's |
| Price writer | `0xf1e3F1e44aeDc52427d9Ba1BdE9C0CCEb67DC44A` | Post the testnet price |

The website and keeper read one file, [`web/src/lib/chain/deployment.json`](web/src/lib/chain/deployment.json).

**Retired.** The vault of 2026-12-27, before decision D38,
`0x71b973aFEBFD303A967649f917c0Ee0381258DEa`, used Venus's testnet oracle and lent nothing while the market was closed.
D38 redeployed with the price board and the closed-market rules. Its other addresses are in
[`testnet-deploy.json`](docs/evidence/testnet-deploy.json). Do not use it.

## 7. Proof

Each record below was passed **once**, on the date shown. "Mined, moved nothing" is how a refused request looks on
chain; the amounts come from the owner's own decryption, written in the record.

### A new guest, through the website (current vault, 2026-12-31, market closed)

1. Open a vault with encrypted choices:
   [openVault](https://testnet.bscscan.com/tx/0x7e5a78d22cf914d3bd6ead409acd50c6a43a585b1d3994febd6701955563ee04)
2. Lock shares:
   [deposit](https://testnet.bscscan.com/tx/0xc1ded39aa1bebf5123ebe2b7592259a5981f8a5c39f3b9c175992b090a96986c)
3. Borrow within 30%:
   [borrow](https://testnet.bscscan.com/tx/0x0bd634517b0548f6e3a7a06e7c89e8266a160cbb81b497c9a84adf93f97f62dc)
4. Ask for 1000 more, refused privately:
   [borrow](https://testnet.bscscan.com/tx/0xced8298c6e239223a40d92caa6a4ef43b7f06d4a36b166957e2da9a610723c60)
5. Force the market open and set a test price of 50%:
   [forceSession](https://testnet.bscscan.com/tx/0xf1385ef520a634c3272a49605143dafe0f59cd5d809d409dbc918f9165d507b8),
   [setPriceOverride](https://testnet.bscscan.com/tx/0x856f8754eef90b285ccc849e448ec77f63cf0cae88ad7176799c1f253464ac7a)
6. The robot sells part of the shares and records it:
   [tickSell](https://testnet.bscscan.com/tx/0xfd11052e1423a8649dba003961da09dac919d5e63a899541b6b273e7c09fd891),
   [tickFinish](https://testnet.bscscan.com/tx/0xd0354763db3540b27246193438320c4ef1874bd3643b6706fbb91c7f3b7f703b)
7. Lend and take back:
   [supply](https://testnet.bscscan.com/tx/0x32988f1ba2c706a0764dc0896d50570ac89148bcbee0693e05a9d64322c7c0e2),
   [withdrawSupply](https://testnet.bscscan.com/tx/0x92f7ce2004484d79dbf53c1073456e1e73436b76be078b8a5c48f678f899e469)

A stranger wallet asked to read the debt and Zama refused (off chain, so no hash).

### The robot and the loan rules (current vault)

The amounts, rules and every step are in the linked record. In the first three rows the robot acted at a test
price: the links are its own transactions of that run, then the switch that set the price.

| Shown | Result | Transaction | Record |
|---|---|---|---|
| Gain lock (test price 115%), 2026-12-30 | Shares sold into savings by the server keeper | [tickSell](https://testnet.bscscan.com/tx/0x4e0b08825743c8e3571a6e77fd0cb462c28238b9e93bb2f952053d3ac5676a5c), [tickFinish](https://testnet.bscscan.com/tx/0xf0d20d814a609c63a5fefbe06e19671b63589ba6dc2bac003ba30bf55af3db92); switch: [setPriceOverride](https://testnet.bscscan.com/tx/0xc73e37ea7435444c95ed48d2570775070bde25e07cdeda1de7c84d93153e4ae3) | [robot](docs/evidence/testnet-d38-robot.json) |
| Defend from savings (test price 82%) | Savings repaid debt; no sale was due, although the script expected one | [tickDefend](https://testnet.bscscan.com/tx/0x4acbf588c61213f85dbdc317aaa82bc5b0e18240ce7c11e2b67b8008de7c6bce), [tickFinish](https://testnet.bscscan.com/tx/0x0795993627d1598fede4f1035cc4f8b9983bc8be0b9be6e0bec1a1ff6762a877); switch: [setPriceOverride](https://testnet.bscscan.com/tx/0x80b43f1293f8a2e22c0d56f1766dc832592e59c4f25f69f54706ae8af83e357d) | [robot](docs/evidence/testnet-d38-robot.json) |
| Defend by sale (test price 80%, no savings) | One sale of at most 5%, no penalty | [tickSell](https://testnet.bscscan.com/tx/0xfa9f5b01b1efbd34fa215a47c3681b311b9efbf089fc0850fd5ba59b2459d1a4), [tickFinish](https://testnet.bscscan.com/tx/0x630859aa4cf95ae4f98f8be00e360eea1b8ec9b04ed517aa9bdc690426fa8257); switch: [setPriceOverride](https://testnet.bscscan.com/tx/0x7d067eb938cc47ee2ac09f57dfdcb167a8e4172cb1000404c653ebeab959280c) | [robot](docs/evidence/testnet-d38-robot.json) |
| Loan while the market was open | 100 cUSDC borrowed | [borrow](https://testnet.bscscan.com/tx/0x77b85edb26ad92bef08c7b3dd0a9bbccb1ba72799bd7eb4ad588ad1360e5e5ff) | [loan](docs/evidence/testnet-d38-loan.json) |
| Loan while closed: the most under 30% | Paid; one unit more was refused | [borrow](https://testnet.bscscan.com/tx/0x38e3d4a8cfe998d06dbfbfeea8f5cda8b6c098a35ce7e30c2008e35f7b282ec7) | [closed loan](docs/evidence/testnet-d38-closed-loan.json) |
| Shares out while closed | Only what fits under 30% | [withdrawStock](https://testnet.bscscan.com/tx/0xd09dc1fd9e5fb1cd0adcb2c9e20793ee9e5ba86728a53187c2a399e292a280b4) | [closed withdraw](docs/evidence/testnet-d38-closed-withdraw.json) |
| Last hour before a close | A request for 31% moved nothing | [borrow](https://testnet.bscscan.com/tx/0xb7e41903d326e29ba31014f69ab2039c4caa83b33455c34d1e728f59d35f4019) | [last hour](docs/evidence/testnet-d38-last-hour.json) |
| Test switches while closed (test price 50%) | A full robot run sold no share | [tickSell](https://testnet.bscscan.com/tx/0x9b431706a9849abd4aebd3f4e4bf402ad3963741841aeef121721480470f88c7) | [switches](docs/evidence/testnet-d38-switches-closed.json) |
| One press of a test switch | The server keeper checked the presser's vault, about 5 minutes later | [tickFinish](https://testnet.bscscan.com/tx/0xc2327ac1dd7fe63be1a9ec548f34e134598b2ac01826ac636a5848df1a2013b8) | [press](docs/evidence/testnet-d38-press.json) |

**24-hour keeper run** (2026-12-29 to 30, older keeper rule): 22 ticks, 117 transactions, no restart. **The daily gas
cap held back ordinary checks for the last two hours**
([record](docs/evidence/testnet-keeper-run-d38.json)). The server keeper has since moved to the "safe price" rule; the
press record above was made with it.

### Earlier vault (2026-12-27 to 29) and early checks

- [Evidence run](docs/evidence/testnet-run.json): one wallet deposited, borrowed, was refused, saw a gain saved, a
  repayment from savings, a 5% sale and an **emergency sale**, repaid, withdrew and lent. The first run stopped
  because a public node answered from a block behind.
  The emergency sale: [tickSell](https://testnet.bscscan.com/tx/0x5bc5ad4fbe66020fa5c3f019c7045e140fc559d6be97b476b85f601696bee9cc).
- [Safety checks](docs/evidence/testnet-safety.json): a pause refused borrow and supply while ticks, repayment and
  withdrawals worked.
- [Jump guard](docs/evidence/testnet-jump-guard.json), on a second throwaway deployment with a mock price: a 40% fall
  stopped borrowing and selling until confirmed 10 minutes later.
- [Early gates](docs/gates.md): the specified one-transaction robot run **failed** Zama's limit on FHE work, hence
  five steps; detecting a stale testnet price **failed**, hence the price board's age limit.
- Early keeper starts were broken or stopped ([runbook](docs/runbook.md)); they are not counted as evidence.
- An [internal review](docs/security-review.md) found that a repayment at the share cap lost lenders' money (F-1).
  It was fixed before the deployment.

### Replay on past prices

Daily TSLA closes, 100 shares, debt of 30% of the share value on both sides, 7% borrow interest. The typical loan is
liquidated above 70% with a 10% penalty. Figures are final equity as a share of starting equity. This is a plaintext
model of the rules, not the contracts; method and every row in [`sim/README.md`](sim/README.md).

| Period (TSLA close) | Vigil | Typical loan | Difference |
|---|---|---|---|
| 2022 crash, $409.97 to $108.10 | 8.9% | 1.9% | Vigil ahead by $1,994 |
| **Crash and recovery, $479.86 to $221.86 to $449.72** | 74.9% | 87.8% | **Vigil behind by $4,343** |
| **2023 rally, $108.10 to $293.34** | 312.9% | 343.2% | **Vigil behind by $2,287** |

**Vigil does not protect against the price falling.** In 2022 it keeps about a tenth of the starting equity; what it
avoids is the penalty and the forced seizure. It does worse when the price rises (it sold some shares on the way up)
and when a fall stops short of liquidating the other loan and then recovers (Vigil had already sold). Much of the
difference comes from repaying early, which a careful borrower could also do by hand. Price data: the DoltHub database
`post-no-preference/stocks`, CC BY-SA 4.0 ([`sim/data/README.md`](sim/data/README.md)).

## 8. Mocks and fallbacks

| 🧪 | What it is here |
|---|---|
| Shares | Venus's test TSLAB, wrapped as cTSLAB. No value |
| Dollars | "USD Coin (Mock)" and its cUSDCMock wrapper. No value |
| T-bill ledger | `TBillLedger`, standing in for short-term US government bonds, 3.5% a year |
| Share buyer | `DemoMarketMaker` buys at the oracle price minus 0.5% |
| Price switches | Public buttons that move the price (50% to 150%) or force the market open or closed for 1 hour. A deployment with `demoMode = false` has none |
| Guest faucet | The website's server gives test coins and shares. Without its key the site says it is off |
| Testnet price | Copied from the Venus price on BNB Chain mainnet by our own robot, its only writer |
| Preview adapter | Used only when the deployment file names no vault: everything stays in the browser tab. The committed file names the testnet vault |
| Local encryption | Tests use the fhevm cleartext mock: no real FHE |
| Website chain tests | The real vault and libraries; stock token, cUSDC wrapper and price oracle are test doubles |

**Tested in a browser:** on 2026-12-27, on the earlier vault, a pass in Edge with a stand-in wallet extension that
signs in Node ([`web/README.md`](web/README.md)); on 2026-12-31, on the current vault, one guest visit in headless
Chrome; on 2027-01-02, on the hosted site, one guest visit and a stand-in wallet that signs nothing (refusal and wrong
network) ([record](docs/evidence/testnet-d38-hosted-visit.json) of the guest visit). **Not tested:** a real wallet extension, the site across a market reopening or in the last hour
before a close, and the one-hour expiry of a switch on testnet.

## 9. How to run

**Versions:** Node 22.24.0 (`.nvmrc`; the root packages need 22.23.4 or later, below 23), solc 0.8.27, Hardhat 3.25.0,
Next.js 16.5.3. Our own work was on Windows 11 with WSL2; CI runs on Ubuntu 24.04. **macOS is untested.** On Windows,
install and run in the same system: `node_modules` installed in Windows does not work in WSL, and the reverse.

### The website, up to a first deposit

```sh
git clone https://github.com/DivaManik/Vigil
cd Vigil/web
npm ci
cp .env.example .env.local
# in .env.local, to switch the guest faucet on:
#   GUEST_FAUCET_KEY=   a testnet-only key holding a little tBNB (at least 0.007 per guest)
#   GUEST_IP_SALT=      any long random string
#   GUEST_LIMITS_IN_MEMORY=1
npm run build
npm start          # http://localhost:3000
```

Then **Launch the app** → **Try as guest** → **Get 10 test shares** if asked → **Make private** → open the vault → **Lock
shares**. Without a faucet key, choose **Connect wallet** and use your own wallet with some tBNB (not tested with a real extension). These are real
testnet transactions. The build of a fresh clone was checked on Windows on 2026-12-31.

### Tests

```sh
npm run setup               # root and web packages
npm test                    # contracts, simulation, keeper, website
npm run test:web:chain      # website against a local mock chain
npm run coverage
npm run lint
npm run slither             # needs Slither
npm run secrets             # needs gitleaks
node scripts/check-readme.ts   # this page's links and transactions (reads the chain)
```

More: [`web/README.md`](web/README.md), [`keeper/README.md`](keeper/README.md), [`docs/runbook.md`](docs/runbook.md).
None of these commands sends a transaction to a public network.

### Test results

[CI run on GitHub](https://github.com/DivaManik/Vigil/actions/runs/52897126378), 2026-12-31, commit `0dbab17`: all
steps passed.

| Suite | Result |
|---|---|
| Contracts and offline deployment tests | 412 passing, 1 skipped, 2 todo |
| Simulation | 142 passing |
| Keeper | 175 passing, and 20 on a local chain |
| Website | 182 passing |
| **Total of `npm test`** | **931 passing, 0 failing** |
| Website chain tests (not in `npm test`) | 18 passing |
| Coverage of the contracts | 98.72% of lines, 98.81% of statements |

**Skipped** is one Solidity test that needs a fork of BSC (`VIGIL_FORK=1`); the other fork tests are not run either.
**Todo** are two tests that state the safe behaviour and still fail, for findings we accepted and disclose (F-3, the
rate tier; F-4, a rounding shortfall). The run page shows them as red notes; they do not fail it. Encryption is the
cleartext mock and the chain is local. Slither's High and Medium findings are each explained in
[`docs/slither.md`](docs/slither.md).

## 10. What is new

- A borrower's collateral, debt and liquidation point are encrypted on BNB Smart Chain.
- A keeper protects a position it cannot read.
- A falling price is met in steps, from the owner's own savings first, with no liquidation penalty.
- Part of a gain is moved into savings while the market is open.
- A smaller loan limit, not a refusal, while the stock market is closed.
- A lending pool whose totals no account can decrypt (they can still be partly inferred, see section 11).

## 11. Limitations

**Privacy**

- Wrap and unwrap amounts are public.
- Anyone can learn the rate tier by opening an empty vault.
- Lenders and large borrowers can probe the pool's free cash.
- An unpaid keeper learns the keeper fund is nearly empty.
- Who acts, when and how is public, and can suggest a position's state.
- Zama's relayer operator sees who asks for what, and when. We rely on Zama's services without having audited them.
- Gas and FHE cost were not compared between outcomes, and nothing of this was measured on testnet.

**Scope**

- Testnet only, test money, one asset (TSLAB). Not audited, not licensed. Zama is not on BNB mainnet.
- Token and ledger addresses are fixed and trusted. The share issuer may freeze or restrict holdings (outside our
  contracts).

**Operation**

- **If the keeper stops, nothing is guarded** until one runs again. Owners can still repay, deposit and check their own
  loan.
- A daily gas cap (0.03 tBNB, plus 0.02 for test switches) can leave vaults unchecked for the rest of a UTC day.
- **One price writer, trusted**, and no second price source. See [the price section](#price-and-what-happens-when-it-is-bad).
- The price can be up to 90 minutes old, and a real move larger than 15% reaches the board in several steps.
- A real fall larger than the buffer at the next open can leave bad debt. The reserve starts at zero, and nobody can
  read its size.
- Lenders may wait to withdraw when the money is lent out: there is no queue and no forced repayment.
- The calendar covers 2026 and 2027 and does not know trading halts or unplanned closures.
- The keeper and price writer run on one small server with **no service guarantee**, and are set to stop at a date
  (the runbook asks for 23 January 2027, 12:00 UTC, or later). After the writer stops, the vault takes no new loans.

**FHE and chain**

- Zama limits the FHE work in one transaction (20,000,000 units, 5,000,000 in depth), so a robot run is five
  transactions and can be interrupted. A plan expires after 120 seconds or a 2% price move.
- The FHE cost actually used on testnet is not reported.
- Demo mode is on: anyone can move the price and the market hours, and a sale at a test price is real.

## 12. Repository, money rules, credits, licence

| Folder | What is in it |
|---|---|
| `contracts/`, `test/` | The contracts and their tests |
| `deploy/`, `scripts/` | Deployment, evidence runs, checks |
| `keeper/` | Keeper and price writer |
| `sim/` | Plaintext model and the replay |
| `web/` | Website |
| `docs/` | Specification, decisions, privacy, threats, evidence |
| `prototypes/` | Early gate prototypes |

**Money rules.** Amounts are whole numbers: test dollars in millionths, shares in millionths of a share, prices in US
cents. The contracts and the website's sums use integers; floating point appears only when a number is shown and in the
keeper's timing estimates. Interest a borrower owes rounds up; interest a lender gets rounds down.

**Credits** (details in [`web/ASSETS.md`](web/ASSETS.md)):

- Instrument Sans, © 2022 The Instrument Sans Project Authors, SIL Open Font License 1.1.
- [Concrete Wall 008](https://polyhaven.com/a/concrete_wall_008) by Charlotte Baglioni and Dario Barresi, and
  [Studio Small 08](https://polyhaven.com/a/studio_small_08) by Sergej Majboroda, both from Poly Haven, CC0.
- The Tesla mark from [Simple Icons](https://simpleicons.org/?q=tesla) (file CC0 1.0). It is a trademark of Tesla,
  Inc.; Vigil is not affiliated with or endorsed by Tesla.
- The 3D robot model was made for Vigil.
- Replay price data: DoltHub `post-no-preference/stocks`, CC BY-SA 4.0.

**Licence:** BSD-3-Clause-Clear ([`LICENSE`](LICENSE)). One early gate prototype contract is marked MIT. The price data
has its own licence, above.
