# Runbook

**Status, 2027-01-02.** The vault in use, `0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93`, was deployed to BSC
testnet (chain 97) on 2026-12-29. The keeper and the price writer run as services on a small Linux server. The
source is verified on BscScan testnet and Sourcify; the website is hosted at <https://vigil-testnet.vercel.app>. Sections dated 2026-12-27 or 2026-12-28 describe the **earlier vault**
`0x71b973aFEBFD303A967649f917c0Ee0381258DEa`. Only commands whose script is in the repository are written out.
Everything else is marked **TO DO**.

## Commands that exist

| What | Command (repository root) | Note |
|---|---|---|
| Build contracts | `npm run build` | |
| Contract tests | `npm test` | |
| Price source and calendar tests (WSL) | `bash test/plain/run.sh` | needs the root `npm install` and Foundry |
| Plaintext model tests | `cd sim && node --test "test/*.test.ts"` | |
| Deploy to testnet | see "Deploy to testnet" | sends real testnet transactions |
| Check deployed code against the build | `node scripts/check-bytecode.ts` | reads only |
| Verify sources | `node scripts/verify.ts` | publishes source; run on 2026-12-31 |
| Evidence run (M-13) | `node scripts/evidence.ts` | sends real testnet transactions |
| Deployment tests on forks (WSL) | `VIGIL_FORK=1 npx hardhat test nodejs deploy/test/<name>.test.ts` | slow: every read is remote. No transaction leaves the machine |
| tBNB estimate from forks (WSL) | `VIGIL_FORK=1 npx hardhat run scripts/gas-estimate.ts` | writes `docs/evidence/gas-estimate.json` |
| Reprice the estimate after a keeper rule change | `node scripts/keeper-cost.ts` | uses the gas already measured; no network |
| Record the continuous keeper run | `node scripts/keeper-run.ts` | reads the keeper log only |
| Read-only mainnet check of price and calendar | `npm run build && node deploy/mainnet-dryrun.ts` | **overwrites** `docs/evidence/mainnet-dryrun.json` |

## Live checks before deployment

**Run on 2026-12-27, all passed** (`docs/gates.md`). `scripts/live-gates.ts` runs items 1 to 7 of "Check first on testnet"
(`docs/gates.md`) on chain 97, with throwaway prototype contracts, never the vault. Item 8
needs a hosted website; it was tried once, on 2027-01-02.

```
npx hardhat build --no-tests
node scripts/live-gates.ts
```

It reads `DEPLOYER_PRIVATE_KEY` from `.env`, accepts only the wallet funded for it, and
prints the tBNB it expects to need first: about **0.006 tBNB** at 0.1 gwei (59 million gas),
and it starts a check only with twice that check's cost in the wallet. One faucet request of
0.3 tBNB is far more than enough. Checks run in order of value: chain facts, the tick
steps, the relayer, computed transfers, cUSDCMock, the two unwraps, the price.

Results go to `docs/evidence/live-gates.json` as each check ends, with hashes and gas. Run
it again after a stop: a check that passed or failed on chain is not repeated (delete its
entry to repeat it, and `deploy/state/live-gates.json` to send its transactions again).

What the forks showed and could not show (the rehearsal before the live run; on chain 97 the relayer input, the user
decryption and the same through `@zama-fhe/sdk` passed, `docs/gates.md`):

| Part | On a fork |
|---|---|
| Versions, limits, allowlist switch, price | Shown, against the deployed contracts |
| Tick steps of the `TickD33` prototype within the HCU limits | Passed as chain 97, where Zama's deployed `HCULimit` runs. The live coprocessor computing the results is not shown |
| Relayer inputs, user and public decryption, unwrap | Only on the local mock. **Not shown** for the live relayer |
| `@zama-fhe/sdk` step | **Not shown**: the adapter has not run against any relayer from this script |

## Deploy to testnet

**The vault in use** was deployed on 2026-12-29 from block 151332666; 50 settings were read back as expected. Every
transaction is in [`evidence/testnet-deploy-d38.json`](evidence/testnet-deploy-d38.json) and the addresses are in the
[README](../README.md#deployed-on-bsc-testnet). The table below is the earlier vault.

**Earlier vault, 2026-12-27.** Vault `0x71b973aFEBFD303A967649f917c0Ee0381258DEa`, block 150848249: 25 transactions, 0.0023 tBNB,
42 of 42 settings read back. Every transaction, its gas and the checks are in
`docs/evidence/testnet-deploy.json`. `deploy/testnet.ts` deploys to chain 97 and refuses every other chain.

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

To deploy again:

1. Make a **new, testnet-only** key and give it tBNB (see "tBNB needed").
2. Put it in `.env` at the repository root (git-ignored), never in a command line:
   ```
   DEPLOYER_PRIVATE_KEY=0x...
   ```
   `RPC_URL` is optional. The key is never printed.
3. Build with the profile the explorers will be given, then deploy:
   ```
   npx hardhat build --build-profile production --no-tests
   node deploy/testnet.ts
   ```
4. It ends with "N/N settings read back as expected". Only then does it write
   `web/src/lib/chain/deployment.json` (vault, block, addresses, public RPC), which the
   website and the keeper read. Commit that file.

**If it stops halfway, run it again.** Each transaction is signed and written to
`deploy/state/testnet.json` before it is sent, so a second run finds what was mined, sends
the same bytes again if they never arrived, and never sends a step twice. Keep that file.
To start a new deployment instead, move it and `deploy/state/story.json` away.

The order: calendar, price source, cTSLAB wrapper, ledger, market maker, the four vault
libraries, vault (its constructor opens its two token balances with zero wraps), the two
one-time `setVault` calls, then the mock money, then every setting is read back. The money
token is the official cUSDCMock. The deployer is the vault's owner and the demo operator.

### What it is filled with, and why

All of it is mock money with a public mint.

| Seed | Amount | Reason |
|---|---|---|
| Ledger yield | 700,000 mock USDC | below |
| Market maker's cash | 1,000,000 cUSDC | buys 2,500 shares at $400: 250 guests' whole TSLAB grant |
| Pool (lent by the deployer) | 200,000 cUSDC | 100 guests borrowing $2,000 each |
| Keeper fund, "demo seed" (D28) | 100 cUSDC | 5,000 paid runs |

**The ledger lasts far past 22 January 2027.** It pays for `capShares` = 10,000,000 savings
shares, far above what the demo can reach. Funding raises the index ceiling from 1.00 by
`funding / capShares`: 700,000 / 10,000,000 = 0.07, so the ceiling is 1.07. At 3.5% per
365 days the index reaches it after ln(1.07) / ln(1.035) = 0.06766 / 0.03440 = 1.967 years,
**about 718 days** from the deployment: to the end of 2028 if deployed in January 2027.

## Verify the sources

**Done on 2026-12-31** for the vault in use: all eleven contracts show an exact match on Sourcify and
"Source Code Verified, Exact Match" on BscScan testnet. No key and no web form was used: BscScan showed them
after the Sourcify submission. For a new deployment it is one command (publishing needs the owner's approval):

```
node scripts/verify.ts
```

It submits the eleven contracts (seven contracts and four libraries) to Sourcify, which is free and
needs no key. It also submits them to BscScan testnet when `ETHERSCAN_API_KEY` is set in the environment
or `.env`, but Etherscan's API covers BNB Smart Chain Testnet (97) on its **paid tier only**
([supported chains](https://docs.etherscan.io/supported-chains), read 2026-12-31). The free way to
BscScan is its web form, by hand, with a Standard JSON input file per contract. It builds with the production profile itself; the contracts must be those
that were deployed. Check that first:

```
npx hardhat clean && npx hardhat build --build-profile production --no-tests
node scripts/check-bytecode.ts
```

On 2026-12-31 all eleven matched, and the input of each deployment transaction equalled the local production build
plus the constructor arguments the script would submit. The script gave ten exact matches and, for `VigilVault`, a
plain match: it names the four libraries in the compiler settings, which changes the metadata hash. Submitting
the same input without that setting to Sourcify's API (`POST /v2/verify/97/<address>`) raised it to exact.

## Evidence run (M-13)

```
node scripts/evidence.ts
```

One wallet (the deployer) wraps, deposits, borrows, is refused, rides a price rise, two
falls, an emergency sale, lends and withdraws; a throwaway key is refused when it tries to
read the debt. It writes `docs/evidence/testnet-run.json` with a transaction link per step
and the values the wallet decrypted. A step that did not do what was expected is written
with `pass: false` and the script exits with an error. Run it **before** starting the
keeper, or the keeper ticks the same vault. If it stops halfway, run it again. It moves the
demo price and session, so anyone using the site at that moment sees it.

**Run on 2026-12-27: all 13 steps passed**, 45 transactions, 64.1 million gas, 0.0064 tBNB
(`docs/evidence/testnet-run.json`). It stopped once: the public RPC answered the read after
`tickAccrue` from a block behind, so the script saw no plan. The vault had advanced
correctly; the next run restarted the expired plan. The script and the keeper now read at a
block no older than their own last receipt.

| Tick step, on the deployed vault | Live gas |
| --- | ---: |
| tickAccrue | 1,267,141 |
| tickDefend | 2,199,379 |
| tickLockPlan | 1,214,821 |
| tickSell | 3,489,216 |
| tickFinish | 2,125,962 |
| One tick | 10,296,519 |

## Safety checks (M-14, M-15)

```
node scripts/safety-run.ts
```

Run it with the keeper stopped. It uses the position the evidence run left. It pauses the vault and
unpauses it, takes savings back, and ends both demo switches. It then deploys a second, throwaway Vigil
whose price source reads a **mock oracle**, because the Venus oracle behind the deployed one cannot be
moved. If it stops while the vault is paused, run it again: it continues and unpauses.

**Run on 2026-12-27 on chain 97: every step passed**, with no deviation from the documented behaviour.

On the deployed vault ([`testnet-safety.json`](evidence/testnet-safety.json)):

- While paused, a [borrow](https://testnet.bscscan.com/tx/0x435da303b527a33401fa0234b3d1ce7ac5673f9f85937bd40121bac5e8064b87) and a [supply](https://testnet.bscscan.com/tx/0x14b9f57508fd60886fef52f2b3eeef77288a001c25958bade4d040736d4f08bb) reverted with `ActionPaused`.
- While paused, a tick locked savings, and repay, collateral withdrawal, lender withdrawal and savings
  withdrawal each moved exactly what was asked.
- After unpausing, borrowing worked again. Asking for more savings than there were returned all of them.
- At the end the vault is not paused, the price multiplier is 100% and no session is forced.

On the throwaway deployment ([`testnet-jump-guard.json`](evidence/testnet-jump-guard.json)), after its oracle
fell 40% at once:

- The price read as valid but not confirmed. A [borrow](https://testnet.bscscan.com/tx/0x6019fbde63eb8a0076e07067155956732b6f692ebd9ffe4172542cfd17bce1e0) reverted with `PriceNotUsable`, a collateral
  withdrawal moved nothing, and a tick sold nothing (action 7, "not at target yet").
- After the 10 minute delay the price was confirmed, and the next tick sold 0.8741 of 2 cTSLAB to
  repay debt (action 5).

The two runs cost about 0.0076 tBNB together.

## tBNB needed

**Spent so far on the product:** 0.0087 tBNB (deployment 0.0023, evidence run 0.0064). The
wallet held 0.1359 tBNB after the run.

**Keeper, with the live tick gas** above, at 0.1 gwei (testnet asked 0.05 after the run).
The ledger and lender accrual gas in it is still from the mock.

| Price in market hours | One 24 h run, 1 vault | 20 days, 1 vault | 20 days, 5 vaults | 20 days, 20 vaults |
| --- | --- | --- | --- | --- |
| Unchanged | 0.021 | 0.41 | 2.0 | 7.9 |
| Moves every hour | 0.059 | 1.2 | 5.9 | 23 |
| Moves every 5 minutes | 0.19 | 3.8 | 19 | 76 |

The wallet covers one 24 hour run with one vault at 6 hour heartbeats in the first two
cases, not the third.

### The earlier fork estimate

From `scripts/gas-estimate.ts` (`docs/evidence/gas-estimate.json`), at the testnet gas
price it read, 0.1 gwei:

| Item | tBNB |
| --- | --- |
| Deployment and seeds | 0.0030 |
| Evidence run | 0.0146 |
| One guest grant (the journey itself costs 0.0015) | 0.006 |
| 100 guest grants | 0.6 |
| Guest grants at the limit of 50 a day for 20 days | 6 |
| Deployment and evidence run together | 0.018 |

**Keeper.** These are fork and mock figures for the event rule below, on the testnet vault
(demo mode, 2 minutes between capped sales). The tick counts come from running the keeper's
own schedule over a simulated week. How often the testnet price moves is not known.

| Price in market hours | Ticks per vault a day | One 24 h run, 1 vault | 20 days, 1 vault | 20 days, 5 vaults | 20 days, 20 vaults |
| --- | --- | --- | --- | --- | --- |
| Unchanged | 17.7 | 0.05 | 0.97 | 4.7 | 19 |
| Moves every hour | 52.7 | 0.14 | 2.8 | 14 | 56 |
| Moves every 5 minutes | 170.6 | 0.46 | 9.1 | 46 | 182 |

| Total with 5 open vaults and 100 guests, 20 days | Today's price | 3 times the price for our own transactions |
| --- | --- | --- |
| Price unchanged | 5.4 | 15 |
| Moves every hour | 15 | 43 |
| Moves every 5 minutes | 46 | 137 |

The faucet page shows 0.3 tBNB a request. A single 24 hour run with one vault fits one
request if the price moves about hourly or less. Keeping several guest vaults ticked for 20
days does not fit.

How sure this is:

- The tables above are fork and mock figures. Ticks and the guest journey were measured on
  the local mock only, which also does cleartext bookkeeping. Live, the tick prototype's
  five steps used 0.36 of their mock gas, so the real keeper cost is likely lower. That
  ratio was not measured on the vault itself. Scaled figures are in `docs/gates.md`.
- The gas price is what testnet asked when the gas was measured. It can change.
- The keeper cost grows with every open vault.
- The live checks measured the prototype only. Intervals are final only after the vault's
  own ticks are measured on testnet.

## Run the keeper

`keeper/` (see its README). It has run against a stub vault on a local chain, against
the real vault on the local FHEVM mock (`deploy/test/keeper-events.test.ts`) and on testnet. It is permissionless, so anyone can run it; on mainnet there are at least two
independent operators.

```
cd keeper
KEEPER_PRIVATE_KEY=... node src/main.ts
```

Vault, start block and RPC come from the deployment file; `VAULT_ADDRESS`, `FROM_BLOCK` and
`RPC_URL` overrule it.

**What it does on testnet.** It reads public data every 60 s (`INTERVAL_SECONDS`), which costs no gas, and by
default (`SCHEDULE=safe`) checks a vault only when its public safe price is crossed, a capped sale may still be
owed, a profit lock may be possible, a change of choices forces it, or 3 days have passed (`ROUTINE_SECONDS`).
Vaults that never borrowed are not checked; vaults that cannot hold savings are not checked while nothing can be
sold; and a test switch is checked only for owners active in the last day. The rule and its limits are in
[`keeper/README.md`](../keeper/README.md). The 24 hour run below used the older rule (`SCHEDULE=every`).

The keeper keeps running when the fee is 0 (D28). Use a testnet-only key from the environment, never committed.

**The mainnet design** is a tick every 5 minutes, with the gas covered by the fee from the
keeper fund (0.02 cUSDC a run). Whether that fee covers the gas is not calibrated; see
[mainnet-plan.md](mainnet-plan.md) section 6.

## Keeper and price writer until 23 January 2027

Both run since the deployment of 2026-12-29 and are set to stop at **23 January 2027 12:00 UTC**.
These are **simulated** figures (`keeper/sim`, `node sim/run.ts budget`,
[`budget.txt`](../keeper/sim/results/budget.txt)): keeper checks, lender booking and price posts at 0.1 gwei,
three seeds, the `safe` schedule. "Before" is the rule without the savings described in the keeper README.
About 0.19 tBNB was held on 29 December 2026.

| Vaults, use | Before, no cap | Now, no cap | Spent with a 0.03 cap | Vault-minutes unguarded under the cap, before and now |
| --- | --- | --- | --- | --- |
| 3, owners borrow once, calm | 0.03 | 0.02 | 0.02 | 0, 0 |
| 3, about an action a day each, calm | 0.17-0.77 | 0.06-0.24 | 0.06-0.24 | 0, 0 |
| 3, the same, price falls 40% | 2.05-2.97 | 0.32-0.47 | 0.24-0.31 | 780, 0 |
| 3, test switches 3 times a day | 2.36-2.56 | 0.26-0.64 | 0.21-0.34 | 159, 0 |
| 10, owners borrow once, calm | 0.06 | 0.05 | 0.05 | 0, 0 |
| 10, about an action a day each, calm | 0.71-1.12 | 0.24-0.35 | 0.23-0.28 | 0, 0 |
| 10, the same, price falls 40% | 5.84-6.38 | 0.89-0.98 | 0.28-0.30 | 2265, 470 |
| 10, test switches 3 times a day | 5.78-8.71 | 2.43-2.96 | 0.42-0.49 | 863, 542 |
| 30, owners borrow once, calm | 0.16 | 0.14 | 0.13 | 0, 0 |
| 30, about an action a day each, calm | 3.23-4.23 | 1.00-1.24 | 0.30-0.34 | 12, 7 |
| 30, the same, price falls 40% | 18.81-19.98 | 2.71-3.03 | 0.30-0.34 | 6322, 3063 |
| 30, test switches 3 times a day | 22.75-25.81 | 8.55-9.63 | 0.43-0.46 | 2326, 1413 |

Unguarded vault-minutes are the worst of the three seeds and count missed sales only, not late profit locks.
Without a cap no run missed a sale or an unexcused profit lock.

**What each saving is worth**, tBNB with no cap over the same period, one seed
([`savings.txt`](../keeper/sim/results/savings.txt)): the figure in brackets is what that saving alone removes
from the total with the other two in place.

| Vaults, use | None | All | No checks while nothing can be sold | Fewer follow-ups | Test switches |
| --- | --- | --- | --- | --- | --- |
| 3, calm | 0.17 | 0.06 | (0.06) | (0.06) | (0) |
| 3, falls 40% | 2.05 | 0.32 | (0.83) | (0.88) | (0) |
| 3, switches | 2.56 | 0.26 | (0.64) | (0.22) | (0.08) |
| 10, calm | 1.04 | 0.32 | (0.33) | (0.39) | (0) |
| 10, falls 40% | 6.16 | 0.93 | (2.31) | (2.86) | (0) |
| 10, switches | 5.78 | 2.52 | (0.54) | (1.53) | (1.07) |
| 30, calm | 4.23 | 1.24 | (1.47) | (1.52) | (0) |
| 30, falls 40% | 19.98 | 3.03 | (7.17) | (9.62) | (0) |
| 30, switches | 24.30 | 9.63 | (0.38) | (9.38) | (2.67) |

The order under the cap (forced first, then the highest safe price) saves no money. Compared over 40 cases with
serving the latest owner action first ([`order.txt`](../keeper/sim/results/order.txt), run before the price board
got its limits) it left slightly fewer vault-minutes unguarded in total (116,146 against 117,038) and was better
in 11 cases and worse in 11.

**Why a 40% fall was dear.** In a run before the price board got its limits, with 3 vaults one seed had 1,467 checks of which 3 sold anything. Most were
follow-ups counted from the worst case and checks while the market was closed. The savings bring the three
seeds from 1,467-2,046 checks to 264-360, with the same sales. What is left is mostly one check at each new low
and its follow-ups. **There is no safe public rule that drops those**: after any check a vault may be exactly at
its guard, so any lower price may need a sale, and whether a check sold is secret. Skipping small further falls
would save more and would leave vaults under their guard until the next step.

**What this means.** 0.19 tBNB covers 3, 10 or 30 vaults while their owners only borrow once, and 3 busy vaults in
a calm market in most seeds. It does not cover a fall, heavy switching, or 10 or 30 busy vaults.
The keeper's cap of 0.03 a day plus the writer's
0.003 allow up to about 0.71 tBNB over the period; holding that much means the caps never stop either for lack of
money, but the cap itself still leaves vaults unguarded with 10 or 30 vaults in a fall or under heavy use of the
switches. The writer's own share is small: at 0.1 gwei one post is about 0.0000055 tBNB.

**14 days, one seed**, tBNB, `safe` with no cap against the older rule (`node sim/run.ts`;
[`14-days.txt`](../keeper/sim/results/14-days.txt)):

| Price scenario | 3 vaults | 10 vaults | 30 vaults | Older rule, 3 / 10 / 30 |
| --- | --- | --- | --- | --- |
| Calm | 0.027 | 0.15 | 0.70 | 4.7 / 15.7 / 46.8 |
| Falling | 0.19 | 0.53 | 1.95 | 5.3 / 17.4 / 52.0 |
| Crashing | 0.35 | 0.83 | 2.95 | 4.9 / 16.3 / 48.8 |
| Rising | 0.091 | 0.30 | 1.38 | 4.1 / 13.6 / 40.5 |
| Long closes | 0.16 | 0.63 | 2.78 | 4.7 / 15.7 / 46.8 |
| Test switches | 0.080 | 1.10 | 6.65 | 5.4 / 18.8 / 57.4 |

Without a cap the `safe` rule missed no sale and no profit lock in any of these runs, nor, before the price board got
its limits, in 96 further runs of 6 vaults over 10 days with other seeds and jagged price paths. **With the 0.03 cap it did** in some: for example
585 vault-minutes of sales with 3 vaults in a crash, and 17,283 with 30.

**A day like 29 December 2026**: 2 vaults, an unchanged price, the keeper installed after the first loan and
restarted once, one check run by the owner (`node sim/run.ts today`,
[`today.txt`](../keeper/sim/results/today.txt)). The keeper then spent 0.0128 tBNB in its first 20 minutes, on
checks no vault needed: it had no price for the loan made before it started, and every owner action looked like a
rise. The tables above did not contain this case.

| 29 December, from 16:29 UTC | Before: checks, tBNB | Now: checks, tBNB |
| --- | --- | --- |
| to 16:50 | 12, 0.012 | 0, 0 |
| to midnight | 61, 0.065 (the cap stops at 0.03) | 0, 0 |

The keeper now also waits 5 minutes beside an owner who just acted; the tables above include that wait and the
price at each action.

**Accepted:** a vault that never borrowed gets no profit lock; a profit lock may come up to 2% of price late, or
wait for a test switch to end; interest alone, after a check at an unchanged price, waits for the routine check (in the simulation the shortfall
stays under 0.1% of the guard).

**Not proven.** The simulation is a model with cleartext numbers and no FHE. The gas of a check and of the ledger
accrual was measured on testnet; that of lender booking, `read()` and a post is estimated. The `safe` rule had
not run against the real vault or on testnet before 29 December 2026; it has since
([press record](evidence/testnet-d38-press.json)). The price writer was tested against the real
price contracts on a local chain before it was started on testnet that day. Its handling of 429 is
tested with a stand-in server only. Public nodes may drop old events. The safe price assumes the price at an
action was not more than 1% above both samples around it, and that a planned sale succeeds. How people will
actually use the vaults is a guess.

**Corrected on 29 December.** An earlier version of these figures had every simulated vault try its first loan on
a Saturday, when it is refused. Its "owners borrow once" rows (0.01) had no borrowers at all, and its other rows
had fewer than intended.

**Settings** for `keeper.env` (all defaults): `SCHEDULE=safe`, `ROUTINE_SECONDS=259200`, `DAILY_CAP_TBNB=0.03`,
`DAILY_TEST_CAP_TBNB=0.02`, `TEST_KEEPS_TBNB=0.03` (checks the test switches ask for; see the keeper README),
with a `RUN_UNTIL` of `2027-01-23T12:00:00Z` or later. For the writer: `PRICE_WRITER_PRIVATE_KEY` (its own key,
funded on its own), `WRITER_DAILY_CAP_TBNB=0.003`. Deployment takes the writer's **address** as
`PRICE_WRITER_ADDRESS`.

**Posting.** The board takes at most one post every 10 minutes and its price expires after 90; the writer reads
both from the contract, posts changes as the interval allows and renews every 40 minutes. A mainnet move
therefore reaches the vault up to about 11 minutes late. A post may be at most 15% from the one before, also after
an outage, so a larger move is followed in steps: a fall of 40% takes about half an hour, during which the vault
sees a higher price than the market's. `writer-status.json` says `catchingUp`, with `price` and `postedPrice`; in
the last 30 minutes of a session the warning says that the closing price being recorded is not the real one.

**Running the writer.** `node src/price-writer.ts` in `keeper/`; it does not read `.env`. On the server,
`deploy/vigil-price-writer.service` runs it as a second systemd **user** service beside the keeper's, from the
same `~/vigil/app` (which needs `keeper/src`, `keeper/package.json`, the deployment file and `node_modules`).
It reads `~/vigil/price-writer.env` (mode 600): `PRICE_WRITER_PRIVATE_KEY`, `RUN_UNTIL`, and
`WRITER_STATUS_FILE` and `WRITER_STATE_FILE` pointing into `~/vigil/data/`. It stops for good at `RUN_UNTIL`,
which it needs to start at all, and is otherwise restarted. Start it with
`systemctl --user enable --now vigil-price-writer`.

**What stops when one stops.**

| Stopped | Effect | Seen in |
| --- | --- | --- |
| Keeper, or its cap reached | No sale and no profit lock for the vaults left out. Owners can still repay, deposit and check their own loan | `status.json`: `lastRunFinishedAt`, `capReached`, `lowGas` |
| Writer, its source or its gas | After 90 minutes the board's price is refused: no borrowing, no sale, ticks add interest only; repay and deposit work | `writer-status.json`: `lastRunAt`, `warning`, `lowGas`, `capReached` |
| Writer in the last 30 minutes of a session | Loans are refused until the next open | `writer-status.json`: `closeMissed` |

## The continuous 24 hour run

Measured with the keeper on testnet, market closed: one vault's five phases use 9.0 to 10.3 million gas and the
ledger accrual 0.4 million, about 0.001 tBNB a vault at 0.1 gwei. Three vaults are about 0.0032 tBNB a round,
so the heartbeat was set to 3 hours to fit the 0.080 tBNB the keeper held, follow-ups included.

```
powershell -File scripts/keeper-day.ps1 -Detach -Heartbeat 10800 -KnownVaults <owner,owner>    # 24 h 15 min
node scripts/keeper-run.ts                                                                     # afterwards
```

`-Detach` registers the scheduled task `VigilKeeperRun`, which runs under `conhost.exe --headless`, so it has no
window. It restarts node 30 s after it dies. If the wrapper dies, the keeper stops itself and the task's
5-minute trigger starts both again. Restarts go into the same log under one run id, and the record counts them
and lists the silence before each. `Stop-ScheduledTask` and `Unregister-ScheduledTask` end it early.
`-Detach` fails if a task of that name is left from an earlier run: unregister it first.

The wrapper keeps Windows from idle sleep for as long as it runs, and no longer. It cannot stop a closed lid, a
chosen Sleep, a shutdown, signing out or an empty battery. It takes `KEEPER_PRIVATE_KEY` from `.env`.
`keeper/status.json`, `keeper/keeper-log.jsonl` and `keeper/keeper-run.out` show how it is doing.

The second command adds the run to `docs/evidence/testnet-run.json` (hours, interval, rule, restarts, gaps,
every transaction with its link, tBNB used, balances) and saves the log as `docs/evidence/keeper-run.jsonl`. It
writes nothing unless the run is on chain 97, at least 24 hours long and without a gap over 10 minutes.

**Broken attempts on 2026-12-27, not evidence.**

- 08:26 UTC: started with `Start-Process` from an agent's shell, stopped with that agent session at 08:32:39 in
  the middle of a tick. A second start at 08:58 was stopped by hand. Log:
  [`keeper-run-aborted-2026-12-27.jsonl`](evidence/keeper-run-aborted-2026-12-27.jsonl). The interrupted tick
  was finished by the next start.
- 09:01 UTC: started as a scheduled task with a hidden window. It ended between 09:08 and 09:10 with
  `STATUS_CONTROL_C_EXIT` (0xC000013A). Windows logged nothing that shows what sent it, so the cause is not
  known. Log: [`keeper-run-broken-2026-12-27.jsonl`](evidence/keeper-run-broken-2026-12-27.jsonl).

Earlier trial starts of that morning exposed two faults, fixed before these: the public node had thrown the old
logs away, and it sometimes refused a transaction because its queue was full.

**Laptop run, not continuous and not evidence.** 2026-12-27 12:06 UTC to 2026-12-28 00:46 UTC: 12.65 hours,
9 ticks, no failed send, 0.0086 tBNB. It has a hole from 17:11 to 23:58 UTC on 2026-12-27 because the laptop was
shut down; the task started the keeper again afterwards. It was stopped to move the keeper to a server, so
`keeper-run.ts` wrote nothing. Log: [`keeper-run-laptop-2026-12-27.jsonl`](evidence/keeper-run-laptop-2026-12-27.jsonl).

**The 24 hour run, on a small Linux server: 2026-12-28 00:47 UTC to 2026-12-29 01:01 UTC.** 24.24 hours in one
process, no restart, the longest gap between log entries 80 seconds. It stopped sending by itself at its set end
time. Record: `keeperRun` in [`testnet-run.json`](evidence/testnet-run.json); log:
[`keeper-run.jsonl`](evidence/keeper-run.jsonl). **`FOLLOW_UPS` was 3, not the default 15**, because of the
test-money budget. Heartbeat 3 hours, a read every 60 seconds.

| | |
|---|---|
| Ticks | 39 completed: 13 rounds of 3 vaults |
| Transactions | 217, all successful (39 of each of the 5 tick steps, 13 ledger accruals, 9 lender accruals) |
| Gas and cost | 388,614,496 gas, 0.038967 tBNB (sum over the receipts) |
| Balance | 0.056759 tBNB at the start, 0.037792 at the end, with 0.02 added in between |
| Low balance | never: no `balance-low` entry |

Rounds, by the time of their first transaction (UTC): the first after the start at 00:47; heartbeats at 03:48,
06:49, 09:50, 12:51, 17:40 and 00:01; the market open at 14:30 and 3 follow-ups at 14:33, 14:36 and 14:39; the
pre-close window at 20:00; the close at 21:00. The pre-close window and the close got one round each and no
follow-up, as the rule says for a daily close. The keeper saw no price change, so no tick was caused by a price.
Whether a tick sold stock is encrypted, and the log cannot show it.

**Top-ups.** The wallet got 0.005 tBNB from the deploy wallet before the start
([transaction](https://testnet.bscscan.com/tx/0x80e0a67b9d8e5d2263bf912f140048fbc8d482df7f01714b465110f058d8e973))
and 0.02 tBNB at 15:06 UTC during the run
([transaction](https://testnet.bscscan.com/tx/0x819b6af39f458dc22a16635f6994774ffa8c374b0050630e311f2c67b109e4be)),
when it was down to 0.0298. Nothing was restarted and no setting changed. Start plus 0.02 minus end equals the
sum over the receipts to the wei.

**Errors.** One poll, at 14:17:16 UTC: the event read and the reads for all 3 vaults failed with `fetch failed`
(4 errors). Nothing was sent and no tick was due. The next poll had no errors, and all 3 vaults were ticked at
14:30.

The website test uses the same vault contract, so these vaults are test positions of this project.

## The 24 hour run on the current vault

2026-12-29 17:10 to 2026-12-30 17:10 UTC, one process, no restart, longest gap 94 seconds, the rule of commit
`2eed2d7` ([record](evidence/testnet-keeper-run-d38.json), [log](evidence/keeper-run-d38.jsonl)). 22 ticks on 4
vaults, all on 30 December between 14:31 and 15:15 UTC and all after test switches or forced reasons. **It was not
full cover:** at 15:15:26 the daily cap of 0.03 tBNB, shared then with test switches, held back ordinary checks for
the rest of the run. Test switches have had their own budget since.

## The keeper on a small Linux server

For a machine that stays on, `deploy/vigil-keeper.service` runs the keeper as a systemd **user** service of an
unprivileged account with lingering enabled. It opens no port, needs no root and no package install: Node 22.18
or newer, and these files under `~/vigil/`:

| Path | Contents |
|---|---|
| `app/` | `git archive` of `keeper/src`, `keeper/package.json`, `scripts/keeper-timed.mjs`, `scripts/run-window.mjs` and `web/src/lib/chain/deployment.json`, plus `node_modules` for `viem`, installed elsewhere from the lockfile |
| `keeper.env` (mode 600) | `KEEPER_PRIVATE_KEY`, `RUN_UNTIL`, `HEARTBEAT_SECONDS`, `FOLLOW_UPS`, `KNOWN_VAULTS`, `RUN_NOTE`, `LOG_FILE`, `STATUS_FILE`, `STATE_FILE` |
| `data/` | the log, the status file and the saved list of vaults |

`systemctl --user enable --now vigil-keeper` starts it. It is limited to 200 MB, a quarter of a core and a low
CPU weight. It restarts after a failure and after a server restart, and stops sending for good at `RUN_UNTIL`.
If the wallet cannot pay for a tick it sends nothing, logs `balance-low`, and goes on when it is topped up.
To remove it: `systemctl --user disable --now vigil-keeper`, delete `~/.config/systemd/user/vigil-keeper.service`
and `~/vigil`, then `systemctl --user daemon-reload`.

Never run two keepers with the same wallet: stop the other one first.

**Putting both services on the server.** From the repository root, with the deployment record
`docs/evidence/testnet-deployment-d38.json` (or `DEPLOYMENT=<file>`) and `KEEPER_PRIVATE_KEY` and `PRICE_WRITER_PRIVATE_KEY` in `.env`:

```
node keeper/server/install.mjs check                             # builds and tries the bundle, no server
node keeper/server/install.mjs vigil@<host> <port> <key file>    # checks, sends, starts both
```

It refuses uncommitted code, a deployment file without the price board, a writer key that is not the board's
writer, an empty wallet, and a keeper key on the server that is another wallet. It sends `keeper/src`, the two
run scripts, the two units, the deployment file and `viem` with its dependencies; writes `keeper.env` (keeping
the key that is there) and `price-writer.env`, mode 600, through ssh's standard input, both with
`RUN_UNTIL=2027-01-23T12:00:00Z`; moves the old `app` and `data` aside under a dated name; starts the writer and
the keeper; and after 90 seconds prints their log, their status files and whether they are active. Nothing
outside the `vigil` account is touched.

**After a deployment, no loan is possible while the market is closed until the first session close has been
recorded.** The price source takes a closing price only from a `read()` in the last 30 minutes of a real session,
which the price writer sends. Start the writer before 20:30 UTC (19:30 UTC during US summer time) of a trading
day, earlier on an early close. If that window is missed, loans while closed stay refused until the close of the
next session has been recorded; `writer-status.json` shows `closeMissed`.

The price writer also keeps the mainnet prices each minute in `~/vigil/data/price-history.db` and needs no
setting for it; see [`price-history.md`](price-history.md). To replace the writer alone, copy `keeper/src` to
`~/vigil/app/keeper/src` and restart `vigil-price-writer`, never in the last 40 minutes of a session.

## Pause

Pause stops only `borrow` and `supply`. Repayment,
withdrawals and ticks keep working, so pause does not stop a sale (checked on testnet, see the safety
checks above). The owner calls `pause()` and `unpause()`; there is no script for an incident. Use it when a
price or contract fault would make new debt or new lender money unsafe. Unpause
when the cause is understood.

## Price is stuck or wrong

Read `peek()` on the price source. **TO DO: script.**

| Answer | Meaning | Effect | What to do |
|---|---|---|---|
| `valid = false` | The board's price is over 90 minutes old (testnet), Venus reverts, or price out of range | Ticks add interest only; no sale; repay and deposit work; withdrawals only with no debt | On testnet, read `writer-status.json` and restart or top up the price writer. On mainnet check the Venus oracle; we cannot force a price |
| `confirmed = false` | Jump over 15% | Only repayment from savings | Wait 10 minutes and keep the keeper running: the next read confirms |
| `possiblyStale = true` | Unchanged for too long in open hours | No borrow, lock, or withdrawal with debt; emergency sale capped at 5% | Compare with an outside quote. The limit is uncalibrated, so it may be a false alarm |

Testnet only: a demo override ends after 1 hour, or at once with `endScenario()`
on the price source and on the calendar (two contracts). **TO DO: script.**

If the calendar says closed on a trading day: no sales and no borrowing. Outside
2026 and 2027 this is expected.

## Funding is stuck

| Symptom | Check | Fix |
|---|---|---|
| Keeper transactions fail | tBNB of the keeper wallet | Top it up (faucet on testnet). **TO DO: balance alarm** |
| Keeper is paid 0 | Daily limit reached, or keeper fund empty (cannot be read; use the estimate in `testnet-run.json`) | Testnet: `seedKeeperFund`. **TO DO: script.** Ticks continue either way |
| Sales move nothing | Market maker's cUSDC (cannot be read by others) | Send or wrap cUSDC to the market maker. **TO DO: script** |
| Savings stop earning; lenders get 0 / 2.75 / 7% (D34) | `accruing()` on the ledger is false | Call `fund` on the ledger with more underlying. **TO DO: script** |
| Lender or borrower gets less than asked, or 0 | Pool cash, ledger share cap, or a limit | Wait for repayments; cash cannot be read by anyone |

## A tick is stuck

The steps are `tickAccrue`, `tickDefend`, `tickLockPlan`, `tickSell`, `tickFinish`. The
keeper continues an unfinished one by itself.

| Symptom | Cause | What to do |
|---|---|---|
| Next phase reverts as stale | More than 120 s, price moved over 200 bps, or flags or session changed | Normal. Call `tickAccrue` to start again. Nothing was sold |
| Plans keep expiring | Fast market, or phases sent too slowly | Send the phases back to back; check gas price and RPC. A demo override or forced session also expires plans |
| `tickAccrue` reverts | A fresh plan exists | Continue it with the next phase, or wait 120 s |
| A phase always fails | Possibly the FHE cost limit, or an outside contract | Record the transaction, stop retrying that vault, fix before going on. The other vaults are unaffected |
| `withdrawSavings` pays 0 during a tick | Layer 1 still owed (D27) | Run `tickDefend`, then withdraw |
| Calendar session wrong on a holiday or halt | Unplanned closures are not known to the contract | Pause borrowing; there is no way to force the mainnet session |

## After an incident

Write down the time, block, transaction hashes, price flags and what was done. Do
not ask users for decrypted balances in a public channel.

## Testnet record

`scripts/evidence.ts` writes the keeper fund into `docs/evidence/testnet-run.json` as an
**estimate**, labelled "demo seed": seed (100 cUSDC) minus 0.02 times the completed runs of
the evidence vault, the 5% income ignored, at 250 paid runs a day, with the expected run-out
date (D28). Runs the keeper makes later for other vaults are not counted there.
