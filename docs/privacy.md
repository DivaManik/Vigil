# Privacy: who can see what

**Status, 2026-12-26.** The vault contract is not written yet. This page describes
the design in [`vault-spec.md`](vault-spec.md) and [`decisions.md`](decisions.md).
Nothing here has been checked on a block explorer.

## Claim

No pool number is ever published or decrypted. No admin and no other account may
decrypt total debt, total supplied, the reserve, the keeper fund or the pool's
savings shares (D23). This does not mean the pool numbers cannot be inferred: see
"What a participant can probe".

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
| Rate applying now | encrypted | a borrower or lender, once their account is touched |
| Rate rules, limits, constants | public | everyone |
| Which addresses have a vault or lend | public | everyone |
| Time, sender and function of every call; tick phase and run count | public | everyone |
| Price, market session, savings index | public | everyone |
| Keeper fee (flat 0.02 cUSDC) and daily run counters | public | everyone |
| Wrap and unwrap amounts | public | everyone |

A permission to decrypt one value stays with that value. An account keeps the
ability to read a rate it was once given, not later ones.

## Wrap and unwrap amounts

Turning TSLAB into cTSLAB, or dollars into their confidential wrapper, is an
ordinary token transfer: the amount is public. Unwrapping makes the burned amount
publicly decryptable, because the standard ERC-7984 wrapper needs it to release
the underlying token (`contracts/ConfidentialTSLAB.sol`). The vault never unwraps.

A wrap amount says what an address turned into confidential tokens, not what it
deposited. It is still a strong hint if the address wraps and deposits right away.
To give away less: wrap more than you plan to deposit, at another time.

## Tick phases

A tick runs as several transactions (accrue, repay from savings, plan the profit
lock, settle). An observer sees which vault is ticked, when, by whom, the price and
flags the plan uses, and whether the plan finished or expired.

The design keeps the rest hidden:

- every vault goes through the same calls, whether or not anything happens;
- moves of zero are still made (market sale, savings ledger, keeper fee);
- a phase may skip work only on public values;
- nothing reverts or returns early because of an encrypted value.

## Gas side channels

The contracts must not branch on encrypted values, so gas should depend only on
public facts (price, flags, session, call order, run counters). **This is a design
rule, not a measurement.** The planned test compares the call trace, events and
token calls of a safe and an unsafe vault in every phase. Comparing gas used should
be part of the same test.

## Behaviour that shows through

Owner calls are visible. A repayment or deposit made right after a price fall
suggests the vault was close to a limit, whatever the amounts.

## What a participant can probe

A participant who moves enough of their own money can learn whether use of the pool
is above 50% or 80%, and with many probing transactions, estimate the totals. Each
probe is a visible, paid transaction (D11). A borrower or lender can read the rate
applied to them, and the rate tells the tier.

The design has a second, sharper probe:

- `borrow` pays all or nothing, and one of its limits is the pool's free cash;
- `withdrawSupply` pays at most the free cash.

Someone with enough collateral, or a large enough balance, can therefore find how
much cash is free by trying amounts and reading their own result.

## What we depend on

Encryption and decryption rely on the Zama Protocol's services (coprocessor and
key management). We have not audited them. A stolen wallet key gives access to
everything that wallet may decrypt.
