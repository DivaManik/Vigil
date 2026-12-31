# Mainnet plan

**Status, 2026-12-31.** Nothing is deployed on mainnet. This is a plan, not a
commitment. BNB Smart Chain is chain 56.

## What exists today

A read-only dry run on a fork of BSC mainnet: our price source reads TSLAB from the
Venus ResilientOracle (script `deploy/mainnet-dryrun.ts`, addresses in
`contracts/config/bsc-mainnet.json`). It ran once with the market closed (Saturday
2026-12-26, `docs/evidence/mainnet-dryrun.json`), where the calendar also matched the
NYSE page for that moment, and once during market hours (Monday 2026-12-28,
`docs/evidence/mainnet-dryrun-open-market.json`). The second run did **not** check the
session against NYSE, because its page no longer lists 2026. Each run checks one
moment. No transaction was sent.

## 1. Zama on BNB mainnet

The Zama Protocol is live on BSC testnet; mainnet is planned for Q1 2027
([Zama, 2026-12-15](https://www.zama.org/post/zama-is-now-multichain-bringing-confidentiality-to-the-bnb-chain-ecosystem)).
We wait for it. Then: fill in Zama's mainnet addresses, repeat the gas and HCU
measurements, and set `demoMode = false`.

## 2. Audit

No audit has been done. Before real funds: an external audit of the vault, the
price source, the calendar and the sale path, plus static analysis, fuzz and
invariant tests. Findings are fixed or explained in writing.

## 3. Selling shares in batches

**Not built.** The demo sells to a mock market maker, where a real counterparty
would see each sale. On mainnet, sales would be collected over an epoch and their
sum settled in one trade.

**Trade-off (D30).** The total sold per batch would be visible; individual vaults
would not. Settling the sum needs a public decryption, which the demo design never
does, so "No pool number is ever published" would not cover that total. A batch
with very few sellers hides little: with one seller, the total is that vault's
sale. The batch design has to deal with this.

## 4. A real sale route

Candidates: a DEX such as PancakeSwap, or selling bStocks on the spot market. We
have not checked TSLAB liquidity on either. A real route needs a price limit,
handling of partial fills, and a plan for hours when the stock market is closed.

## 5. Real savings in place of the mock ledger

| Candidate | Note |
|---|---|
| USDT supplied to Venus | on-chain; adds Venus market risk and a public position of the vault |
| USYC | offered to non-US persons with checks, according to [Circle](https://www.circle.com/blog/circle-usyc-is-now-available-on-bnb-chain) (seen only as a search result) |
| USDY | for non-US individuals and institutions, further limits apply ([Ondo](https://ondo.finance/usdy)) |

A real savings product has a **variable yield**. The lender tiers must then follow
the yield actually earned, not a fixed 3.5%: the tiers of D8 and the paused tiers of
D34 are computed for the mock ledger's constant rate and for none. A yield that
falls below them makes the pool promise more than it earns, and a yield can also be
negative.

A pooled contract may not be an eligible holder of either fund token. Ask the
issuer first. The amount moved in and out of an outside product is public.

## 6. Keeper service

The plan is a permissionless keeper that anyone can run, with at least two
independent operators; an automation service is chosen after checking what is
available at launch (D31).

**Funding.** On mainnet the keeper fund is filled **only** by the 5% share of
borrower interest. There is no seed. At 0.02 cUSDC a run, one vault ticked every
5 minutes costs 5.76 cUSDC a day, and the share covers that only with about
$600,000 borrowed at 7% (D24). Below that, ticks run unpaid and someone, at first
us, pays the gas. Fee, interval and the fund's size need calibration, and a fee
should be compared with the real gas cost of a tick.

## 7. Calibration before launch

**Stale-price limit.** Today 2 hours of open market time, **uncalibrated**.
Calibration means: read the mainnet price every few minutes for several weeks,
record how long it normally stays unchanged in open sessions, and set the limit
comfortably above the longest normal gap (D6). The limit is a constructor
argument.

**Venus price validation.** With a pivot enabled, the ResilientOracle returns the
main price if it validates against the pivot; otherwise the fallback if it
validates against the pivot; otherwise the main price if it validates against the
fallback; otherwise it reverts
([Venus docs](https://docs-v4.venus.io/technical-reference/reference-oracle/resilient-oracle)).
"Validates" means `anchor / reported` is inside the lower and upper bounds
([BoundValidator source](https://github.com/VenusProtocol/oracle/blob/6779e6f80dcf7ed61433633d70b5ee443618b709/contracts/oracles/BoundValidator.sol),
not compared with the deployed bytecode). For TSLAB the
[Venus risk page](https://docs-v4.venus.io/risk/resilient-price-oracle) lists a main and
a pivot source, no fallback, and bounds 0.95 to 1.05. Pages read 2026-12-26. Check
them again before launch: governance can change them.

**Rate curve.** Borrow 5 / 7 / 12% and lender 3.25 / 4.5 / 7% are starting values.
Any new set must pass the solvency inequality and tests in [`rates.md`](rates.md),
with the yield the savings product actually pays.
Use demand data and the yield of the real savings product.

**Reserve.** The reserve is calibrated by **simulation**: many vaults, price gaps
at the open, halts, slow keepers and thin sale liquidity, giving the bad debt to
expect against a 10% share of interest. The current simulation covers one vault and
is not enough. Decide what capital covers the reserve while it is still small.

## 8. Open design question: auditing the reserve

Nobody can decrypt the reserve (D23), so nobody can show that it is large enough.
How to audit it without breaking the claim is **not solved**. Ideas, none chosen:

| Idea | Problem |
|---|---|
| Let an auditor decrypt it | breaks "nobody can decrypt" |
| Publish only "reserve is at least X% of debt" (yes or no) | publishes a fact about pool numbers; repeated answers leak |
| Audit the code and the simulation only | proves the rules, not the balance |

## 9. Admin, operations and legal

- No admin-changeable parameters; nothing to delay. The only admin power is the
  limited pause (`borrow` and `supply`), under Ownable2Step. The owner can give up
  the admin role (renounceOwnership); after that, pause can never be used again.
  This is refused while the vault is paused. No upgradeability (M-12, D37).
- There is no `PriceBoard` on mainnet: the price source reads Venus directly. Someone
  still has to call `read()` in the last 30 minutes of every session, or no loan is
  possible while closed (D38).
- The calendar ends after 2027 and then reports closed. Deploy a calendar with
  later years well before; the contracts are immutable, so this needs a migration
  path that does not exist yet.
- bStocks have issuer and region restrictions
  ([Binance FAQ](https://www.binance.com/en/support/faq/detail/f0c03cd6509a4085b4cce1636f16be38),
  seen only as a search result). Check whether a contract may hold and wrap TSLAB,
  and take legal advice on lending against it. Vigil is not a licensed product.
- Operations: [`runbook.md`](runbook.md), monitoring of price flags, ledger and
  market funding, and a keeper on more than one machine.

### Changing a rate or a limit

Nothing in a deployed vault can be changed, so recalibrating rates or limits on
mainnet means deploying a new vault, with its own ledger and funding. Users move
over voluntarily; nobody can move their positions for them. In the old vault
`repay`, `withdrawStock`, `withdrawSavings` and `withdrawSupply` are never paused,
and no admin call can block them. They keep their own rules: with debt, shares and
savings leave only at the target health and with a usable price; savings wait while
a tick still owes layer 1 (at most 120 seconds); a lender is paid at most the cash
in the pool. If a mainnet version ever adds changeable parameters, the 24 h
timelock of M-12 applies to them.
