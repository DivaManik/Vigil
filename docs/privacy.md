# Privacy: who can see what

**Status, 2026-12-27.** The vault is written (`contracts/VigilVault.sol` and
`contracts/vault/`) and this page was checked against the committed code. Its tests
run on a local FHE mock that keeps values in cleartext. The vault is deployed to BSC
testnet and one scripted run passed there
([`evidence/testnet-run.json`](evidence/testnet-run.json)), in which a second wallet
was refused decryption. That run does not test every row on this page, the source is
not verified on an explorer, and there is no audit. The design is in
[`vault-spec.md`](vault-spec.md) and [`decisions.md`](decisions.md).

## Claim

No pool number is ever published.

No admin and no other account may
decrypt total debt, total supplied, the reserve, the keeper fund or the pool's
savings shares (D23): the contract never gives any account permission on them.
Tested in `test/vault/phases.test.ts`, "shows the phase and plan times, and no pool
handle to anyone". This does not mean the pool numbers cannot be inferred: see
"What can be learned about the pool".

## Table

| Data | Status | Who can read it |
|---|---|---|
| Shares, debt, savings, price anchor | encrypted | the vault owner |
| Robot settings (trigger, share, caution) | encrypted | the vault owner |
| Robot action codes (last 288 runs), time of the last sale | encrypted | the vault owner |
| Amount moved by the account's last call | encrypted | that account |
| Plan of a running tick (sale and lock size) | encrypted | the vault only |
| A lender's balance | encrypted | that lender |
| Total debt, total supplied, share of the pool in use | encrypted | nobody |
| Reserve fund, keeper fund, pool savings shares | encrypted | nobody |
| Rate applying now | encrypted | a borrower or lender, once their account is touched; anyone can become one |
| Rate rules, limits, constants | public | everyone |
| Which addresses have a vault or lend | public | everyone |
| Whether the savings yield is paused | public | everyone |
| Time, sender and function of every call; tick phase and run count | public | everyone |
| Price, market session, savings index | public | everyone |
| Keeper fee (flat 0.02 cUSDC) and daily run counters | public | everyone |
| Whether a keeper was actually paid | encrypted | that keeper |
| Wrap and unwrap amounts | public | everyone |

A permission to decrypt one value stays with that value. An account keeps the
ability to read a rate it was once given, not later ones. Another account cannot
decrypt a position, and neither can the admin (`test/vault/positions.test.ts`, "lets
the owner decrypt the position and nobody else"). Events carry addresses and times,
never amounts.

## Wrap and unwrap amounts

Turning TSLAB into cTSLAB, or dollars into their confidential wrapper, is an
ordinary token transfer: the amount is public. Unwrapping makes the burned amount
publicly decryptable, because the standard ERC-7984 wrapper needs it to release
the underlying token (`contracts/ConfidentialTSLAB.sol`). The vault never unwraps.

A wrap amount says what an address turned into confidential tokens, not what it
deposited. It is still a strong hint if the address wraps and deposits right away.
To give away less: wrap more than you plan to deposit, at another time.

## Tick phases

A tick runs as five transactions (accrue, defend, lock plan, sell, finish; D35). An observer sees which vault is ticked, when, by whom, the price and
flags the plan uses, and whether the plan finished or expired.

The contract keeps the rest hidden:

- every vault goes through the same calls, whether or not anything happens;
- moves of zero are still made (market sale, savings ledger, keeper fee);
- a phase may skip work only on public values;
- nothing reverts or returns early because of an encrypted value.

## Call traces and gas

`test/vault/phases.test.ts`, "the same calls, events and token calls whether or not
anything happens", runs a whole tick on a vault that needs no action and on one that
has to sell, and finds the same calls, events and token calls. It compares one price
and two debt levels.

The contracts do not branch on encrypted values, so gas should depend only on public
facts (price, flags, session, call order, run counters). **Gas and FHE cost were not
compared between outcomes, and nothing was measured on testnet.**

## Behaviour that shows through

Owner calls are visible. A repayment or deposit made right after a price fall
suggests the vault was close to a limit, whatever the amounts.

## What can be learned about the pool

Anyone can learn the current rate tier: opening an empty vault is enough to be allowed to read the rate, and the tier shows whether use of the pool is up to 50%, 50% to 80%, or above 80%. Estimating the totals takes many visible, paid transactions. (D36)

That permission costs one visible transaction and no money moves. A fix that asked for
a non-zero position would not help, because a dust amount would pass it, so this is
disclosed and not changed.

A lender whose withdrawal is cut short, or a borrower with enough collateral, can
also learn how much free cash the pool holds at that moment. This is because
`borrow` pays all or nothing and one of its limits is the free cash, and
`withdrawSupply` pays at most the free cash.

A keeper can decrypt what it received. A keeper that was entitled to a fee (a public
fact) and got 0 learns that the keeper fund holds less than 0.02 cUSDC, or that the
pool has no shares left to pay it from.

## What we depend on

Encryption and decryption rely on the Zama Protocol's services (coprocessor and
key management). We have not audited them. A stolen wallet key gives access to
everything that wallet may decrypt.
