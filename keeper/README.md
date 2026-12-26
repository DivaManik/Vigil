# Vigil keeper

Ticks every vault, so that the guardian acts without its owner. Anyone can run it, and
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
| `DEPLOYMENT_FILE` | the file `deploy/testnet.ts` writes | `web/src/lib/chain/deployment.json` |
| `INTERVAL_SECONDS` | start to start | 300 |
| `LOG_RANGE` | most blocks in one log request; halved by itself when the RPC refuses it | 5000 |
| `LENDERS_PER_CYCLE` | lenders booked with `accrueLender` in each run | 5 |
| `STATUS_FILE` | where the status is written | `status.json` |

## One run

1. New vaults and lenders are read from `VaultOpened` and `Supplied`, with the last 20
   blocks looked at again. The list is kept in memory: a restart reads from `FROM_BLOCK`.
2. `ledger.accrue()`, if it has something to send.
3. Each vault: the five steps of `docs/vault-spec.md` section 4, from wherever it stands.
   An unfinished plan is continued, an expired one started again, and a sale waiting to
   be finished is finished before a fresh tick. With an unusable price only the accrual
   happens.
4. A few lenders, in turns.

One vault that fails does not hold up the others.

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
and `skipped` of the last run, `lastError` with `lastErrorAt`, and `stopped`. URLs are
removed from error messages. Alert when `lastRunFinishedAt` is older than two intervals,
and watch the gas balance of the keeper address.

A transaction that is not mined within 120 s is reported as an error; the next one queues
behind it.

## Tests

```
npm test            # logic, against an in-memory vault
npm run test:chain  # against test/contracts/StubVault.sol on a local chain
```

`test:chain` checks the calls and events the keeper uses against the artifacts of
`contracts/interfaces`, so run `npm run build` in the repository root first. The stub is
not the vault: the keeper has not run against the real one, nor on any network.
