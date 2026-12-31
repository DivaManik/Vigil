# Security review

**This is an internal review, not an audit.** It was done by a member of the Vigil build team that did not write
the vault. No outside auditor has looked at this code.

## Scope

- `contracts/VigilVault.sol` and `contracts/vault/`, and how they use the ledger, the market maker, the price
  source and the calendar. The owner, lender and tick calls came first.
- Fixes are checked at commit `2b319bc`.
- **Added after that commit and not covered here:** loans while the market is closed or about to close (D38), and
  the testnet `PriceBoard` with its writer. A second internal review of those led to the fixes in commit `c68bc4e`;
  it is not written up in this repository.
- Method: reading the code against `docs/vault-spec.md` and `docs/decisions.md`, and tests on the local FHEVM
  cleartext mock. The mock does not run real encryption, so nothing here says anything about Zama's contracts,
  coprocessor or key management.

Not covered: the website, the keeper, the deployment and story scripts, any formal verification, and timing or
compute-cost side channels beyond reading the code for branches on encrypted values.

## Findings

Proofs are in `test/review/vault-review.test.ts`:

```sh
npx hardhat test test/review/vault-review.test.ts
```

Each test states the safe behaviour. A test that is marked `todo` still fails and shows the finding, and the run
still exits 0. Use `hardhat test` as written: in Hardhat 3.25, `hardhat test nodejs` prints the same summary but
exits 1, because it counts a failing `todo` test as a failure.

| # | Severity | Finding | Proof | State |
|---|---|---|---|---|
| F-1 | Medium | A repayment made while the share cap was full booked no pool shares, and lenders lost that money | test F-1 | Fixed in `2b319bc` |
| F-2 | Low | A stranger could take part of a small lender's interest by calling `accrueLender` often | test F-2 | Fixed in `2b319bc` |
| F-3 | Low | Any address can read the rate tier without moving money | test F-3 | Accepted and disclosed (D36) |
| F-4 | Info | A lender cannot take back the whole deposit at once when no interest has accrued yet: rounding keeps a few millionths | test F-4 | Accepted (D33 rounding) |
| F-5 | Info | The owner could renounce ownership while paused, leaving borrow and supply paused for ever | test F-5 | Fixed in `2b319bc` |

### F-1. Repayments at the share cap

The ledger lets the vault hold at most `capShares` shares. A repayment got `min(its shares, room left)`, so with
no room left the debt fell and the cash stayed in the vault with nobody able to withdraw it. Anyone could fill the
room with a supply and take it back afterwards. With mock money that is free.

Fix: a supply and a profit lock now leave room for today's total debt and a quarter more.

What stays: debt that grows by more than that quarter through interest can still find no room.

### F-2. Frequent interest booking

Interest was rounded down at every call and the fraction was dropped. In the test, 40 calls on a $900 lender left
them with about 45 millionths of interest, against 76 for a lender nobody called.

Fix: the fraction is carried to the next call. An address that never supplied is now left alone.

### F-3. The rate tier is public in practice

`openVault`, and a supply or withdrawal of 0, allow the caller to read the three current rates. Only gas is
spent. An allowance cannot depend on a hidden amount, and a minimum position would be passed with dust, so this
is disclosed in the README and `docs/privacy.md` and not changed.

### F-4. Rounding on the way into the pool

Pool shares are credited rounded down (up to about 6 millionths of the amount), while the lender's balance records
the full amount. In the test, the only lender supplies $10,000 and can take $9,999.98 back at once. The difference
stays in the vault as money booked to nobody, and yield earned later normally covers it. Someone who supplies and
withdraws repeatedly pushes a few millionths of each round trip out of what lenders can withdraw, at their own gas
cost.

### F-5. Renouncing while paused

Fix: `renounceOwnership` is refused while the vault is paused.

## Observations, not fixed

These come from reading the code; only the first has been run.

- **The demo keeper seed ignores the room kept for repayments.** On a demo deployment anyone can fill the share
  cap for good with `seedKeeperFund`. A run on the fixed code showed the lender still repaid, from the seed's
  cash, so the loss falls on the keeper fund. New supplies and profit locks stop. Mainnet has no seed call.
- **A full cap blocks newcomers.** Whoever fills the open room stops new supplies and profit locks until they
  leave. On testnet the money is free.
- **The deployment is trusted to connect the right contracts.** The vault does not check that the ledger and the
  market maker name it as their vault, or that the price source and calendar have the same demo setting as the
  vault. A demo price source behind a real vault would let anyone move the price. `deploy/testnet-core.ts` reads
  these settings back for testnet. A mainnet deployment script must do the same.
- **Demo switches act on everybody.** On a demo deployment anyone can move the price or force the market session
  for an hour, and so cause sales in other people's mock positions. The README describes the switches.

## Looked at, nothing found

- Transfer results: state follows what really moved, not what was asked for.
- `euint64` overflow: the products in the vault stay within the limits of `docs/vault-spec.md`.
- Share cap: no path mints shares past `capShares`.
- Reentrancy: the state-changing calls are guarded, and the tokens have no transfer hooks.
- Robot: phases cannot be run twice or restarted while fresh, a stale plan expires, the last phase does not
  expire, and owner calls do not cancel a sale.
- Privacy: branches, reverts and events depend only on public values; no amount is emitted.
- Encrypted inputs: an empty proof works only for a handle the sender is already allowed to use.
- Admin: the owner can pause borrow and supply, and hand over or give up ownership. Nothing else was found.
