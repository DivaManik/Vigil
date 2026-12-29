# Runbook

**Status, 2026-12-27.** The vault, the keeper and the deployment scripts are written.
**Deployed to BSC testnet (chain 97) on 2026-12-27**, and the evidence run passed there.
Source is not verified, the keeper has not been run and the website is not hosted. Only
commands whose script is in the repository are written out. Everything else is marked **TO DO**.

## Commands that exist

| What | Command (repository root) | Note |
|---|---|---|
| Build contracts | `npm run build` | |
| Contract tests | `npm test` | |
| Price source and calendar tests (WSL) | `bash test/plain/run.sh` | needs the root `npm install` and Foundry |
| Plaintext model tests | `cd sim && node --test "test/*.test.ts"` | |
| Deploy to testnet | see "Deploy to testnet" | sends real testnet transactions |
| Check deployed code against the build | `node scripts/check-bytecode.ts` | reads only |
| Verify sources | `node scripts/verify.ts` | publishes source; not run yet |
| Evidence run (M-13) | `node scripts/evidence.ts` | sends real testnet transactions |
| Deployment tests on forks (WSL) | `VIGIL_FORK=1 npx hardhat test nodejs deploy/test/<name>.test.ts` | slow: every read is remote. No transaction leaves the machine |
| tBNB estimate from forks (WSL) | `VIGIL_FORK=1 npx hardhat run scripts/gas-estimate.ts` | writes `docs/evidence/gas-estimate.json` |
| Reprice the estimate after a keeper rule change | `node scripts/keeper-cost.ts` | uses the gas already measured; no network |
| Record the continuous keeper run | `node scripts/keeper-run.ts` | reads the keeper log only |
| Read-only mainnet check of price and calendar | `npm run build && node deploy/mainnet-dryrun.ts` | **overwrites** `docs/evidence/mainnet-dryrun.json` |

## Live checks before deployment

**Run on 2026-12-27, all passed** (`docs/gates.md`). `scripts/live-gates.ts` runs items 1 to 7 of "Check first on testnet"
(`docs/gates.md`) on chain 97, with throwaway prototype contracts, never the vault. Item 8
needs a hosted website and stays deferred.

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

What the forks showed and could not show:

| Part | On a fork |
|---|---|
| Versions, limits, allowlist switch, price | Shown, against the deployed contracts |
| Tick steps of the `TickD33` prototype within the HCU limits | Passed as chain 97, where Zama's deployed `HCULimit` runs. The live coprocessor computing the results is not shown |
| Relayer inputs, user and public decryption, unwrap | Only on the local mock. **Not shown** for the live relayer |
| `@zama-fhe/sdk` step | **Not shown**: the adapter has not run against any relayer from this script |

## Deploy to testnet

**Done on 2026-12-27.** Vault `0x71b973aFEBFD303A967649f917c0Ee0381258DEa`, block 150848249: 25 transactions, 0.0023 tBNB,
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
   `deploy/deployment.json` (vault, block, addresses, public RPC), which the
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

**Prepared, not run.** Publishing source needs the owner's approval. Then it is one command:

```
node scripts/verify.ts
```

It submits the ten contracts (six contracts and four libraries) to Sourcify, and to BscScan
testnet when `ETHERSCAN_API_KEY` is set in the environment or `.env` (one Etherscan API key
serves BscScan). It builds with the production profile itself; the contracts must be those
that were deployed. Check that first:

```
npx hardhat clean && npx hardhat build --build-profile production --no-tests
node scripts/check-bytecode.ts
```

On 2026-12-27 all ten matched. The submission has been tried only against a local stand-in
for the two explorers.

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

**What it does on testnet.** It reads public data every 60 s (`INTERVAL_SECONDS`), which
costs no gas, and ticks a vault only when:

- the price or one of its flags changed, or a market session started or ended, including
  the pre-close windows and a demo override;
- the vault's owner acted;
- a plan is unfinished;
- a capped sale may still be owed: after a price fall, a change of choices, a session change
  that raises the target or opens the market, or a keeper restart, up to 15 more ticks a
  cooldown apart;
- otherwise once every 6 hours (`HEARTBEAT_SECONDS`).

The rule uses public data only and is the same for every vault. A health change from
interest alone has no public event, so it waits for the heartbeat, at most 6 hours. Lenders
are booked once a heartbeat. "Check my loan now" on the website is separate and unchanged. The
keeper keeps running when the fee is 0 (D28). Use a testnet-only key from the environment,
never committed.

**The mainnet design** is a tick every 5 minutes, with the gas covered by the fee from the
keeper fund (0.02 cUSDC a run). Whether that fee covers the gas is not calibrated; see
[mainnet-plan.md](mainnet-plan.md) section 6.

## Keeper budget for the judging period

One check is one vault's tick, about **0.001 tBNB** (0.038967 tBNB for 39 ticks in the 24 hour run). That run's 13
checks a day per vault were: 1 at the start, 6 heartbeats (3 hours), the market open and its 3 follow-ups, the
pre-close window and the close.

Checks per vault a day, from the keeper's own schedule over a simulated week with an unchanged price, and the
average tBNB a day. "Long-close day" is the day before a weekend or holiday.

| Heartbeat, follow-ups | Week average (weekday, long-close day) | 3 vaults | 10 vaults | 30 vaults | What is lost against 3 h and 3 |
| --- | --- | --- | --- | --- | --- |
| 3 h, 15 (code default) | 21.6 (24, 39) | 0.065 | 0.22 | 0.65 | nothing |
| 3 h, 3 (the run) | 11.3 (12, 15) | 0.034 | 0.11 | 0.34 | at most 4 capped sales in a row, then one per heartbeat |
| 6 h, 3 | 7.3 (8, 11) | 0.022 | 0.073 | 0.22 | what is left of a sale waits up to 6 h; so does a change from interest alone |
| 12 h, 3 | 6.0 (7, 10) | 0.018 | 0.060 | 0.18 | the same, up to 12 h |
| 24 h, 3 | 5.0 (6, 9) | 0.015 | 0.050 | 0.15 | the same, up to 24 h |
| 24 h, 1 | 3.3 (4, 5) | 0.010 | 0.033 | 0.10 | at most 2 capped sales in a row |
| **24 h, 3, and 14 before a long close** | **6.6 (6, 20)** | **0.020** | **0.066** | **0.20** | on ordinary days as 24 h, 3; before a long close more sales than today |

A capped sale takes at most 5% of the stock and only happens between health 1.05 and the guard; below 1.05 the
sale is not capped, so one tick does it. Interest alone moves health by about 0.02% a day. A heartbeat in a
closed market sells nothing.

Never-deposited vaults are not ticked (no loss: they hold nothing), so "vaults" above means vaults with a deposit.

**Demo switches cost the most.** The price and session switches are public and anyone may press them, and every
change ticks every vault: one run through the demo steps can cost up to about 10 checks per vault (about 0.03 tBNB
for 3 vaults, 0.1 for 10). The daily cap bounds this.

**Recommended** for `keeper.env`:

```
HEARTBEAT_SECONDS=86400
FOLLOW_UPS=3
FOLLOW_UPS_LONG_CLOSE=14
DAILY_CAP_TBNB=0.06
```

It covers 3 vaults, including the long-close day (60 checks). Ordinary work stops at 45 checks a day. With 10 or
more vaults the cap, not the schedule, sets the spending, and some vaults go without: raise it only if the wallet
can bear it. The main wallet held 0.181 tBNB when this was written and each guest takes up to 0.006, so at 0.020 a
day three vaults last about 9 days with no guests and about 6 with 10 guests, demo switches not counted.

A running keeper picks these up only after a restart with the new `keeper/src` and settings.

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

## The keeper on a small Linux server

For a machine that stays on, `deploy/vigil-keeper.service` runs the keeper as a systemd **user** service of an
unprivileged account with lingering enabled. It opens no port, needs no root and no package install: Node 22.18
or newer, and these files under `~/vigil/`:

| Path | Contents |
|---|---|
| `app/` | `git archive` of `keeper/src`, `keeper/package.json`, `scripts/keeper-timed.mjs`, `scripts/run-window.mjs` and `deploy/deployment.json`, plus `node_modules` for `viem`, installed elsewhere from the lockfile |
| `keeper.env` (mode 600) | `KEEPER_PRIVATE_KEY`, `RUN_UNTIL`, `HEARTBEAT_SECONDS`, `FOLLOW_UPS`, `KNOWN_VAULTS`, `RUN_NOTE`, `LOG_FILE`, `STATUS_FILE`, `STATE_FILE` |
| `data/` | the log, the status file and the saved list of vaults |

`systemctl --user enable --now vigil-keeper` starts it. It is limited to 200 MB, a quarter of a core and a low
CPU weight. It restarts after a failure and after a server restart, and stops sending for good at `RUN_UNTIL`.
If the wallet cannot pay for a tick it sends nothing, logs `balance-low`, and goes on when it is topped up.
To remove it: `systemctl --user disable --now vigil-keeper`, delete `~/.config/systemd/user/vigil-keeper.service`
and `~/vigil`, then `systemctl --user daemon-reload`.

Never run two keepers with the same wallet: stop the other one first.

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
| `valid = false` | Venus reverts, or price out of range | Ticks add interest only; no sale; repay and deposit work; withdrawals only with no debt | Check the Venus oracle and feeds. We cannot force a price |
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
| Keeper is paid 0 | Daily limit reached, or keeper fund empty (cannot be read; use the estimate in `testnet-run.json`) | Testnet: `seedKeeperFund`. **TO DO: vault and script.** Ticks continue either way |
| Sales move nothing | Market maker's cUSDC (cannot be read by others) | Send or wrap cUSDC to the market maker. **TO DO: script** |
| Savings stop earning; lenders get 0 / 2.75 / 7% (D34) | `accruing()` on the ledger is false | Call `fund` on the ledger with more underlying. **TO DO: script** |
| Lender or borrower gets less than asked, or 0 | Pool cash, ledger share cap, or a limit | Wait for repayments; cash cannot be read by anyone |

## A tick is stuck

The steps are `tickAccrue`, `tickDefend`, `tickLockPlan`, `tickSell`, `tickFinish`. The
keeper continues an unfinished one by itself.
**TO DO: the vault is not finished.**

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
