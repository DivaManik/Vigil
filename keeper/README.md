# Vigil keeper

Two programs, each with its own key, daily cap and status file. Both run on testnet only.

- **The keeper** (`src/main.ts`) checks vaults, so that the guardian acts without its owner. Anyone can run it,
  and several can run at once. It reads public views and sends calls that carry no secret: it never decrypts
  anything and never calls the relayer.
- **The price writer** (`src/price-writer.ts`) copies the Venus price on BNB Chain mainnet to `PriceBoard` on
  testnet and has the price source record each session's closing price. See [Price writer](#price-writer).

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
| `DEPLOYMENT_FILE` | the file `deploy/testnet.ts` writes | `web/src/lib/chain/deployment.json` |
| `INTERVAL_SECONDS` | how often public data is read (no gas) | 60 |
| `SCHEDULE` | `safe`: the safe price per vault. `every`: a tick on every public change | `safe` |
| `ROUTINE_SECONDS` | `safe`: a vault that borrowed is checked at least this often, and lenders are booked | 259200 (3 days) |
| `HEARTBEAT_SECONDS` | `every` only: a vault with no public change is ticked this often | 21600 |
| `FOLLOW_UPS` | `every` only: ticks a cooldown apart after something that can start a sale | 15 |
| `FOLLOW_UPS_LONG_CLOSE` | `every` only: the same while the strict target applies | `FOLLOW_UPS` |
| `DAILY_CAP_TBNB` | most spent on gas in one UTC day, the test switches' checks apart | 0.03 |
| `DAILY_TEST_CAP_TBNB` | most spent in one UTC day on checks a test switch asked for | 0.02 |
| `TEST_KEEPS_TBNB` | a test switch's check is sent only while the wallet holds this much beside its cost | 0.03 |
| `LOW_BALANCE_TBNB` | below this balance the status file says `lowGas` | 0.01 |
| `LOG_FILE` | one JSON line per start, read, transaction and stop | `keeper-log.jsonl` |
| `KNOWN_VAULTS` | vault owners to tick even if the node no longer has the logs of their opening | empty |
| `STATE_FILE` | where the vaults and lenders found so far are kept | `keeper-state.json` |
| `LOG_RANGE` | most blocks in one log request; halved by itself when the RPC refuses it | 5000 |
| `LENDERS_PER_CYCLE` | lenders booked with `accrueLender` once a routine period | 5 |
| `STATUS_FILE` | where the status is written | `status.json` |

## One read

1. New vaults, lenders and owner actions are read from the vault's events, with the last 20
   blocks looked at again. The list is saved in
   `STATE_FILE`, so a restart reads on from where it was. Public BSC nodes throw old logs away: the keeper
   then reads from just inside what the node still has and says so. A vault opened before that block, and not
   yet saved, has to be named in `KNOWN_VAULTS`.
2. The price (`peek`), the session (`isOpen`, `inPreCloseWindow`, `strictTargetActive`) and each
   vault's phase are read.
3. Under `safe`, the price source's `read()` is sent when the jump guard or the stale check needs it: an
   unconfirmed price that moved over 1% or has waited 10 minutes, or a confirmed one that moved over 5% since
   the last read. Nobody else may be calling it.
4. Before the first due tick, `ledger.accrue()` if it has something to send.
5. Each due vault: the five steps of `docs/vault-spec.md` section 4, from wherever it stands.
   An unfinished plan is continued, an expired one started again, and a sale waiting to
   be finished is finished before a fresh tick. With an unusable price only the accrual
   happens.
6. Once a routine period, a few lenders, in turns.

One vault that fails does not hold up the others, and stays due.

## When a vault is checked (`SCHEDULE=safe`)

Only public data decides, by the same rule for every vault (`src/safe.ts`). No choice, balance or other private
value changes the timing.

Every successful borrow or stock withdrawal leaves a vault at or above its target health at that moment's price,
and the guardian does nothing above its guard. So each vault has a **safe price**: the highest price seen around
a borrow or withdrawal (the *anchor*, plus 1%), times 14/17 (a fall of about 17.6%), or times 19/20 while the
strict target of a long market close applies. It rises by 12% a year of the anchor's age, the highest borrower
rate, because interest lowers health. The anchor only rises: a refused borrow looks like a successful one in
public, and a deposit, repayment or finished check proves nothing about health.

The price at an owner's action is read from the chain at the action's own block, so it is known also when the
keeper started after it. Public nodes answer for about the last hour only; for an older action the keeper has the
prices it sampled itself, and if it was not running then, the vault has **no safe price**: it is checked, with all
follow-ups, at its first look and at each lower price.

**An owner's own run comes first.** A run that is under way is not touched for 5 minutes (2 in a real closing
window), and no run is started beside an owner who acted, or pressed a test switch, in the last 5 minutes, except
in a real closing window.

| Reason | When |
|---|---|
| `pending` | a plan is unfinished |
| `forced` | the owner changed choices after borrowing or withdrew savings; a demo switch, for the owner who pressed it; pause or unpause |
| `below` | the price is under the safe price and lower than at the last check |
| `follow-up` | still under it, and a capped sale may still be owed (counted from the worst health the public data allows; this check counts as the first) |
| `rise` | a profit lock may be possible: the price is 10% over the lowest it can be measured from, then every 2% higher |
| `routine` | no check for `ROUTINE_SECONDS` |

- A vault with no `Borrowed` event is not checked. It owes nothing, so it cannot be liquidated; **it also gets
  no profit lock**, which is accepted.
- A pre-close window or long close beginning, a sale becoming possible again, or the stale flag changing makes
  every vault under its safe price due again.

**Three savings on top of the safe price**, all from public data:

- **Nothing to do while nothing can be sold.** A sale's money goes to the debt, so a vault has savings only
  after a profit lock. A vault that no check could ever have locked for has none, and while the market is closed
  or the price unconfirmed its check would only add interest, so it is not sent. It is checked as soon as a sale
  is possible. One visible effect: its history gets no "waiting for the market" entry meanwhile.
- **Fewer follow-ups after a completed run.** Once a check and all its follow-ups are done, the vault is at or
  above its guard at that price, whichever of them sold. A further fall is counted from there, so a small one
  needs one check and no follow-up. A borrow, a stock withdrawal, a change of choices or a possible profit lock
  ends this. It assumes a planned sale succeeds: if the market maker could not pay, the older rule would have
  tried again more often.
- **Test switches.** While a test price or a forced session is on, only a vault whose owner acted in the last
  24 hours is judged on what the vault sees, and checked when the switch starts. The others are judged on the
  real price (the source's oracle) and the real session, and are checked only if those call for it; such a check
  still acts on whatever the switch shows. Their routine, forced and profit lock checks wait. Anyone can keep a
  switch on by pressing it every hour; that delays those three, never the check on a real fall. A vault checked
  under a switch is looked at afresh when it ends.
- After a change of choices the vault is checked at a higher safe price (guard over the lowest target), so it
  costs more.
- A vault whose history is not known (pruned logs, `KNOWN_VAULTS`, a break in the price samples around an
  action, an older state file) counts as under its safe price.
- Order, for the daily cap: forced checks first, then the highest safe price, so the most exposed. In the
  simulation serving the latest owners first instead missed slightly more (`sim/results/order.txt`). Every vault that is due and left out is named in `leftOut` of the status file.

`SCHEDULE=every` is the older rule (`src/schedule.ts`): a tick for every vault with stock on every change of
price, flags, session or owner action, follow-ups, and a heartbeat.

## Empty vaults and the daily cap

Under `every`, a vault with no `Deposited` event since it was opened holds no stock and is not ticked until its
first deposit; under `safe`, one with no `Borrowed` event is not. Both events are public and are emitted whatever
the amount.

The keeper adds up what its own mined transactions cost in a UTC day, kept in `STATE_FILE`. At three quarters of
`DAILY_CAP_TBNB` it stops starting ticks and lender bookings; the last quarter is only for ticks made while the
strict target applies and the market is open. A tick already started is finished. While the cap holds, nothing
else is watched until the next day, and vaults late in the list are the first to go without.

**The test switches have a budget of their own**, since anyone can press them. While a test price or a forced
session is on, a press is shown to the vault of **whoever sent it** (the sender of the `DemoOverride` transaction,
which is public); every other vault is judged on the real price and session, as for an owner who was away. If the
node does not say who sent it, every owner who was just active is shown it. A check of the presser's vault counts
against `DAILY_TEST_CAP_TBNB`, not against `DAILY_CAP_TBNB`, unless the real price alone is below that vault's safe
price; it is sent only while the wallet also holds `TEST_KEEPS_TBNB`. When it is not sent, the status file says
`testsPaused`; the owner can still run the check from the website. A sale or profit lock made at a test price is
a real one, so the presser's vault can need checks on the real budget after the switch ends.

## Several keepers

Every step is simulated first and can only be done once. A keeper that loses a race reads
the vault again and goes on from there, or leaves it if the tick is complete. Losing a
race in the same block still costs the gas of one reverted transaction. The fee goes to
whoever sends `tickFinish`.

## Price writer

```
cd keeper
PRICE_WRITER_PRIVATE_KEY=0x... node src/price-writer.ts
```

A separate process with a **separate key**: the address the board holds as `writer`. It refuses to start with
another key, and refuses chain 56.

It reads `getPrice(TSLAB)` of Venus's oracle on BNB Chain mainnet from two public servers, read-only and with no
key there. A price is used only when both answer, both are between $10 and $10,000, and they agree within 0.5%.
The oracle reverts on a stale price, and a revert counts as no answer. A server that answers 429 is left alone
for as long as it asks, or longer each time. **With no usable price nothing is posted: a price is never made
up.**

The board takes at most one post every 10 minutes and its price expires after 90; the writer reads both limits
from the board. It posts a 0.5% change as soon as the interval is over, with the price of that moment, and renews
an unchanged price every 40 minutes (four ninths of its life), so that one failed renewal leaves time for
another. A failed post is tried again at the next look. At most 100 posts a UTC day, keeping enough back for the
renewals. **A price further off than one step.** The board also refuses a post more than 15% from the one before, however
old that one is (`maxStepBps`, read from the board; the price source's jump guard has the same limit). The writer
then posts the furthest step both take, `old +/- old * 1500 / 10000`, and goes on every 10 minutes until the real
price is reached: a fall of 40% takes four posts over half an hour. It calls `read()` around each step, so that
the guard's reference follows and no step waits. Until then the vault sees an old price; the status file says
`catchingUp` with the real and the posted price. There is no other waiting rule: a wrong price that both servers
give moves the board by at most 15% each 10 minutes.

In the last 30 minutes of every real session, early closes included, it posts a fresh price as soon as the board
allows, then every change at the next allowed moment, and calls the price source's `read()` after each, and
every 2 minutes until the record is this session's and matches the board.

| Variable | Meaning | Default |
|---|---|---|
| `PRICE_WRITER_PRIVATE_KEY` | **testnet only**, from the environment | required |
| `RPC_URL` | testnet endpoint | from the deployment file |
| `BOARD_ADDRESS`, `PRICE_SOURCE_ADDRESS` | the board and the price source | `priceBoard`, `priceSource` of the deployment file |
| `MAINNET_RPC_URLS` | two or more https servers run by different parties | two public BNB Chain servers |
| `MAINNET_ORACLE`, `MAINNET_ASSET` | Venus oracle and TSLAB on mainnet | as in `contracts/config/bsc-mainnet.json` |
| `DEPLOYMENT_FILE` | | `web/src/lib/chain/deployment.json` |
| `WRITER_INTERVAL_SECONDS` | how often it reads | 60 |
| `WRITER_MAX_POSTS` | posts in one UTC day | 100 |
| `WRITER_DAILY_CAP_TBNB` | most gas spent in one UTC day | 0.003 |
| `WRITER_LOW_BALANCE_TBNB` | below this the status file says `lowGas` | 0.002 |
| `WRITER_STATUS_FILE`, `WRITER_STATE_FILE` | | `writer-status.json`, `writer-state.json` |
| `WRITER_HISTORY_FILE` | the price history database ([`price-history.md`](../docs/price-history.md)) | `price-history.db` beside the status file |
| `WRITER_STOCKS` | stocks stored beside TSLAB, never posted: `SYMBOL=address[:us]` | `NVDAB`, `SPCXB` |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | the chart series is sent there; off until both are set | none |
| `RUN_UNTIL` | the time it stops for good, such as `2027-01-23T12:00:00Z` | none (runs until stopped) |

`deploy/vigil-price-writer.service` runs it as a systemd user service (see the runbook); the service refuses to
start without `RUN_UNTIL`.

`writer-status.json` has `price` (mainnet), `postedPrice` (the board), `catchingUp`, `lastPostAt`, `postsToday`, `balanceTbnb`, `lowGas`, `spentTodayTbnb`,
`capReached`, `warning` (why nothing is posted), `closeMissed` (**the last session closed without a closing
price: loans are refused until the next open**), `lastError` and `stopped`. Alert on `lowGas`, `capReached`,
`warning` (also raised while catching up, and says so if that is in the closing window) and `closeMissed`, and when `lastRunAt` is older than a few intervals.

## Stopping and watching

`SIGINT` or `SIGTERM` lets the transaction in flight finish, starts no other step and
exits; a second signal exits at once. Stopping between any two steps is safe, because the
vault holds the progress.

**If the keeper stops,** no vault is guarded and no profit is locked until it, or another keeper, runs again.
Owners can still repay, deposit and check their own loan. On restart it reads the events it missed, with the
price at each while the node still has it (about an hour). After a stop of more than 10 minutes, a vault under its
safe price is also checked afresh.

**If the price writer stops,** the board's price is refused 90 minutes after its last post. From then on there is
no borrowing and no sale; ticks only add interest, repaying and depositing work, and only a vault without debt
can withdraw. If it was not running in the last 30 minutes of a session, loans are refused until the next open.
It posts again as soon as it restarts.

The keeper's status file has `lastRunAt`, `lastRunFinishedAt`, `positions`, `lenders`, `completed`
and `skipped` of the last read, `lastError` with `lastErrorAt`, and `stopped`. URLs are
removed from error messages. It also has `balanceTbnb`, `lowGas` (**the keeper is low on gas: top it up**),
`spentTodayTbnb`, `dailyCapTbnb`, `capReached` and `leftOut` (**vaults that are due and that nobody is checking**).
Alert on `lowGas`, on `capReached`, on `leftOut`, and when `lastRunFinishedAt` is older than two intervals,
and watch the gas balance of the keeper address.

A transaction that is not mined within 120 s is reported as an error; the next one queues
behind it.

## Simulation

```
node sim/run.ts          # 14 days: both schedules, six price scenarios, 3, 10 and 30 vaults
node sim/run.ts budget   # 2 January to 23 January 2027 12:00 UTC, three seeds, before and after the savings
node sim/run.ts savings  # the same period, each saving left out in turn
```

`sim/world.ts` is a model of the vault, the price, the calendar and owners, with cleartext numbers, that runs the
keeper's real cycle and the writer's real rule. It counts the minutes a vault that needed the guardian went
without a check after one read of the price. Results are in `sim/results/`; the runbook sums them up.

## Tests

```
npm test            # logic and simulation, against an in-memory vault and a model
npm run test:chain  # against stub contracts on a local chain, and the writer against the real price contracts
```

`test:chain` checks calls and events against the root artifacts, so run `npm run build` in the repository root
first. `deploy/test/keeper-events.test.ts` (from the root, local mock) runs the `every` rule against the real vault;
it does not run the `safe` rule.

On BSC testnet, against the real vault:

- **`every` rule:** the 24 hour run of 29 to 30 December 2026
  ([record](../docs/evidence/testnet-keeper-run-d38.json)), including the robot's checks at test prices
  ([record](../docs/evidence/testnet-d38-robot.json)).
- **`safe` rule:** one press of the test price with the market closed, after which the server's keeper ran a check
  ([record](../docs/evidence/testnet-d38-press.json)). Whether that check sold anything is encrypted and was not
  read.
- **Price writer:** its post was on the price board and a post from another wallet was refused in a simulated call
  ([record](../docs/evidence/testnet-d38-loan.json)).
