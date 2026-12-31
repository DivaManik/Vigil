# HCU and gas of the vault

**These are local mock numbers.** They come from the FHEVM cleartext mock of Hardhat, which prices every
operation with its HCU table. Nothing here was measured on a live coprocessor: the chain does not report the HCU a
deployed call used.

The limits are those read from the `HCULimit` contract on BSC testnet (`docs/gates.md`): 20,000,000 HCU per
transaction and 5,000,000 of sequential depth. Margin is what is left of a limit.

Reproduce with `npx hardhat test nodejs test/vault/hcu.test.ts` (it raises the mock limits, so that a call
over the real ones would still be measured, and fails if any call is over).

| Function | Total HCU | Margin | Depth HCU | Margin | Gas |
|---|---:|---:|---:|---:|---:|
| `supply` (new lender) | 6,184,576 | 69.1% | 2,043,064 | 59.1% | 4,929,363 |
| `supply` | 8,393,640 | 58.0% | 4,259,128 | 14.8% | 5,553,628 |
| `withdrawSupply` | 8,635,640 | 56.8% | 4,259,128 | 14.8% | 5,423,569 |
| `accrueLender` | 4,556,480 | 77.2% | 3,129,064 | 37.4% | 2,756,309 |
| `openVault` | 2,051,512 | 89.7% | 536,000 | 89.3% | 3,006,597 |
| `setChoices` | 5,935,416 | 70.3% | 3,501,064 | 30.0% | 3,532,513 |
| `deposit` | 7,520,512 | 62.4% | 3,501,064 | 30.0% | 4,555,002 |
| `borrow` | 10,825,640 | 45.9% | 4,286,064 | **14.3%** | 6,363,727 |
| `repay` | 8,493,480 | 57.5% | 4,089,064 | 18.2% | 5,113,665 |
| `withdrawStock` | 8,623,576 | 56.9% | 4,159,064 | 16.8% | 5,217,773 |
| `withdrawSavings` | 10,004,576 | 50.0% | 4,147,064 | 17.1% | 5,858,436 |
| `seedKeeperFund` | 4,387,416 | 78.1% | 1,321,064 | 73.6% | 3,525,807 |
| `tickAccrue` | 5,935,416 | 70.3% | 3,501,064 | 30.0% | 3,233,882 |
| `tickDefend` | 11,359,768 | 43.2% | 2,843,000 | 43.1% | 6,478,702 |
| `tickLockPlan` | 6,838,480 | 65.8% | 2,203,000 | 55.9% | 3,911,556 |
| `tickSell` | **12,576,770** | **37.1%** | 3,756,000 | 24.9% | 8,339,747 |
| `tickFinish` | 6,935,960 | 65.3% | 1,288,000 | 74.2% | 5,794,578 |
| `borrow` (market closed) | 11,055,544 | 44.7% | 4,286,064 | **14.3%** | 6,214,437 |
| `withdrawStock` (market closed) | 8,522,480 | 57.4% | 3,563,064 | 28.7% | 4,815,200 |
| `withdrawSavings` (market closed) | 10,004,576 | 50.0% | 4,147,064 | 17.1% | 5,627,321 |

## The heaviest case

- Encrypted values never change a cost: every position takes the same operations. Only public conditions do
  (time passed since the last call, price flags, market session, demo mode).
- Each row is the highest figure over the calls of one run: every call at least 600 s after the one before,
  so that the checkpoint books interest; a profit lock, a fall under the strict target, a deeper fall, an
  emergency sale and a closed market; an open, confirmed price, so that both the lock and the sale are sized.
  It is the heaviest case found, not a proof that no other public path costs more.
- The largest total is `tickSell` (12.6M). The smallest depth margin is `borrow`, open or closed (14.3%).
- The three closed-market rows (D38) are one call each, after the tick of a closed market. The 30% test of a
  closed or pre-close loan divides the stock side and not multiplies the debt: the second form reached a
  depth of 4,651,064 (7.0% left).

## Why a tick is five transactions

The smallest margin of the five steps is 24.9% (depth of `tickSell`). Joining `tickSell` and `tickFinish`
would add their totals to about 19.5M, against a limit of 20M, so the steps stay apart (D35).

## What to check before a change

The owner and lender calls sit close to the depth limit (14% to 18%). An added encrypted operation on the
longest chain of one of them can put it over. Run the test above after any change to
`contracts/vault/`.
