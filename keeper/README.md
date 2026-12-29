# Vigil keeper

Ticks vaults when public data changes, so that the guardian acts without its owner. Anyone can run it, and
several can run at once. It reads public views and sends calls that carry no secret: it
never decrypts anything and never calls the relayer.

## Run

Node 22.18 or later. From the repository root after `npm ci`:

```
cd keeper
KEEPER_PRIVATE_KEY=0x... node src/main.ts
```

| Variable | Meaning | Default |
|---|---|---|
| `KEEPER_PRIVATE_KEY` | key that pays the gas; **testnet only**, from the environment, never in a file of this repository | required |
| `RPC_URL` | JSON-RPC endpoint | from the deployment file |
| `VAULT_ADDRESS` | the vault | from the deployment file |
| `FROM_BLOCK` | block the vault was deployed in; events are read from here | from the deployment file |
| `DEPLOYMENT_FILE` | the file `deploy/testnet.ts` writes | `deploy/deployment.json` |
| `INTERVAL_SECONDS` | how often public data is read (no gas) | 60 |
| `HEARTBEAT_SECONDS` | a vault with no public change is ticked this often | 21600 |
| `FOLLOW_UPS` | ticks a cooldown apart after something that can start a sale | 15 |
| `FOLLOW_UPS_LONG_CLOSE` | the same while the strict target applies (before a long market close) | `FOLLOW_UPS` |
| `DAILY_CAP_TBNB` | most spent on gas in one UTC day | 0.06 |
| `LOW_BALANCE_TBNB` | below this balance the status file says `lowGas` | 0.01 |
| `LOG_FILE` | one JSON line per start, read, transaction and stop | `keeper-log.jsonl` |
| `KNOWN_VAULTS` | vault owners to tick even if the node no longer has the logs of their opening | empty |
| `STATE_FILE` | where the vaults and lenders found so far are kept | `keeper-state.json` |
| `LOG_RANGE` | most blocks in one log request; halved by itself when the RPC refuses it | 5000 |
| `LENDERS_PER_CYCLE` | lenders booked with `accrueLender` once a heartbeat | 5 |
| `STATUS_FILE` | where the status is written | `status.json` |

## One read

1. New vaults, lenders and owner actions are read from the vault's events, with the last 20
   blocks looked at again. The list is saved in
   `STATE_FILE`, so a restart reads on from where it was. Public BSC nodes throw old logs away: the keeper
   then reads from just inside what the node still has and says so. A vault opened before that block, and not
   yet saved, has to be named in `KNOWN_VAULTS`.
2. The price (`peek`), the session (`isOpen`, `inPreCloseWindow`, `strictTargetActive`) and each
   vault's phase are read. A vault is due as listed below.
3. Before the first due tick, `ledger.accrue()` if it has something to send.
4. Each due vault: the five steps of `docs/vault-spec.md` section 4, from wherever it stands.
   An unfinished plan is continued, an expired one started again, and a sale waiting to
   be finished is finished before a fresh tick. With an unusable price only the accrual
   happens.
5. Once a heartbeat, a few lenders, in turns.

One vault that fails does not hold up the others, and stays due.

## When a vault is due

Only public data decides, by the same rule for every vault (`src/schedule.ts`):

| Reason | When |
|---|---|
| `new`, `opened` | first tick after the keeper started; a vault opened since |
| `price` | the price, or `valid`, `confirmed` or `possiblyStale`, changed |
| `session` | the market opened or closed, or a pre-close window or the strict target started or ended (demo overrides included) |
| `choices`, `owner` | the owner changed their choices, or made another call |
| `pending` | a plan is unfinished |
| `follow-up` | a capped sale may still be owed |
| `heartbeat` | nothing of the above for `HEARTBEAT_SECONDS` |

**Follow-ups.** Nobody can see whether a tick sold, and a capped sale takes at most 5% before
the cooldown (2 minutes in demo mode, else 30). So after a price fall, a change of choices, the
strict target starting, a sale becoming possible again (market open, price confirmed) or a
restart, the vault is ticked again a cooldown later, `FOLLOW_UPS` times. 14 is the most capped
sales a position can need. A new event during such a run adds a second chain rather than
moving the first, so there are at most two follow-ups in a cooldown.

A guard confirmation shows as `confirmed` turning true, and an expired plan as an unfinished
one, so neither waits for the heartbeat. A health change from interest alone does wait, at
most one heartbeat. These cases are tested against the real vault on the local mock in
`deploy/test/keeper-events.test.ts`.

The mainnet design is a tick every 5 minutes, with the gas covered by the fee from the keeper
fund; this event rule is what we run on testnet, where we pay the gas.

## Empty vaults and the daily cap

A vault with no `Deposited` event since it was opened holds no stock, so no savings and nothing to guard: it is
not ticked until its first deposit. The event is public and is emitted whatever the amount, so this reveals
nothing. A vault whose events may have a gap (pruned logs, `KNOWN_VAULTS`, an older state file) is ticked.

The keeper adds up what its own mined transactions cost in a UTC day, kept in `STATE_FILE`. At three quarters of
`DAILY_CAP_TBNB` it stops starting ticks and lender bookings; the last quarter is only for ticks made while the
strict target applies and the market is open. A tick already started is finished. While the cap holds, nothing
else is watched until the next day, and vaults late in the list are the first to go without.

## Several keepers

Every step is simulated first and can only be done once. A keeper that loses a race reads
the vault again and goes on from there, or leaves it if the tick is complete. Losing a
race in the same block still costs the gas of one reverted transaction. The fee goes to
whoever sends `tickFinish`.

## Stopping and watching

`SIGINT` or `SIGTERM` lets the transaction in flight finish, starts no other step and
exits; a second signal exits at once. Stopping between any two steps is safe, because the
vault holds the progress.

The status file has `lastRunAt`, `lastRunFinishedAt`, `positions`, `lenders`, `completed`
and `skipped` of the last read, `lastError` with `lastErrorAt`, and `stopped`. URLs are
removed from error messages. It also has `balanceTbnb`, `lowGas` (**the keeper is low on gas: top it up**),
`spentTodayTbnb`, `dailyCapTbnb` and `capReached`. Alert on `lowGas`, on `capReached`, and when `lastRunFinishedAt` is older than two intervals,
and watch the gas balance of the keeper address.

A transaction that is not mined within 120 s is reported as an error; the next one queues
behind it.

## Tests

```
npm test            # logic, against an in-memory vault
npm run test:chain  # against test/contracts/StubVault.sol on a local chain
```

`test:chain` checks the calls and events the keeper uses against the artifacts of
`contracts/interfaces`, so run `npm run build` in the repository root first. The real
vault is covered by `deploy/test/keeper-events.test.ts` (from the root, local mock). The keeper has
not run on any network.
