# Vault order of steps

For the `VigilVault` contract. Applies spec v3 sections 6.2 to 6.7 as changed by
`docs/decisions.md` (D1 to D19). `sim/src/vigil.ts` and `sim/src/pool.ts` compute
the same arithmetic in plaintext, for the equivalence test T-24.

Things that are **not decided** are marked **[C*n*]** and listed at the end. Where
a step needs an answer to be written at all, a proposed default is given and
labelled so. Confirm these before building on them.

## 1. Units and state

| Quantity | Type | Unit |
|---|---|---|
| `stock` | euint64 | cTSLAB units, 6 decimals (**check `decimals()`**) |
| money (`debt`, pool totals, lender balance) | euint64 | micro-USD (6 decimals) |
| `price` | uint64, public | US cents |
| ratios, APR, HF | bps (10,000 = 1.0) | |
| `savingsShares` | euint64 | ledger shares; value = `floor(shares * I / 1e9)`, `I` = public ledger index |
| `anchorPrice` | euint64 | cents per share |
| `lastSellAt` | euint64 | unix seconds |
| `borrowAcc`, `lenderAcc`, snapshots | euint64 | bps-seconds |

Constants: `LT = 7000`, `MAX_SELL = 500`, `EMERGENCY_HF = 10500`,
`DIV = 10000 * 31536000 = 315_360_000_000`,
`cooldown = demoMode ? 120 : 1800`, `spread` = market-maker discount in bps (public,
value not fixed [C12]).

Per caution choice (`select` on the encrypted choice):

| Choice | target `T` | defend `Fd` | weekend `Fw` |
|---|---|---|---|
| Balanced | 17000 | 14000 | 16000 |
| Careful | 20000 | 16000 | 19000 |
| Very careful | 23000 | 18000 | 21000 |

Lock trigger `{11000, 12000, 13000}` (price multiple in bps), lock share
`{2000, 3000, 5000}`.

Position: `open`, `stock`, `debt`, `savingsShares`, `anchorPrice`, `lastSellAt`,
`borrowSnap`, three choices, `lastAction`, `lastTick`.
Lender: `balance`, `lenderSnap`.
Pool: `totalDebt`, `totalSupplied`, `reserveFund`, `keeperFund`, `poolShares`
(all pool cash, held in the savings ledger [C10]), `borrowApr`, `lenderApr`,
`borrowAcc`, `lenderAcc`, `lastCheckpoint` (public).

At deployment: `borrowApr = 500`, `lenderApr = 325`, accumulators 0,
`lastCheckpoint = now`.

Sizes: products that can pass 2^64 are computed in **euint128**: `debt * delta`,
`value * 7000`, `debt * HF`, `shares * I`, `rest * factor`, pool total * 10000.
Never add two user-controlled encrypted amounts before range-checking them
(overflow wraps silently).

## 2. Rules that hold everywhere

- Every owner call below that touches a position also bumps its `version` and
  cancels a pending tick plan (4.1).
- Every transaction that changes pool totals runs CHECKPOINT first and
  REFRESH_RATE last [C21].
- Branch with `if` only on **public** values (price, flags, calendar, time,
  `demoMode`). Everything that depends on an encrypted value uses `FHE.select`.
- Token and ledger calls happen whether the amount is zero or not, so events and
  calls do not show what was done.
- After any token transfer use the **returned** amount. A short balance moves 0.
- A refused amount becomes 0; the transaction succeeds.
- Every new handle: `allowThis` plus `allow(owner)`; pool handles as in spec 6.4.
  The current rate is allowed to the account being touched.
- Pause blocks only `borrow` and `supply`.

### Price flags per step

| Step | `valid` | `confirmed` | not `possiblyStale` | market |
|---|---|---|---|---|
| accrual, rate refresh, `repay`, `supply`, `withdrawSupply` | | | | |
| `deposit`: update anchor [C6] | yes | yes | | |
| tick layer 1 (savings) | yes | | | any |
| tick layers 2 and 3 (sell) | yes | yes | (if stale: cap and cooldown apply to layer 3) | open |
| tick profit lock | yes | yes | yes | open |
| tick bad-debt cover | yes | yes | | open |
| `borrow` | yes | yes | yes | open and not `inPreCloseWindow()` |
| `withdrawStock` [C8] | yes | yes | yes | |

## 3. Building blocks

**CHECKPOINT** (first step of every state-changing call, D7)

```
dt = now - lastCheckpoint                     // public
borrowAcc += borrowApr * dt                   // enc x scalar
lenderAcc += lenderApr * dt
lastCheckpoint = now
```

**ACCRUE_BORROWER(p)** (after CHECKPOINT)

```
d = borrowAcc - p.borrowSnap
i = (p.debt * d + DIV - 1) / DIV              // euint128, rounds UP
p.debt     += i
totalDebt  += i
reserveFund += floor(i * 10 / 100)
keeperFund  += floor(i * 5 / 100)
p.borrowSnap = borrowAcc
```

**ACCRUE_LENDER(l)**

```
i = floor(l.balance * (lenderAcc - l.lenderSnap) / DIV)   // rounds DOWN
l.balance     += i
totalSupplied += i
l.lenderSnap   = lenderAcc
```

**REFRESH_RATE** (last step, after totals changed; D9, D11)

```
b1 = totalDebt * 10000 >  totalSupplied * 5000          // euint128, strict
b2 = totalDebt * 10000 >  totalSupplied * 8000
borrowApr = select(b2, 1200, select(b1, 700, 500))
lenderApr = select(b2,  700, select(b1, 450, 325))
```

**Savings ledger.** `value = floor(shares * I / 1e9)`. Adding amount `a` credits
`floor(a * 1e9 / I)` shares. Removing amount `a` burns
`select(a == value, shares, ceil(a * 1e9 / I))`, so a full withdrawal leaves no
dust. `TBillLedger` is not written yet; it needs exactly this interface, an index
that compounds, and real funds behind the yield [C13].

**Pool cash** = `floor(poolShares * I / 1e9)`.

## 4. tick

One tick does not fit in one transaction (gate G4). It is a sequence of
**phases**, one transaction each, per position. The current grouping is below;
**the boundaries may still move** with the HCU measurement [C1]. Whatever the
grouping, the rules in 4.1 and 4.2 hold. All phases are permissionless and never
paused.

| Phase | Call | Steps | Moves tokens or balances |
|---|---|---|---|
| 1 accrue | `tickAccrue(user)` | P1 | accrual only |
| 2 defend | `tickDefend(user)` | P2: layer 1, sale plan | layer 1 (savings to debt) |
| 3 lock plan | `tickLockPlan(user)` | P3 | nothing |
| 4 execute and finish | `tickSettle(user)` | P4: sale, bad debt, code, keeper pay | yes |

### 4.1 Phase state

Per position, public: `version` (uint32), `phase` (0 idle, 1 accrued, 2 defended,
3 lock planned), and the plan's `version`, `price`, `valid`, `confirmed`,
`possiblyStale`, `open`, `strict`, `startedAt`.
Per position, encrypted: the plan values (`safe`, `uncapped`, `sellAmount`,
`lockAmount`, `safeDef`, `stillUnsafe`) and `paidSinceCode` (ebool: savings were
used since the last recorded code).

**Owner calls win.** `borrow`, `repay`, `deposit`, `withdrawStock` and choice
changes never look at `phase`. Each one bumps `version` and sets `phase = 0`,
which cancels the pending plan. This happens even when the encrypted amount turns
out to be 0, which the contract cannot know.

**A plan is stale** when any of these is true:

- `plan.version != pos.version`
- `now - plan.startedAt > MAX_PLAN_AGE` (proposed 120 s [C19])
- `priceSource.peek()` says not `valid`
- the plan allowed a sale or lock (`open && confirmed`) and now the market is
  closed or the price is unconfirmed
- `possiblyStale` is set now and was not when the plan was made
- `strictTargetActive()` differs from `plan.strict`
- the price moved more than `MAX_PLAN_DRIFT` from `plan.price` (proposed 100 bps
  [C19])

**Who may call what.**

- Phase *n* (2 to 4) requires `phase == n - 1` and a plan that is not stale,
  otherwise it reverts. Nothing is ever sold on an old plan.
- `tickAccrue` requires `phase == 0` **or** a stale plan. It starts a new plan.
  A keeper therefore cannot restart another keeper's fresh plan, only continue it.
- Each phase advances `phase`, so two keepers cannot run the same phase twice:
  the second call reverts.
- Any keeper may continue or restart. An abandoned plan locks nothing: owner,
  lender and pool calls ignore it, and it expires after `MAX_PLAN_AGE`.

**Keeper pay** is due once per completed tick, in phase 4, to its sender. Cancelled
and expired plans pay nothing [C20].

**Restarts are safe.** Nothing is sold before phase 4. Layer 1 runs in phase 2
against the current debt, so running it again after a restart only pays what is
still needed. `lastSellAt` changes only when a sale executes.

### 4.2 What an observer learns

Visible: which positions are ticked, the time and sender of every phase, the
public price, flags and session, whether a plan was completed, cancelled or
expired, and the owner call that cancelled it (visible anyway).

Not visible: anything about the position. To keep it that way:

- every position goes through **the same phases with the same calls**, whether or
  not anything happens: zero transfers to the market, zero ledger moves, zero
  keeper fee are still made;
- a phase may skip work only on **public** values, which are the same for every
  position at that moment;
- no phase reverts, or returns early, because of an encrypted value.

### 4.3 The phases

**P1, accrue**

```
require pos.open && (phase == 0 || planIsStale)
(price, valid, confirmed, stale) = priceSource.read()
CHECKPOINT; ACCRUE_BORROWER(p)                 // needs no price
REFRESH_RATE
if !valid: lastAction = 0; phase = 0; stop     // [C11]
store plan: version, price, flags, open = calendar.isOpen(),
            strict = calendar.strictTargetActive(), startedAt = now
phase = 1
```

**P2, defend** (uses the plan's price and flags)

```
CHECKPOINT
value    = floor(p.stock * price / 100)
w        = value * 7000
guard    = strict ? select(Fw) : select(Fd)    // strict is public
safe     = w >= p.debt * guard
safeDef  = w >= p.debt * select(Fd)
maxDebt  = select(floor(w/17000), floor(w/20000), floor(w/23000))
need     = p.debt - min(p.debt, maxDebt)

// layer 1: needs a valid price only, no cooldown
avail = value of p.savingsShares
pay   = select(safe, 0, min(need, avail))
burn shares for pay; credit floor(pay * 1e9 / I) to poolShares
p.debt -= pay;  totalDebt -= pay
paidSinceCode = paidSinceCode || pay > 0
rest  = select(safe, 0, need - pay)

// layers 2 and 3: plan only (D12, D13); 0 unless open && confirmed
net       = floor(price * (10000 - spread) / 10000)              // public
factor_c  = ceil(T_c * 100 * 1e6 / (T_c * net - 7000 * price))   // public, per choice
want      = min(ceil(rest * select(factor_c) / 1e6), p.stock)
emergency = w < p.debt * 10500                                   // debt after layer 1 [C18]
uncapped  = stale ? false : emergency                            // D4, stale is public
cooled    = p.lastSellAt <= now - cooldown                       // enc vs scalar
cap       = floor(p.stock * 500 / 10000)
sellAmount = select(safe, 0,
               select(uncapped, want,
                 select(cooled, min(want, cap), 0)))
REFRESH_RATE
phase = 2
```

**P3, lock plan** (D15, D16). Lock values are 0 unless `open && confirmed && !stale`.

```
stillUnsafe = w < p.debt * guard               // debt after layer 1 [C3]
p.anchorPrice = select(p.anchorPrice == 0, price, p.anchorPrice)          // [C6]
up     = safe && p.anchorPrice <= select(floor(price * 10000 / k)),
                                  k in {11000, 12000, 13000}
gain   = floor(p.stock * (price - min(p.anchorPrice, price)) / 100)
want   = floor(gain * select(share) / 10000)
room   = value - min(value, ceil(p.debt * select(T) / 7000))
lockV  = select(up, min(want, room), 0)
lockAmount = floor(lockV * 100 / price)
phase = 3
```

`safe` implies `pay = 0` and `sellAmount = 0`, so `value` and `p.stock` are still
current. At most one of `sellAmount` and `lockAmount` is non-zero.

**P4, execute and finish**

```
CHECKPOINT
price = current price; net = floor(price * (10000 - spread) / 10000)      // within MAX_PLAN_DRIFT
amount = select(safe, lockAmount, sellAmount)
moved  = cTSLAB transfer of amount to the market
paid   = market pays floor(moved * net / 100)                              // [C14]
repaid = select(safe, 0, min(paid, p.debt))
p.stock -= moved
p.debt  -= repaid;  totalDebt -= repaid;  repaid goes to poolShares
p.savingsShares += floor((paid - repaid) * 1e9 / I)
sold   = !safe && moved > 0
locked = safe && moved > 0
p.lastSellAt  = select(sold, now, p.lastSellAt)                            // [C15]
p.anchorPrice = select(locked, price, p.anchorPrice)                       // [C7]

// bad debt (D17), only if open && confirmed
none   = p.stock == 0 && p.savingsShares == 0
cover  = select(none, min(p.debt, reserveFund), 0)
p.debt -= cover;  totalDebt -= cover;  reserveFund -= cover     // no tokens move

// action code (D18)
p.lastAction = select(sold,          select(uncapped, 5, 4),
               select(stillUnsafe,   6,                                   // [C3]
               select(paidSinceCode, select(safeDef, strict ? 3 : 2, 2),
               select(locked,        1, 0))))
paidSinceCode = false

// keeper pay (F-18)
fee = select(keeperFund >= FEE, FEE, 0), within public daily limits counted per attempt
take fee from poolShares, subtract from keeperFund, transfer to msg.sender   // [C12]

lastTick = now; REFRESH_RATE; allow handles; emit Ticked
phase = 0
```

The 10% and 5% of interest may instead be collected in an encrypted
`pendingInterest` at accrual and split by a separate permissionless call, as the
gate prototype does. The floors then apply to the sum, not to each accrual, and
`reserveFund` lags until that call.

Between phases, layer 1 and the sale lower the debt without accruing the seconds
since phase 1. The amount is bounded by `MAX_PLAN_AGE` and comes out of the
buffer.

### 4.4 Invariants that must hold between phases

"Between phases" means after every single transaction, including one whose plan
is never completed. Numbers are spec 6.8.

| 6.8 | Between phases |
|---|---|
| 1 | No phase sends anything to `msg.sender` except phase 4's keeper fee |
| 2 | After phase 2, `stock` is unchanged; only savings, debt and pool values moved |
| 3 | Shares move only in phase 4, only if the market is open **then**; 5% cap and emergency rule as planned on the same `stock` |
| 4 | No phase raises debt except the accrual in phase 1 |
| 5, 6 | Phases never borrow or change choices |
| 7 | No phase makes anything publicly decryptable, plan values included |
| 8 | pool cash + sum(debt) >= lender balances + reserve + keeper fund |
| 9 | The reserve pays only in phase 4; lender balances are never written down |
| 11 | An invalid price stops at phase 1 or makes the plan stale; no sale |
| 12 | Pause does not stop any phase or any owner call that cancels a plan |

And, added by the split: `totalDebt` equals the sum of position debts; a plan is
completed at most once; `keeperFund` drops at most once per plan; `phase != 0`
never makes an owner, lender or pool call fail.

**Tests**

- Interrupt after phase 1, 2 and 3 (stop calling): check the table above, then
  for each of `repay`, `deposit`, `withdrawStock`, choice change and `borrow`:
  the call works, `version` rises, the next phase reverts, `tickAccrue` restarts.
- Interrupt after phase 1, 2 and 3, then continue with a **different** keeper:
  same result as an uninterrupted tick.
- Interrupt after each phase, wait past `MAX_PLAN_AGE`: the next phase reverts,
  `tickAccrue` restarts, nothing was sold.
- After each phase, change one stale condition at a time (price invalid,
  unconfirmed, drifted, market closed, strict switched, `possiblyStale` set).
- Call each phase twice, and `tickAccrue` on a fresh plan: all revert.
- Restart after layer 1 paid: savings are not used twice beyond the need, and the
  code of the completed tick is 2 or 3 even if the second plan paid nothing.
- Same position, safe and unsafe cases: identical call trace, events and token
  calls in every phase.
- Keeper fee: paid once for a completed tick, never for a cancelled one.

## 5. Owner and lender calls

### openVault(encChoices)

`CHECKPOINT`; set all amounts, `anchorPrice` and `lastSellAt` to 0;
`borrowSnap = borrowAcc`; store choices (an index above 2 falls to Balanced
through the `select` default); `REFRESH_RATE`. Revert if already open.
Changing choices later: owner only, `CHECKPOINT`, `ACCRUE_BORROWER`, store,
`REFRESH_RATE`.

### deposit(encAmount)

No price is required to deposit.

```
CHECKPOINT; ACCRUE_BORROWER
(price, valid, confirmed, stale) = priceSource.read()
amt   = select(amount <= 1e10 - min(p.stock, 1e10), amount, 0)     // 10,000 shares
moved = cTSLAB confidentialTransferFrom(owner, vault, amt)
if valid && confirmed:                                              // [C6]
    p.anchorPrice = select(moved > 0, max(p.anchorPrice, price), p.anchorPrice)
p.stock += moved
REFRESH_RATE
```

### borrow(encAmount)

```
(price, valid, confirmed, stale) = priceSource.read()
require valid && confirmed && !stale
require calendar.isOpen() && !calendar.inPreCloseWindow()           // public reverts
require !paused
CHECKPOINT; ACCRUE_BORROWER
value = floor(p.stock * price / 100)
limit = min(select(floor(value*7000/17000), .../20000, .../23000), floor(value * 6000 / 10000))
room  = min( limit - min(limit, p.debt),
             1e13 - min(1e13, p.debt),                              // $10M per position
             1e14 - min(1e14, totalDebt),                           // $100M pool
             pool cash )
lent  = select(amount <= room, amount, 0)                           // all or nothing
redeem lent from poolShares; moved = cUSDC transfer to owner
p.debt += moved;  totalDebt += moved
REFRESH_RATE
```

The 60% term never binds while every target is at least 1.4; keep it as a guard.
The UI's "Max you can borrow" is `room`.

### repay(encAmount)

No price. Never paused.

```
CHECKPOINT; ACCRUE_BORROWER
ask   = min(amount, p.debt)
moved = cUSDC confidentialTransferFrom(owner, vault, ask)
p.debt -= moved;  totalDebt -= moved;  moved goes to poolShares
REFRESH_RATE
```

### withdrawStock(encAmount)

The safety limit is **not decided** [C8]. Proposed: the same health as a new loan.

```
(price, valid, confirmed, stale) = priceSource.read()
require valid && confirmed && !stale
CHECKPOINT; ACCRUE_BORROWER
after = floor((p.stock - min(amount, p.stock)) * price / 100)
ok    = amount <= p.stock && p.debt * select(T) <= after * 7000     // euint128
out   = select(ok, amount, 0)
moved = cTSLAB transfer to owner
p.stock -= moved
REFRESH_RATE
```

The anchor does not change.

### supply(encAmount)

```
require !paused
CHECKPOINT; ACCRUE_LENDER          // a new lender starts with lenderSnap = lenderAcc
amt   = select(amount <= 1e14 - min(1e14, totalSupplied), amount, 0)
moved = cUSDC confidentialTransferFrom(lender, vault, amt)
balance += moved;  totalSupplied += moved;  moved goes to poolShares
REFRESH_RATE
```

### withdrawSupply(encAmount)

Never paused.

```
CHECKPOINT; ACCRUE_LENDER
out   = min(amount, balance, pool cash)
redeem out from poolShares; moved = cUSDC transfer to lender
balance -= moved;  totalSupplied -= moved
REFRESH_RATE
```

### accrueLender(addr)

Permissionless: `CHECKPOINT; ACCRUE_LENDER; REFRESH_RATE`.

## 6. Solvency check (T-27, mock decryption)

```
pool cash + sum(debt) >= sum(lender balances) + reserveFund + keeperFund
```

The difference is the unbooked buffer (D10). It must never be negative.

## 7. Not decided, or in conflict

| # | Issue | What this document does |
|---|---|---|
| C1 | A tick does not fit in one transaction. Reported by the gate worker (not measured here): four transactions, limits 20M total and 5M depth per transaction, defend at 4.88M depth; a cheaper variant is being measured. If it still does not fit, D7 says to drop to two tiers first; which two is not defined. | Four phases, boundaries may move |
| C2 | **D13 with D18.** While the cooldown runs, an unsafe vault has nothing that can be sold, so the next keeper run writes 6 over the 4 it just wrote. The text for 6 says the market is closed, which is false then. A new code for "waiting before the next sale", or keeping the previous code, would fix it. | Writes 6, as D18 reads |
| C3 | **D18.** Savings can pay part of the need and leave the vault unsafe with nothing to sell: both "3 or 2" and "6" apply. | 6 wins |
| C4 | **D18 with D5.** Over a weekend a vault between the defend and weekend health, without savings, shows 6 ("Danger") although it is above the normal threshold. | Writes 6 |
| C5 | **D18 with D2.** An unconfirmed price blocks the sale, so 6 appears with a text about savings and a closed market. | Writes 6 |
| C6 | **D15** does not say which price flags a deposit needs. Requiring a confirmed price for the deposit itself would block adding collateral during a crash. A vault funded while the price is unusable has no anchor, and a zero anchor would lock a share of the whole position. | Deposit always works; anchor updates only on a confirmed price; a zero anchor is set, without locking, at the next lock check |
| C7 | **D15 with D16.** When the health limit cuts a lock short, "the anchor becomes the current price" gives up the unlocked part of the gain. | Anchor moves if anything was sold |
| C8 | **`withdrawStock` has no health limit** in the spec or the decisions, and no rule for a closed market. With a looser limit than D14 a user could borrow and then withdraw past the borrow limit. It is also blocked by an unusable price even with no debt, since the contract cannot know the debt is zero. | Proposed: target health, market may be closed |
| C9 | **D11's claim** "no pool number is ever published or decrypted" conflicts with spec 6.4 and 8, where the admin may decrypt `reserveFund` and `keeperFund`. Either remove that permission or narrow the claim. | Nothing |
| C10 | **Spec 6.7** puts `totalSupplied - totalDebt` in the ledger. With the surplus kept in the pool (D10) the cash is larger than that. | All pool cash is held as `poolShares` |
| C11 | Spec 6.6 returns before accrual on a bad price; D7 puts the checkpoint first. Whether a keeper is paid for such a tick is not said. | Accrue, then stop; no pay |
| C12 | Market-maker spread, keeper fee and daily limits have no values. | Parameters |
| C13 | The ledger yield of a mock has no source of funds. | Deployment must pre-fund it |
| C14 | If `DemoMarketMaker` lacks cUSDC, its payment moves 0 while the shares are already gone. It cannot revert on an encrypted amount. | Deployment must keep it funded; consider paying first |
| C15 | **D13** does not say whether an emergency sale restarts the cooldown. | It does |
| C16 | **D17.** If the reserve is smaller than the bad debt, the rest stays on the books, keeps accruing, and is counted as pool income and split. Lenders are never written down. | Nothing; the buffer absorbs it on paper only |
| C17 | `lastSellAt` must be encrypted, so the demo countdown of D13 can be shown only to the owner after decryption. | Owner only |
| C18 | The gate prototype differs from this order: it judges `emergency` on the debt **before** layer 1 (spec 6.6 reads the debt after it), so savings that pay part of the need can still allow an uncapped sale; it sets code 6 when the need is not met rather than when the vault is below the guard health; and it rounds the lock's health limit down. Doing it as written here adds depth to the defend step. | The rules above |
| C19 | `MAX_PLAN_AGE` and `MAX_PLAN_DRIFT` are not decided. A tight drift limit can keep a tick from completing exactly when the price moves fast; a loose one sizes the sale on an old price. | 120 s and 100 bps, as parameters |
| C20 | Only the sender of phase 4 is paid. Another keeper can wait for phases 1 to 3 and take the fee. Paying each phase needs stored addresses and more transfers. | Phase 4 only |
| C21 | D7 asks for checkpoint and refresh in every state-changing call. The gate prototype refreshes only in the last transaction. Skipping it after layer 1 can leave the higher tier in force when use has dropped, for as long as a plan is abandoned (tier 1 stays solvent only down to about 41% use). | CHECKPOINT and REFRESH_RATE in phases 1, 2 and 4; cost not measured |
| C22 | **An owner can block sales on their own vault** by sending any small owner call before phase 4, again and again. The pool carries the bad-debt risk. The rule that owner calls are never blocked creates this. | Nothing; needs a decision (for example, a sale path that fits in one transaction for emergencies) |
