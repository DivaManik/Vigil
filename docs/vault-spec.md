# Vault order of steps

For the `VigilVault` contract. Applies spec v3 sections 6.2 to 6.7 as changed by
`docs/decisions.md` (D1 to D38). `sim/src/vigil.ts` and `sim/src/pool.ts` compute
the same arithmetic in plaintext, to the exact unit, for the equivalence test T-24.

Every point is decided. The calls, views, events and errors are declared in
`contracts/interfaces/IVigilVault.sol`.

**Code layout.** `contracts/VigilVault.sol` holds the storage, the guards, the
views and the admin calls. The logic is in four external libraries under
`contracts/vault/`, linked at deployment and run by `delegatecall` on the vault's
storage, only because one contract cannot hold it under the 24 KB limit. There is
no proxy and nothing is upgradeable; a deployment deploys the four libraries first
and links them.

| Library | Calls |
|---|---|
| `PositionLib` | `openVault`, `setChoices`, `deposit`, `borrow`, `repay`, `withdrawStock`, `withdrawSavings` |
| `LendingLib` | `supply`, `withdrawSupply`, `accrueLender`, `seedKeeperFund` |
| `TickPlanLib` | `tickAccrue`, `tickDefend`, `tickLockPlan` |
| `TickSettleLib` | `tickSell`, `tickFinish` |

`VaultCore` (the building blocks of sections 1.1 and 3) and `PlanCheck` (plan
expiry) are internal libraries, compiled into the ones that use them;
`VaultTypes.sol` declares the storage.

**Admin.** No admin-changeable parameters; nothing to delay. The only admin power
is the limited pause, under Ownable2Step. The owner can give up the admin role
(renounceOwnership); after that, pause can never be used again. This is refused
while the vault is paused. (D37)

## 1. Units and state

| Quantity | Type | Unit |
|---|---|---|
| `stock` | euint64 | cTSLAB units, 6 decimals (**check `decimals()`**) |
| money (`debt`, pool totals, lender balance) | euint64 | micro-USD (6 decimals) |
| `price` | uint64, public | US cents |
| ratios, APR, HF | bps (10,000 = 1.0) | |
| `savingsShares` | euint64 | vault-internal shares; value = `(shares * L) >> 19` (1.1) |
| `anchorPrice` | euint64 | cents per share |
| `lastSellAt` | euint64 | unix seconds |
| `borrowAcc`, `lenderAcc`, snapshots | euint64 | 2^-52 of principal |

Constants: `HISTORY_SIZE = 288`, `LT = 7000`, `MAX_SELL = 500`, `EMERGENCY_HF = 10500`,
`K_UP = 14_281`, `K_DOWN = 14_280`, `FACTOR_MAX = 2^20`,
`DEBT_CAP = SAVINGS_CAP = 2^44 - 1`,
`cooldown = demoMode ? 120 : 1800`, `SPREAD = 50` (the market maker buys at
oracle price minus 50 bps), `MAX_PLAN_AGE = 120` s, `MAX_PLAN_DRIFT = 200` bps,
`KEEPER_FEE = 20_000` (0.02 cUSDC), daily limits `5_000_000` per address and
`50_000_000` in total.

Per caution choice (`select` on the encrypted choice):

| Choice | target `T` | defend `Fd` | weekend `Fw` |
|---|---|---|---|
| Balanced | 17000 | 14000 | 16000 |
| Careful | 20000 | 16000 | 19000 |
| Very careful | 23000 | 18000 | 21000 |

Lock trigger `{11000, 12000, 13000}` (price multiple in bps), lock share
`{2000, 3000, 5000}`.

Position: `open`, `stock`, `debt`, `savingsShares`, `anchorPrice`, `lastSellAt`,
`borrowSnap`, `version`, `phase`, the plan (4.1), three choices, `lastAction`, `lastTick`.
Lender: `known` (public), `balance`, `snapshot` (the code's name for
`lenderSnap`), `carry` (3).
Per account: `lastMoved` (euint64, 5.1). Per position: `history` and `runCount` (5.1).
Pool: `totalDebt`, `totalSupplied`, `reserveFund`, `keeperFund`, `poolShares`
(all pool cash, as ledger shares), `borrowApr`, `lenderAprOn`, `lenderAprOff`,
`borrowAcc`, `lenderAcc`, `totalSavingsShares`, and public `lastCheckpoint`,
`lastCeiling`.

At deployment: `borrowApr = 500`, `lenderAprOn = 325`, `lenderAprOff = 0`,
accumulators 0, `lastCheckpoint = now`, `lastCeiling = ledger.indexCeiling()`, and
the vault opens its own token balances with a zero wrap on both confidential
tokens: `cUSDC.wrap(vault, 0)` and `cTSLAB.wrap(vault, 0)`. A transfer from a
balance that was never written reverts. The vault also makes the market maker its
operator of `cTSLAB`. The constructor reverts `BadParameter` unless both tokens
have 6 decimals and `ledger.capShares() <= 1e18`.

A price of 0, or above `1e7` cents, counts as not valid, whatever the source says.

### 1.1 Arithmetic and bounds (D33)

No encrypted number is ever divided by anything inside the vault. A public divisor
becomes a **multiplier and a right shift**. All factors below are computed in clear
from public values.

```
shiftFor(n, d) = largest s <= 62 with ceil(n * 2^s / d) <= 2^20
L     = min(floor(index * 2^19 / 1e9), 2^20 - 1)     // index = ledger.index(), below 2.0
L_up  = min(ceil(index * 2^19 / 1e9), 2^20)
R_up  = ceil(2^38 / L)          R_down = floor(2^38 / L_up)       // both <= 2^19
m     = the largest shift with floor(net * 2^m / 100) <= 1.8e9    // the buyer's quote, net in cents
quote(sold) = (sold * floor(net * 2^m / 100)) >> m                // DemoMarketMaker.sell, down

value(shares)  = (shares * L) >> 19                                        // down
credit(amount) = (amount * R_down) >> 19                                   // down
burn(amount)   = amount == value ? shares
               : min((amount * R_up + 2^19 - 1) >> 19, shares)             // up
```

A credit is never worth more than the money, and a burn never removes less value
than the payment. The credit uses `L` rounded **up**: with the truncated `L`, the
shares would be worth more than the money once `L` steps.

**Enforced limits.** Inputs: `stock <= 1e10`, `price <= 1e7` cents, debt borrowed
and savings bought by a lock `<= 1e13`, pool totals `<= 1e14`, choice index below 2
or the default. Stored values that can **grow** past an input limit are capped:
`p.debt <= DEBT_CAP` (interest stops there) and
`p.savingsShares <= SAVINGS_CAP`.

**Every euint64 product, with its largest value** (2^64 = 1.8447e19):

| Product | Bound |
|---|---|
| `stock * (price * 70)` | 1e10 * 7e8 = 7.0e18 |
| `sold * floor(net * 2^m / 100)` (in the market maker) | 1e10 * 1.8e9 = 1.8e19 |
| `debt * HF` (HF <= 23000) | 2^44 * 23000 = 4.1e17 |
| `anchor * {11000, 12000, 13000}` | 1.3e11 |
| `stock * floor((price*70 << 15) / T)` | 1e10 * 1.35e9 = 1.35e19 |
| `savingsShares * L` | 2^44 * (2^20 - 1) < 2^64 |
| `need * R_up`, `amount * R_down` (position amounts <= 2^44) | 2^44 * 2^19 = 2^63 |
| `rest * factor`, `debt * factor`, `room * factor` | 2^44 * 2^20 < 2^64 |
| `interest * 104857`, `interest * 52428` | 1.9e18 |
| `stock * 52428` | 5.3e14 |
| `stock * (price - anchor)` | 1e17 |
| `(that >> 20) * lockFactor` (factor <= 1e8) | 9.6e18 |

**euint128, because not proven:** `debt * delta` and `balance * delta` (accrual),
lender-sized amounts times `R_up`/`R_down`, and `poolShares * L`.

**Pool totals** grow with interest and are not capped. The rate tests use no
product (REFRESH_RATE), and `d + ((d + 3) >> 2)` stays inside 2^64 while total debt
is below 1.4e19. From the 1e14 borrow cap at 12% a year that takes about 98 years.
The open share room (3) adds `totalDebt + (totalDebt >> 2)` to the shares, far
inside 2^64 at the same sizes.

**Error of each rounding, all in the pool's favour** (money and share units 1e-6):

| Value | Direction and bound |
|---|---|
| borrower interest | up, under 0.0013% of itself plus 1 unit |
| lender interest | down, under 0.006% of itself plus 1 unit for each supply or withdrawal; `accrueLender` carries the fraction |
| reserve 10%, keeper 5% | down, under 0.002% of themselves plus 1 unit |
| largest safe debt | down, under `1 + stock / 2^15` (at most $0.31) |
| ledger index `L` | down, under 2^-19 of itself |
| savings value | down, under 1 unit |
| savings credit | down, under 1 unit plus 6 ppm of itself |
| savings burn | up, under `1 + amount / 2^18` shares |
| gross-up sale | up, under about 2 ppm of itself plus 1 unit |
| shares that clear a debt | up, under about 2 ppm plus 1 unit |
| 5% cap | down, never above 5% |
| lock: wanted, headroom, room | down (sells less) |
| sale proceeds | down, at most `1 + q / 900,000,000` units, `q = floor(sold * net / 100)` |
| 50% and 80% tests, health tests | exact |

T-20 runs each product at its limit: `sim/test/arithmetic.test.ts` does so in the
model, where every euint64 product is checked for overflow.

## 2. Rules that hold everywhere

- Every owner call below that touches a position bumps its `version`. That cancels
  only the profit lock of a pending plan, **never a sale** (4.1, D20).
- Every transaction that changes pool totals runs CHECKPOINT first and
  REFRESH_RATE last.
- **No admin or other account may decrypt any pool value** (D23): no
  `FHE.allow` of `totalDebt`, `totalSupplied`, `reserveFund`, `keeperFund` or
  `poolShares` to anyone but the vault (and the ledger where it must use a handle).
  The current rates are allowed to the account being touched, so anyone can learn
  the rate tier by opening an empty vault (D36).
- Branch with `if` only on **public** values (price, flags, calendar, time,
  `demoMode`). Everything that depends on an encrypted value uses `FHE.select`.
- Token and ledger calls happen whether the amount is zero or not, so events and
  calls do not show what was done.
- After any token transfer use the **returned** amount. A short balance moves 0.
- A refused amount becomes 0; the transaction succeeds.
- Every owner and lender call that moves an amount stores what moved in
  `lastMoved` (5.1), also when it is 0.
- Every new position handle: `allowThis` plus `allow(owner)`; lender balances the
  same for the lender. The values only the vault needs (`borrowSnap`,
  `paidSinceCode`, the plan, a lender's snapshot and carry) get `allowThis` only
  or are pool values.
- Pause blocks only `borrow` and `supply`. Every state-changing call of the vault
  except the admin ones is `nonReentrant`.

### Price flags per step

| Step | `valid` | `confirmed` | not `possiblyStale` | market |
|---|---|---|---|---|
| accrual, rate refresh, `repay`, `supply`, `withdrawSupply` | | | | |
| `deposit`: update anchor | yes | yes | | |
| tick layer 1 (savings) | yes | | | any |
| tick layers 2 and 3 (sell) | yes | yes | (if stale: cap and cooldown apply to layer 3) | open |
| tick profit lock | yes | yes | yes | open |
| tick bad-debt cover | yes | yes | | open |
| `borrow` | yes | yes | yes | any; smaller limit when closed or closing (D38), closed needs a closing price |
| `withdrawStock` with debt | yes | yes | yes | any; as `borrow` (D38) |
| `withdrawStock` with zero debt | | | | any |
| `withdrawSavings` with debt | yes | yes | yes | any; closed needs a closing price (D38) |
| `withdrawSavings` with zero debt | | | | any |

### Terms of a loan (D38)

Public values only, used by `borrow`, `withdrawStock` and `withdrawSavings`:

```
terms(current):
    if calendar.isOpen(): return (current, calendar.inPreCloseWindow())
    (close, session) = priceSource.lastClose()
    if session != calendar.previousSessionClose(): return (none, true)     // no valid record
    return (min(current, close), true)
```

The second value says that the 30% cap applies: `debt * 1000 <= stock * cents * 3`,
exact, below every caution's limit. `priceSource.lastClose()` is the last
confirmed, not possibly stale oracle price, without demo scale, that `read()` saw in
the last 30 minutes of a real session (a later reading there that is not yet
confirmed may only lower it). The robot does not use these terms: a tick
judges a vault at the current price.

## 3. Building blocks

**CHECKPOINT** (first step of every state-changing call, D7, D34)

```
span = now - lastCheckpoint                    // public; at span 0 only lastCeiling is written
on   = ledger.pendingIndex() < lastCeiling     // public: was yield paid for the whole span?
borrowAcc += borrowApr * (span * K_UP)         // enc x public scalar, euint64
lenderAcc += (on ? lenderAprOn : lenderAprOff) * (span * K_DOWN)      // public branch
lastCheckpoint = now
lastCeiling    = ledger.indexCeiling()
```

The index and the ceiling only rise, so `pendingIndex() < lastCeiling` means the
index never reached the ceiling during the span. It is false when the funding ran
out inside the span, also if someone has funded again since. No call has to happen
at the moment the funding runs out: a rate refresh cannot close that gap, because
running out needs no transaction. The price is that lenders get the paused tier for
the whole span, the funded part included, and for the first span after a new
funding. With a keeper every 5 minutes that is minutes. A top-up while the ledger
is healthy changes nothing.

**ACCRUE_BORROWER(p)** (after CHECKPOINT)

```
d = borrowAcc - p.borrowSnap
i = (p.debt * d + 2^52 - 1) >> 52              // euint128, rounds UP
i = min(i, DEBT_CAP - p.debt)
p.debt     += i
totalDebt  += i
reserveFund += (i * 104857) >> 20
keeperFund  += (i * 52428) >> 20
p.borrowSnap = borrowAcc
```

**ACCRUE_LENDER(l)** (inside `supply` and `withdrawSupply`)

```
if !l.known:                                   // public
    l.known = true; l.balance = 0
else:
    i = (l.balance * (lenderAcc - l.snapshot)) >> 52      // euint128, rounds DOWN
    l.balance     += i
    totalSupplied += i
l.snapshot = lenderAcc
```

It neither reads nor clears `l.carry`. The public `accrueLender` (section 5) keeps
the fraction instead of dropping it.

**REFRESH_RATE** (last step, after totals changed; D9, D11)

```
b1 = totalDebt > (totalSupplied >> 1)                      // exactly debt*2 > supplied
b2 = totalDebt + ((totalDebt + 3) >> 2) > totalSupplied    // exactly debt*5 > supplied*4
borrowApr = select(b2, 1200, select(b1, 700, 500))
lenderAprOn  = select(b2, 700, select(b1, 450, 325))
lenderAprOff = select(b2, 700, select(b1, 275,   0))       // D34
```

**Savings ledger (D33).** Savings and idle pool cash are share counts **inside the
vault**; moving between them moves no token. The vault holds the cUSDC.
`TBillLedger` is a separate, labelled mock (`ITBillLedger`):

- `index()` is what the vault computes `L` from. Every step of it has already been
  paid to the vault in cUSDC.
- `accrue()` (permissionless) raises the index and, in the same call, sends the
  vault `capShares * rise / 1e9`. The vault calls it **first in `supply` and
  `withdrawSupply`**. The keeper calls it directly before ticking, so that
  savings are valued and bought at a fresh index. Skipping it costs no solvency:
  shares bought at an old index are paid for by the ledger like any other.
- `pendingIndex()`, `indexCeiling()` and `accruing()` are public views.

**capShares.** The ledger pays for at most `capShares` shares, so
`totalShares = poolShares + totalSavingsShares` never passes it. There are two
rooms:

```
room     = capShares - min(capShares, totalShares)
openRoom = capShares - min(capShares, totalShares + totalDebt + (totalDebt >> 2))
```

`openRoom` is for money that need not come in. It keeps shares free for today's
total debt and a quarter more for its interest: a repayment that found no shares
would leave money that no lender can withdraw.

| Where shares are created | Rule |
|---|---|
| `supply` | refused (moves 0) if the amount is above `openRoom` |
| profit lock | sized so that its proceeds fit `openRoom` |
| `repay`, keeper seed (money to the pool) | the money always arrives; new pool shares are `min(credit, room)` |
| sale proceeds that repay debt | new pool shares are `min(credit, room)` |
| sale surplus to savings | `min(credit, SAVINGS_CAP - p.savingsShares, room left after the pool shares of the same sale)` |
| `borrow`, layer 1, withdrawals, keeper fee | only remove shares |

At the cap, money that gets no shares stays in the vault, unbooked. Debt that
grows by more than the reserved quarter can still find no room. Anyone who fills
the open room stops new supplies and profit locks until they leave, and the demo
seed is limited only by `room`. Deploy the ledger with `capShares` well above what
savings, lender money and 1.25 times the debt can reach together: the funder pays
yield on all of it.

**Pool cash** = `(poolShares * L) >> 19`, in euint128.

## 4. tick

One tick does not fit in one transaction (gate G4, `docs/gates.md`). It is
**five transactions** per position (D35). All are permissionless and never paused.
Do not regroup them unless the real vault leaves at least 20% margin on both HCU
limits. The vault's measured costs (local mock) are in `docs/hcu-costs.md`.

| Step | Transaction | Call | `phase` after it | Moves tokens or balances |
|---|---|---|---|---|
| accrue (P1) | 1 | `tickAccrue(user)` | 1 | accrual |
| layer 1 and sale plan (P2) | 2 | `tickDefend(user)` | 2 | savings to debt |
| lock plan (P3) | 3 | `tickLockPlan(user)` | 3 | no |
| **re-check and sale** (P4a) | 4 | `tickSell(user)` | 4 | yes |
| bad debt, code, keeper pay (P4b) | 5 | `tickFinish(user)` | 0 | keeper fee |

The one fixed rule: **the re-check of the vault and the transfer that sells happen
in the same transaction.** An owner call between them would otherwise be ignored.
If P4a does not fit the limit, move work out of it, not the re-check.

### 4.1 Phase state

Per position, public: `version` (uint32), `phase` (0 idle, then the last
completed phase), and the plan's `version`, `price`, `confirmed`,
`possiblyStale`, `open`, `strict`, `startedAt`.
Set by `tickSell`, public: `salePrice`, `saleOpen`, `saleConfirmed`.
Per position, encrypted: the plan values (`safe`, `safeDef`, `uncapped`,
`sellAmount`, `lockAmount`), the sale results (`sold`, `locked`, `stillUncapped`)
and `paidSinceCode` (ebool: savings were used since the last
recorded code).

**Owner calls (D20).** `borrow`, `repay`, `deposit`, `withdrawStock` and choice
changes never look at `phase`, never change it and never cancel a sale. Each bumps
`version`. `withdrawSavings` also bumps it and never changes `phase` or cancels a
sale, but it reads `phase` to protect a pending layer 1 (section 5). A version that differs from the plan's sets the **lock** amount to 0, a
public check. The sale is re-checked against the vault as it then is.

**A plan is stale** (D25) when any of these is true:

- `now - plan.startedAt > 120` seconds
- `priceSource.peek()` says not `valid`
- `open && confirmed` now differs from what it was for the plan
- `possiblyStale` is set now and was not for the plan
- `strictTargetActive()` differs from `plan.strict`
- the price differs from `plan.price` by more than 200 bps

Owner calls are not in this list.

**Who may call what.**

- A later phase requires the previous phase and a plan that is not stale,
  otherwise it reverts. Nothing is sold on an old plan.
- `tickAccrue` requires `phase == 0`, **or** `phase` 1 to 3 with a stale plan. It starts a new plan. A
  keeper therefore cannot restart another keeper's fresh plan, only continue it.
- Each phase advances `phase`, so two keepers cannot run the same phase twice.
- `tickFinish` requires `phase == 4` only. It **never expires** and needs no price:
  the sale has happened, so it must still be recorded. `tickAccrue` reverts at
  phase 4 until someone finishes.
- Any keeper may continue or restart. An abandoned plan locks nothing.

**Keeper pay** is due once per completed tick, to the sender of `tickFinish`.
Expired plans pay nothing.

**Restarts are safe.** Nothing is sold before the last phase. Layer 1 runs against
the current debt, so running it again only pays what is still needed.
`lastSellAt` changes only when a sale executes.

### 4.2 Who can stop, delay or enlarge a sale

| Actor | What they can do | Limit |
|---|---|---|
| Owner | Stop it by making the vault safe (repay, deposit, or a choice whose guard the vault already meets) | That is the point. Every guard is at least 1.4 |
| Owner | Shrink an emergency sale to the 5% cap by lifting HF to 1.05 or more | Needs a real repayment or deposit |
| Owner | Cannot enlarge it | The planned amount is the ceiling. `borrow` only succeeds if health ends at the target or better, `withdrawStock` likewise |
| Owner | Small repeated calls | No effect on the sale |
| Owner | Take savings out so that layer 1 cannot pay | Not below the target, and never between accrual and layer 1 (section 5, D27) |
| Any keeper | Delay an owner's `withdrawSavings` by starting a tick | Until layer 1 runs or 120 s pass; anyone, the owner included, may run `tickDefend` |
| Any keeper | Delay: start a plan at a moment when nothing needs selling | At most 120 s, then anyone restarts. It cannot be restarted while fresh, so it cannot be held longer |
| Any keeper | Choose the price inside the 200 bps band at which it settles | The amount never exceeds the plan; proceeds move with the price |
| Any keeper | Take the fee by sending only the last phase | No effect on the sale |
| Anyone, testnet only | Expire plans by switching the demo price or session | `demoMode` only; mainnet cannot |
| Anyone | Use up the daily keeper limits | Ticks still run, unpaid |
| The market | A move over 200 bps within 120 s expires the plan | The next tick plans on the new price. In a very fast market a plan can expire more than once |
| The market maker | If it lacks cUSDC it pays 0 and returns the shares, so nothing is sold | Deployment keeps it funded, and it accepts calls only from the vault |

A repay that leaves the vault just below the guard does not shrink the planned
sale. It stays at or below the plan and never takes more than clears the debt.

### 4.3 What an observer learns

Visible: which positions are ticked, the time and sender of every phase, the
public price, flags and session, whether a plan was completed or expired, and
owner calls (visible anyway).

The views of 5.1 add nothing to this: they restate call times and phases.

Not visible: anything about the position. To keep it that way:

- every position goes through **the same phases with the same calls**, whether or
  not anything happens: zero transfers to the market, zero ledger moves, zero
  keeper fee are still made;
- a phase may skip work only on **public** values (price, flags, session, version);
- no phase reverts, or returns early, because of an encrypted value.

### 4.4 The phases

**P1, accrue**

```
require pos.open                               // else VaultNotOpen
require phase != 4                             // else TickOutOfOrder(4)
require phase == 0 || planIsStale              // else PlanStillFresh
(price, valid, confirmed, stale) = priceSource.read()
CHECKPOINT; ACCRUE_BORROWER(p)                 // needs no price
REFRESH_RATE
if !valid: lastAction = 0; phase = 0; stop     // no keeper pay
store plan: version, price, flags, open = calendar.isOpen(),
            strict = calendar.strictTargetActive(), startedAt = now
phase = 1
```

**P2, `tickDefend`: layer 1 and sale plan** (uses the plan's price and flags)

```
CHECKPOINT
w        = p.stock * (price * 70)                              // value * LT, exact
guard    = strict ? select(Fw) : select(Fd)                    // strict is public
safe     = w >= p.debt * guard
safeDef  = w >= p.debt * select(Fd)
maxDebt  = (p.stock * select_T(floor((price*70 << 15) / T))) >> 15
need     = p.debt - maxDebt                                    // wraps only when safe, then unused

// layer 1: needs a valid price only, no cooldown
avail = value(p.savingsShares)
pay   = select(safe, 0, min(need, avail))
b     = burn(pay, avail)                                       // 1.1; 0 when pay is 0
p.savingsShares -= b;  totalSavingsShares -= b;  poolShares += credit(pay)     // credit <= b, no cap check
p.debt -= pay;  totalDebt -= pay
paidSinceCode = paidSinceCode || pay > 0
rest  = select(safe, 0, need - pay)

// layers 2 and 3: plan only (D12, D13); 0 unless open && confirmed
net       = floor(price * 9950 / 10000)                        // public
d_c       = T_c * net - 7000 * price                           // public; if d_17000 <= 0 the plan is 0
s         = shiftFor(17000 * 100, d_17000)                     // one shift for all choices
factor_c  = ceil(T_c * 100 * 2^s / d_c)
want      = min(((rest * select(factor_c)) >> s) + min(rest, 1), p.stock)
emergency = w < p.debt * 10500                                 // debt AFTER layer 1
uncapped  = stale ? false : emergency                          // D4, stale is public
cooled    = p.lastSellAt <= now - cooldown                     // enc vs scalar
cap       = (p.stock * 52428) >> 20
sellAmount = select(safe, 0,
               select(uncapped, want,
                 select(cooled, min(want, cap), 0)))
REFRESH_RATE
store safe, safeDef, uncapped, sellAmount
phase = 2
```

**P3, `tickLockPlan`: lock plan** (D15, D16). `safe` is the one stored by P2. The lock amount is 0 unless
`open && confirmed && !stale` and `pos.version == plan.version`. A zero anchor is
set whenever `open && confirmed && !stale`, whatever `safe` and the version.

```
p.anchorPrice = select(p.anchorPrice == 0, price, p.anchorPrice)   // only if open && confirmed && !stale
up     = safe && p.anchorPrice * select({11000, 12000, 13000}) <= price * 10000

// wanted: share of the gain, in share units
coarse = (p.stock * (price - min(p.anchorPrice, price))) >> 20
q      = 20; while (5000 << (q+1)) / (10000 * price) <= 1e8 and q < 60: q += 1
wanted = (coarse * select(floor((share << q) / (10000 * price)))) >> (q - 20),  share in {2000, 3000, 5000}

// headroom: what may go while the rest still covers the debt at the target
h        = shiftFor(23000 * 100, 7000 * price)
keep     = (p.debt * select_T(ceil(T * 100 * 2^h / (7000 * price)))) >> h
headroom = sat(sat(p.stock - 1) - keep)                             // sat(x - y) = x - min(x, y)

// room: proceeds keep savings at or below 1e13 and inside openRoom (3); 0 if net is 0
m        = shiftFor(100, net)
spare    = min(sat(1e13 - p.savingsShares), min(openRoom, 1e13))
room     = (spare * floor(100 * 2^m / net)) >> m

lockAmount = select(up, min(wanted, headroom, room), 0)
phase = 3                                       // no totals change, so no checkpoint or rate refresh
```

**P4a, `tickSell`: re-check and sale** (D20). Uses the **current** price, stock, debt and
choice. One transaction.

```
CHECKPOINT
price = current price; net = floor(price * 9950 / 10000)          // within 200 bps of the plan
w     = p.stock * (price * 70)
safe  = w >= p.debt * (plan.strict ? select(Fw) : select(Fd))

stillUncapped = uncapped && w < p.debt * 10500                    // never widens the plan
allowed = select(stillUncapped, p.stock,
            select(p.lastSellAt <= now - cooldown, (p.stock * 52428) >> 20, 0))
m       = shiftFor(100, net)
clears  = ((p.debt * ceil(100 * 2^m / net)) >> m) + 1             // shares that repay all debt
sell    = select(safe, 0, min(sellAmount, allowed, clears))       // allowed <= p.stock

// with net == 0 the amount is 0 and none of the lines above from `stillUncapped` on apply to it
lockOk  = pos.version == plan.version && price >= plan.price      // public
lock    = lockOk ? select(safe, min(lockAmount, p.stock), 0) : 0
amount  = select(safe, lock, sell)

(moved, paid) = market.sell(amount)                              // shares kept, cUSDC paid = quote(moved);
                                                                  // both 0 if the market cannot pay, the
                                                                  // quote is 0, net is 0 or net > 1e7
repaid = select(safe, 0, min(paid, p.debt))
p.stock -= moved
p.debt  -= repaid;  totalDebt -= repaid
r      = room                                                     // 3, taken once
toPool = min(credit(repaid), r);  poolShares += toPool
c      = min(credit(paid - repaid), SAVINGS_CAP - p.savingsShares, r - toPool)
p.savingsShares += c;  totalSavingsShares += c
sold   = !safe && moved > 0
locked = safe && moved > 0
p.lastSellAt  = select(sold, now, p.lastSellAt)                   // an emergency sale restarts it too
p.anchorPrice = select(locked, price, p.anchorPrice)
REFRESH_RATE
store sold, locked, stillUncapped; public: salePrice = price, saleOpen = calendar.isOpen(),
                                          saleConfirmed = confirmed
phase = 4
```

The buyer takes at most 1e10 units a sale, the most a vault holds. Its quote can
fall short of the exact product by the amount in 1.1, so "clears" can leave up to
that much debt (at most about $0.02 on $10M), which stays owed.

`sell` can be below the plan and never above it. The lock needs a price at or
above the planned one so that the health limit computed in P3 still holds.

**P4b, `tickFinish`: bad debt, action code, keeper pay.** `price`, `open` and
`confirmed` below are `salePrice`, `saleOpen` and `saleConfirmed`.

```
CHECKPOINT                                       // first, as in every pool call
// bad debt (D17), only if open && confirmed
none   = p.stock == 0 && p.savingsShares == 0
cover  = select(none, min(p.debt, reserveFund), 0)
p.debt -= cover;  totalDebt -= cover;  reserveFund -= cover       // no tokens move

// action code (D21): priority 5, 4, then 6 or 7, then 3 or 2, then 1
w2          = p.stock * (price * 70)
unsafeNow   = w2 < p.debt * (plan.strict ? select(Fw) : select(Fd))
belowDefend = w2 < p.debt * select(Fd)
waitCode    = open ? 7 : select(belowDefend, 6, 7)
p.lastAction = select(sold,          select(stillUncapped, 5, 4),
               select(unsafeNow,     waitCode,
               select(paidSinceCode, select(safeDef, strict ? 3 : 2, 2),
               select(locked,        1, 0))))
paidSinceCode = false
history[runCount % HISTORY_SIZE] = (block.timestamp, p.lastAction); runCount += 1

// keeper pay (D24)
day      = block.timestamp / 86400                                // UTC, public counters
eligible = runs[day][msg.sender] < 250                            // 5 cUSDC / 0.02
runs[day][msg.sender] += 1
if eligible: eligible = totalRuns[day] < 2500; totalRuns[day] += 1  // 50 cUSDC
fee = eligible ? select(keeperFund >= KEEPER_FEE, KEEPER_FEE, 0) : 0
// the share cost of the fee is public: f = (20_000 * R_up + 2^19 - 1) >> 19
fee = select(poolShares >= f, fee, 0)            // never let poolShares wrap
moved = cUSDC transfer of fee to msg.sender (also when 0)
poolShares -= select(moved > 0, f, 0);  keeperFund -= moved

lastTick = now; REFRESH_RATE; phase = 0; emit Ticked, KeeperPaid
```

The limits count completed runs, since whether a run was paid is secret.

**Between `tickSell` and `tickFinish`** (phase 4):

- Every token has moved and is booked: `stock`, `debt`, savings, `anchorPrice`,
  `lastSellAt`, `totalDebt`, `totalSavingsShares`, `poolShares` and the rate. The
  invariants of 4.6 and the solvency check of section 6 hold.
- Bad debt is not yet covered. The position may show debt with no stock and no
  savings. The reserve is untouched, and covering later moves no token.
- `lastAction` and the history still describe the previous tick, and
  `paidSinceCode` is still set. No fee has been paid.
- Owner and lender calls work as usual and cannot undo or repeat the sale. P4b
  reads the vault as it then is, so a repayment or deposit made in between can
  change the code and can stop a bad debt cover.
- Nobody can start another tick: `tickAccrue` reverts until `tickFinish` has run,
  which anyone may call at any time and which fails for no price or encrypted value.

The 10% and 5% of interest are booked at accrual (3); the vault has no separate
call for them.

Layer 1 and the sale do not run ACCRUE_BORROWER, so interest for the seconds since
P1 is later computed on the lowered debt. The plan is at most 120 seconds old, and
the difference comes out of the buffer.

Where the gate prototype differs (arithmetic in section 1.1 and `docs/decisions.md` D33, emergency judged before layer 1, code 6
condition, rounding of the lock limit, rate refresh only at the end, fee of 0.01),
this document is the rule.

### 4.5 Action codes and their text

| Code | When | Text on `/history` |
|---|---|---|
| 0 | Nothing to do | "All safe." |
| 1 | Profit lock | "Price rose — part of the gain was saved." |
| 2 | Debt reduced from savings | "Price fell — debt reduced from savings." |
| 3 | Same, only because of the strict target (D5) | "Long market close ahead or under way — vault made safer." |
| 4 | Capped sale | "Savings short — a small slice of shares sold while the market is open." |
| 5 | Emergency sale | "Emergency — shares sold to bring the vault back to safety, no penalty." |
| 6 | Below the normal defend health **and** the market is closed | "Danger — not enough savings and the market is closed." |
| 7 | Any other unsafe vault that must wait | "Not at target yet — the guardian will act as soon as the rules allow." |

### 4.6 Invariants that must hold between phases

"Between phases" means after every single transaction, including one whose plan is
never completed. Numbers are spec 6.8.

| 6.8 | Between phases |
|---|---|
| 1 | No phase sends anything to `msg.sender` except the keeper fee of the last one |
| 2 | Layer 1 leaves `stock` unchanged; only savings, debt and pool values move |
| 3 | Shares move only in `tickSell` (P4a), only with the market open then; at most 5% of the current stock unless HF < 1.05 then |
| 4 | No phase raises debt except the accrual in P1 |
| 5, 6 | Phases never borrow or change choices |
| 7 | No phase makes anything publicly decryptable, plan values included |
| 8 | pool cash + sum(debt) >= lender balances + reserve + keeper fund, up to the rounding of credits (about 6 ppm of what went into the pool; section 6 is the exact check); `totalShares <= capShares` |
| 9 | The reserve pays only in `tickFinish` (P4b); lender balances are never written down |
| 11 | An invalid price stops at P1 or makes the plan stale; no sale |
| 12 | Pause does not stop any phase or any owner call |

And, added by the split: `totalDebt` equals the sum of position debts; a plan is
completed at most once; `keeperFund` drops at most once per plan; `phase != 0`
never makes an owner, lender or pool call fail.

**Tests**

- **Required (D20):** an unsafe vault has a pending sale; the owner calls `repay`
  with tiny amounts between every phase, many times. The tick completes, shares are
  sold, no more than planned, than 5% (or the emergency amount), than the stock, or
  than clears the debt.
- Same with `deposit`, `borrow` (moves 0), and choice changes.
- Owner makes the vault safe before the last phase: nothing is sold.
- Owner lifts an emergency above 1.05: the sale is capped at 5%, or 0 during the
  cooldown with code 7.
- Any owner call cancels a pending lock; a lower price at settlement does too.
- Interrupt after each phase, continue with a **different** keeper: same result.
- Interrupt after each phase, wait 121 s: the next phase reverts, `tickAccrue`
  restarts, nothing was sold.
- After each phase, change one stale condition at a time: price invalid,
  unconfirmed or confirmed again, moved 201 bps (200 is allowed), market opened or
  closed, strict switched, `possiblyStale` set.
- Call each phase twice, and `tickAccrue` on a fresh plan: all revert.
- At phase 4, after 121 s and with an unusable price: `tickAccrue` reverts and
  `tickFinish` succeeds; a different keeper finishing is paid.
- Restart after layer 1 paid: savings are not used beyond the need, and the code
  of the completed tick is 2 or 3 even if the second plan paid nothing.
- Same position, safe and unsafe cases: identical call trace, events and token
  calls in every phase.
- One test per code 0 to 7.
- `withdrawSavings` (D27): below target gives 0; at target pays; zero debt pays
  with an unusable price, debt 1 does not; works while paused; gives 0 between
  accrual and layer 1, also after switching to a lower caution; pays again after
  `tickDefend` or after 121 s; never changes what a pending sale does.
- Keeper fee: once per completed tick, 0.02; 251st run of one address and 2501st
  run of the day unpaid; empty fund pays 0 and the tick still completes.

- Views (5.1): after a refused call `lastMoved` decrypts to 0 for the caller and
  cannot be decrypted by anyone else; a stranger cannot decrypt a history entry;
  the ring overwrites the oldest entry at run 289; `layer1Pending` is true only
  between `tickAccrue` and `tickDefend` of a fresh plan.

The contract tests are in `test/vault/`.
`sim/test/phases.test.ts` holds the plaintext versions of the sale, lock, expiry,
code and withdrawal cases, and `sim/test/savings.test.ts` those of
`withdrawSavings`.

## 5. Owner and lender calls

### openVault(encChoices)

Revert if already open. `CHECKPOINT`; set all amounts, `anchorPrice` and `lastSellAt` to 0;
`borrowSnap = borrowAcc`; `version = 0`, `phase = 0`; store choices (an index above 2 falls to Balanced
through the `select` default); `REFRESH_RATE`.
Changing choices later: owner only, `CHECKPOINT`, `ACCRUE_BORROWER`, store,
`version++`, `REFRESH_RATE`. All owner calls below revert `VaultNotOpen` without
a vault.

### deposit(encAmount)

No price is required to deposit.

```
CHECKPOINT; ACCRUE_BORROWER
(price, valid, confirmed, stale) = priceSource.read()
amt   = select(amount <= 1e10 - min(p.stock, 1e10), amount, 0)     // 10,000 shares
moved = cTSLAB confidentialTransferFrom(owner, vault, amt)
if valid && confirmed:                                              // a deposit itself never needs a price
    p.anchorPrice = select(moved > 0, max(p.anchorPrice, price), p.anchorPrice)
p.stock += moved
version++; REFRESH_RATE
```

### borrow(encAmount)

```
(price, valid, confirmed, stale) = priceSource.read()
require valid && confirmed && !stale
(cents, capped) = terms(price); require cents exists              // else NoClosingPrice
require !paused
CHECKPOINT; ACCRUE_BORROWER
owed = p.debt + amount
if capped:  within = owed <= (p.stock * (cents * 3)) / 1000        // public branch
else:       within = owed <= (p.stock * select_T(floor((cents*70 << 15) / T))) >> 15
fits = amount <= 1e13 && owed <= 1e13 && within                     // $10M per position
       && totalDebt + amount <= 1e14 && amount <= pool cash         // $100M pool
lent  = select(fits, amount, 0)                                     // all or nothing
moved = cUSDC transfer of lent to owner; burn(moved, pool cash) from poolShares
p.debt += moved;  totalDebt += moved
version++; REFRESH_RATE
```

The 60% limit of D14 is not computed: it cannot bind while every target is at
least 1.4, since the target then allows at most 50%.
The UI's "Max you can borrow" is the largest `amount` that fits.

### repay(encAmount)

No price. Never paused.

```
CHECKPOINT; ACCRUE_BORROWER
ask   = min(amount, p.debt)
moved = cUSDC confidentialTransferFrom(owner, vault, ask)
p.debt -= moved;  totalDebt -= moved;  poolShares += min(credit(moved), room)
version++; REFRESH_RATE
```

### withdrawStock(encAmount)

Keeps the target health of the chosen caution (D22), or the 30% cap while the
market is closed or closing (D38). **Never reverts because of the price.**

```
(price, valid, confirmed, stale) = priceSource.read()
usable = valid && confirmed && !stale                               // public
CHECKPOINT; ACCRUE_BORROWER
(cents, capped) = usable ? terms(price) : (none, false)
left = p.stock - min(amount, p.stock)
if no cents:  safe = p.debt == 0                                    // only a debt-free owner gets shares out
elif capped:  safe = p.debt <= (left * (cents * 3)) / 1000
else:         safe = p.debt * select(T) <= left * (cents * 70)
out   = select(amount <= p.stock && safe, amount, 0)
moved = cTSLAB transfer to owner
p.stock -= moved
version++
REFRESH_RATE
```

The anchor does not change.

### withdrawSavings(encAmount)

Owner only (the position of `msg.sender`). **Never paused.** Needs the target
health of the chosen caution, or no debt (D27); while the market is closed that
health is measured at `terms(price)`, the 30% cap does not apply, and without a
closing price only a debt-free owner is paid (D38). Never reverts because of the price,
the phase or the amount.

```
(price, valid, confirmed, stale) = priceSource.read()
usable = valid && confirmed && !stale                               // public
held   = pos.phase == 1 && !planIsStale(pos)                        // public: layer 1 still owed
CHECKPOINT; ACCRUE_BORROWER
value = value(p.savingsShares)
cents = usable ? terms(price).cents : none
if cents:  safe = p.debt * select(T) <= p.stock * (cents * 70)
else:      safe = p.debt == 0
out   = held ? 0 : select(safe, min(amount, value), 0)
moved = cUSDC transfer of out to the owner
burn(moved, value) from p.savingsShares and totalSavingsShares
version++
REFRESH_RATE
```

The transfer is made even when `out` is 0.

**Why the owner cannot dodge a layer 1 payment.** Layer 1 pays only below the guard
health, which is under the target for every caution, so an unsafe vault gets 0 by
the health check alone. The check could still be passed between accrual and layer 1
by switching to a lower caution, withdrawing, and switching back before
`tickDefend`. So in that window the call pays 0, whatever the choice. The window is
"accrued, layer 1 not run" (`phase == 1`). After layer 1 has run there is
nothing left to dodge.

Outside a tick an owner may lower the caution, withdraw and raise it again. That is
their choice to make: the next tick then sells shares where it would have used
savings.

### 5.1 What the website reads

**Amount moved.** `lastMoved[account]` is the handle of what the account's last
`deposit`, `borrow`, `repay`, `withdrawStock`, `withdrawSavings`, `supply` or
`withdrawSupply` actually moved (cTSLAB units for the two stock calls, micro-USD
otherwise). `allowThis` plus `allow(account)`. A refused call stores 0, so the
UI can say "nothing moved" without comparing balances. Every such call writes it,
whatever the amount. Store the handle that came out of the transfer or `select`;
never pick a different handle, or skip the write, because of an encrypted value.

**History.** Each completed run (P4b) writes `(timestamp, lastAction handle)` to a
ring of `HISTORY_SIZE = 288` entries per position (one day of 5 minute ticks) and
adds 1 to `runCount`. Each handle stays allowed to the owner. A run that stops at
P1 on an invalid price, or a plan that expires, writes nothing. No new FHE
operation is needed.

**Views.**

| View | Returns |
|---|---|
| `phaseOf(user)` | `phase` |
| `planStartedAt(user)` | `plan.startedAt`; meaningful while `phase != 0` |
| `layer1Pending(user)` | `phase == 1 && !planIsStale`: `withdrawSavings` would pay 0 (D27) |
| `planStale(user)` | `phase` 1 to 3 and `planIsStale`; false at phase 4 |
| `runCount(user)`, `historyAt(user, i)` | total runs; `(at, codeHandle)`, `i = 0` newest, `i < min(runCount, 288)` |
| `lastMoved(account)` | handle |
| `positionOf(user)` | `open`, `lastTick` and the handles of stock, debt, savings shares, anchor, the three choices, `lastSellAt`, `lastAction` |
| `lenderOf(account)` | balance handle |
| `currentRates()` | the three rate handles (borrow, lender normal, lender paused); readable only after the account was touched |
| `lenderPaused()` | public: `ledger.pendingIndex() >= lastCeiling`, so the paused lender tiers apply (D34) |
| `paused()` | pause flag |

Views return handles, never clear amounts; only an allowed account can decrypt
one. The rest the UI needs is already public elsewhere: price and flags
(`priceSource.peek`, `activeOverride`), session (the calendar, `forcedSession`),
the savings index (`ledger.index`), and the `Ticked` events.

**What an observer learns from these views: the times of calls, and nothing about
amounts.** `phase`, plan start and "layer 1 pending" follow from the calls and the
public price; the run count and timestamps follow from the `Ticked` events. The
handles are ciphertext references that change on every call or run whether or not
anything happened.

### supply(encAmount)

```
require !paused
ledger.accrue()
CHECKPOINT; ACCRUE_LENDER          // a new lender starts at balance 0, snapshot = lenderAcc
amt   = select(amount <= min(1e14 - min(1e14, totalSupplied), openRoom), amount, 0)
moved = cUSDC confidentialTransferFrom(lender, vault, amt)
balance += moved;  totalSupplied += moved;  poolShares += credit(moved)    // euint128
REFRESH_RATE
```

### withdrawSupply(encAmount)

Never paused.

```
ledger.accrue()
CHECKPOINT; ACCRUE_LENDER
out   = min(amount, balance, pool cash)
moved = cUSDC transfer of out to lender; burn(moved, pool cash) from poolShares  // euint128
balance -= moved;  totalSupplied -= moved
REFRESH_RATE
```

Pool shares are credited rounded down (up to about 6 ppm) while the lender's
balance records the full amount. A sole lender who takes everything back before
any interest has accrued can receive a few millionths less per unit supplied
(review F-4).

### accrueLender(addr)

Permissionless.

```
CHECKPOINT
if !l.known: stop                  // never supplied or withdrew: left alone, learns no rate
product = l.balance * (lenderAcc - l.snapshot) + l.carry      // euint128
i       = product >> 52
l.carry = product & (2^52 - 1)                                // kept for the next call
l.balance += i;  totalSupplied += i;  l.snapshot = lenderAcc
REFRESH_RATE                       // the lender may read the rates
```

The fraction is carried, so calling often takes nothing from the lender.

### seedKeeperFund(encAmount)

Only when `demoMode` (else `DemoOnly`); on mainnet the fund fills only from the 5%
share. `CHECKPOINT`; pull cUSDC from the caller; `keeperFund += moved`;
`poolShares += min(credit(moved), room)`; `REFRESH_RATE`. The testnet
deployment seeds 100 mock cUSDC (D28), labelled "demo seed" in
`docs/evidence/testnet-run.json` and on `/mainnet`.

Nobody can decrypt `keeperFund`, so `testnet-run.json` records an **estimate** and
says that it is one:

```
paidRuns  = completed runs within the public daily limits (250 per address, 2500 in total)
remaining = max(0, seed - 0.02 cUSDC * paidRuns)          // ignores the 5% income
runOutAt  = now + ceil(remaining / 0.02 / paidRunsPerDay) days
```

Record `paidRunsPerDay` next to the date. One keeper address at its limit is 250
(5 cUSDC a day), so the seed lasts it at least 20 days; ten or more addresses at
the 50 cUSDC total limit can empty it in 2 days. After that ticks keep running and
the fee is 0. `keeperFundEstimate` in `sim/src/pool.ts` computes this.

## 6. Solvency check (T-27, mock decryption)

Only tokens the vault **really holds or can really pull** count (D33):

```
tokens = vault's cUSDC balance + capShares * (pendingIndex - index) / 1e9      // what accrue() would send

tokens + sum(debt) >= sum(lender balances) + reserveFund + keeperFund + sum(value(savingsShares))
tokens             >= value(poolShares) + sum(value(savingsShares))
totalShares        <= capShares
```

The difference of the first line is the unbooked buffer (D10). The ledger pays for
`capShares`, so the vault also holds the yield of shares that do not exist, which
hides a shortfall. A check therefore subtracts that part and counts only the yield
of existing shares, as `sim/test/pool.test.ts` and the contract tests do. It holds
with the ledger accruing, out of funding, and across both switches (D34).

## 7. Open items

- **Live measurement.** Every HCU and gas figure in `docs/hcu-costs.md` comes from
  the local mock. Nothing has been measured on a live coprocessor.
- **To choose at deployment.** `capShares` of the ledger and how much to fund.
