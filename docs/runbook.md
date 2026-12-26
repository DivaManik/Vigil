# Runbook

**Status, 2026-12-26.** The keeper is built; the vault is being built and there are no
deploy scripts yet. Only commands whose script is in the repository are written out. Everything
else is marked **TO DO**.

## Commands that exist

| What | Command (repository root) | Note |
|---|---|---|
| Build contracts | `npm run build` | |
| Contract tests | `npm test` | |
| Price source and calendar tests (WSL) | `bash test/plain/run.sh` | needs the root `npm install` and Foundry |
| Plaintext model tests | `cd sim && node --test "test/*.test.ts"` | |
| Read-only mainnet check of price and calendar | `npm run build && node deploy/mainnet-dryrun.ts` | **overwrites** `docs/evidence/mainnet-dryrun.json` |

## Run the keeper

`keeper/` (see its README). It has run against a stub vault on a local chain only. The
keeper is permissionless, so anyone can run it; on mainnet there are at least two
independent operators.

```
cd keeper
KEEPER_PRIVATE_KEY=... RPC_URL=... VAULT_ADDRESS=... FROM_BLOCK=... node src/main.ts
```

Every 5 minutes it calls `accrue` on the ledger, runs the five tick steps for every vault
and `accrueLender` for lenders in turn. It keeps running when the fee is 0 (D28). Use a
testnet-only key from the environment, never committed.

## Pause

**TO DO: no vault, no script.** Pause stops only `borrow` and `supply`. Repayment,
withdrawals and ticks keep working, so pause does not stop a sale. Use it when a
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

After the testnet run, `docs/evidence/testnet-run.json` must hold the keeper fund
as an **estimate**, labelled "demo seed": seed (100 cUSDC) minus 0.02 times
completed paid runs, the 5% income ignored, with the assumed runs per day and the
expected run-out date (D28). **TO DO: deploy script.**
