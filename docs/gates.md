# Feasibility gates G1 to G6

Stage 1, run on 2026-12-26 with no transaction sent to any network. On 2026-12-27 the owner
allowed the live checks on BSC testnet: see "Live checks on chain 97". Later the
same day the product was deployed to chain 97 and run once (`docs/runbook.md`,
`docs/evidence/testnet-run.json`); "Still untested" below is as of the live checks.

"Local mock" means the FHEVM cleartext mock of `@fhevm/hardhat-plugin-v3`. "Fork"
means a local copy of BSC testnet state. "Read-only" means `eth_call` against a public
RPC. Neither the mock nor the fork is the live coprocessor.

## Summary

| Gate | What it asks | Status |
|---|---|---|
| G1 | Encrypted contract works and the user can decrypt | PASS on the local mock and live on chain 97 |
| G2 | Test TSLAB can be obtained, wrapped and unwrapped | PASS on a fork and live |
| G3 | USDC mock and cUSDC wrapper work | PASS on a fork and live, the cUSDC balance decrypted |
| G4 | A tick fits the HCU limits | **The spec's tick FAILS.** A split with the D33 arithmetic PASSES on the local mock. Three transactions fit with under 12% margin; the tick has five. The prototype steps also passed live |
| G5 | Venus price can be read and staleness detected | Price read PASS (read-only). Stale detection on testnet **FAIL**; the spec section 16 fallback applies |
| G6 | A guest gets gas and test TSLAB | PASS on a fork. Live part **DEFERRED** |

## Live checks on chain 97, 2026-12-27

`node scripts/live-gates.ts` ran items 1 to 7 of the list below with throwaway prototype
contracts and mock tokens. **Nothing of the product was deployed.** Every hash, gas figure
and observed value is in `docs/evidence/live-gates.json`.

| Item | Check | Result | Seen on chain 97 | A transaction |
| --- | --- | --- | --- | --- |
| 1 | Versions, HCU limits, allowlist | PASS | versions as in "Chain facts", 20M and 5M, allowlist off | reads only |
| 3 | Five tick steps (D35) | PASS | all five succeeded under the live `HCULimit` | [`0x8c5434a1`](https://testnet.bscscan.com/tx/0x8c5434a1355986d1f34b9cffc29909d7e174d52af4e04defb9f798451ad0a90d) |
| 3 | Joined plans and settle steps | PASS | both succeeded (mock HCU 17.8M and 17.7M of 20M) | [`0x937abd43`](https://testnet.bscscan.com/tx/0x937abd43a202427238bee3f4f32c2919841249bc23991fb1d2779fc427a48f68) |
| 2 | Relayer input and user decryption, `@fhevm/sdk` | PASS | sent 7, decrypted 7 | [`0xbfd59608`](https://testnet.bscscan.com/tx/0xbfd59608016341ef6b606ae6424d8bd573ad589fee972b559919f4704e45ed04) |
| 2 | The same through `@zama-fhe/sdk` | PASS | sent 7, decrypted 7 (from Node, not a browser) | [`0x2b0ea2da`](https://testnet.bscscan.com/tx/0x2b0ea2da259f5d109e2b3ecb00a82eee9631b4b5cd7d231604a441d81882b473) |
| 4 | Transfers from a computed handle | PASS | decrypted 2,500,000 units, as expected | [`0x9537dc66`](https://testnet.bscscan.com/tx/0x9537dc66ebc8009b41e1bf628492a639067477965f8ed32ea9d10a52782b8484) |
| 6 | Wrap into the official cUSDCMock | PASS | wrapped and decrypted 1,000 cUSDC | [`0xe3456c95`](https://testnet.bscscan.com/tx/0xe3456c95055ee470a746987ad01dfb7d24a51945217ac4e4a822f8af9052a9e4) |
| 5 | TSLAB faucet, wrap, unwrap | PASS | 10 wrapped, 5 returned by `finalizeUnwrap` | [`0xd6a02ded`](https://testnet.bscscan.com/tx/0xd6a02dedfd9602726b36f85b8d673ff410a3a1d125c2246591c1c423ef5bd6d6) |
| 5 | USDCMock mint, wrap, unwrap | PASS | 1,000 wrapped, 500 returned | [`0x449ee793`](https://testnet.bscscan.com/tx/0x449ee793aa69a950e8c4f8bba73bec7f3bcdb6e94b2d5841f908749bd68362bb) |
| 7 | Venus price and `VenusPriceSource` | PASS | 400.00; 480.00 with the 120% override | [`0x0dcee63b`](https://testnet.bscscan.com/tx/0x0dcee63be051e1953a5f6483f9140b83d623c5fd9b4db8a8bc37289419c40879) |
| 8 | Guest grant from the website | PASS | one grant from the hosted site on 2027-01-02, later than the run below | [`0x7a3e2a4b`](https://testnet.bscscan.com/tx/0x7a3e2a4b496e8a29367fc368ceba14c6ebc9e0782f586104b08fad038719e22a) |

**Cost.** 69 transactions, 56,833,589 gas at 0.1 gwei, **0.005683 tBNB**. The wallet held
0.150356 tBNB before and 0.144673 after.

**Script faults on the first run**, fixed and rerun. None was a contract or chain failure.

- `@fhevm/sdk` 0.14.9 refused chain 97 before anything was sent: it verifies the FHE public
  key against `KMSGeneration` on Ethereum Sepolia and needs `options.keyVerification`.
  `deploy/lib/fhe.ts` now sets it. The deployment and evidence scripts use the same function.
- `decryptValues` returns `ClearValue` objects, which were passed to `BigInt`.
- The price check recorded a failure because the RPC answered from a node one block behind.
  The read is now made at the override's block. The override and its end were sent again.
- The script did not exit after the last check.

### Gas of the tick, live against the mock

`TickD33` prototype, the same contracts and calls on both.

| Step | Live gas | Mock gas | Live / mock | tBNB | Transaction |
| --- | ---: | ---: | ---: | ---: | --- |
| tickAccrue | 1,128,846 | 3,359,814 | 0.34 | 0.000113 | [`0x2c347ae7`](https://testnet.bscscan.com/tx/0x2c347ae79fb19f3b83c522818a8fc6ad4152e59fb4af21c88076529e01b07185) |
| tickDefend | 2,139,864 | 6,481,119 | 0.33 | 0.000214 | [`0xf2fa6636`](https://testnet.bscscan.com/tx/0xf2fa6636f335b102b5ebdb10a2ed5c4f74d84213f16d8f9a6145d02e93c16499) |
| tickLockPlan | 967,740 | 2,973,960 | 0.33 | 0.000097 | [`0x2e76a4ac`](https://testnet.bscscan.com/tx/0x2e76a4ac55b2f4aa9a872187a48333a20a73fd78e1c053bfa5cb9b48d584a8f3) |
| tickSell | 2,201,674 | 5,090,187 | 0.43 | 0.000220 | [`0x56d31fa5`](https://testnet.bscscan.com/tx/0x56d31fa5822b3d6cdf659aa4546743770867e1550abc972a1510be8504d492a6) |
| tickFinish | 2,820,654 | 7,640,806 | 0.37 | 0.000282 | [`0x8c5434a1`](https://testnet.bscscan.com/tx/0x8c5434a1355986d1f34b9cffc29909d7e174d52af4e04defb9f798451ad0a90d) |
| tickPlans | 3,025,491 | 9,274,966 | 0.33 | 0.000302 | [`0x44670960`](https://testnet.bscscan.com/tx/0x446709608155c686020007b4d26d479ee1b61fe27cb3951b35b22044781582f4) |
| tickSettle | 4,504,892 | 11,370,440 | 0.40 | 0.000450 | [`0x937abd43`](https://testnet.bscscan.com/tx/0x937abd43a202427238bee3f4f32c2919841249bc23991fb1d2779fc427a48f68) |

The five steps used 9,258,778 gas against 25,545,886 on the mock: **0.36**, or 0.33 to 0.43
by step. The fork as chain 97 gave exactly the live gas for all eight tick transactions.
(The earlier "1.9 times" compared whole checks, deployments of the prototypes included.)

### tBNB for the deployment and a 24 hour run, redone

At 0.1 gwei. **Ceiling** is the mock gas of the vault. **Scaled** multiplies the mock gas of
FHE transactions by 0.36. It is a projection from the prototype: `VigilVault` has not run
on testnet.

| Item | Scaled | Ceiling |
| --- | ---: | ---: |
| Deployment and seeds | 0.0028 | 0.0030 |
| Evidence run | 0.0087 | 0.0146 |
| Keeper, 24 h, 1 vault, price unchanged (17.7 ticks) | 0.018 | 0.048 |
| Keeper, 24 h, 1 vault, price moves hourly (52.7 ticks) | 0.051 | 0.142 |
| Keeper, 24 h, 1 vault, price moves every 5 minutes (170.6 ticks) | 0.166 | 0.457 |
| **Deployment, evidence run and 24 h, hourly moves** | **0.063** | **0.160** |

The deployment uses the fork-as-chain-97 gas, except `pool.supply`, `keeper.seed` and
`pool.revoke`, which were only measured on the mock. The wallet's 0.1447 tBNB covers
deployment, evidence run and 24 hours at hourly price moves on the scaled figures. It does
not cover 5 minute moves (0.18), nor the ceiling at hourly moves (0.16).

### Still untested

- `VigilVault` and everything of the product on testnet: deployment, its five tick steps,
  its real gas, the keeper, the 24 hour run, source verification.
- The HCU each live transaction used. Success shows it was within the limits, no more.
- Decryption of a tick's results: the prototype's outputs were not read back, so that the
  live coprocessor computes the tick correctly is not shown.
- The website in a browser against the relayer, and the guest grant (item 8), in that run.

## Versions and template

| Item | Version |
|---|---|
| Node / npm | 22.24.0 (`.nvmrc`) / 10.9.9, in WSL2 Ubuntu 24.04 |
| Hardhat | 3.25.0 |
| `@fhevm/solidity` | 0.14.9 |
| `@fhevm/hardhat-plugin-v3` | 0.14.2 |
| `@fhevm/sdk` | 0.14.9 |
| OpenZeppelin confidential-contracts / contracts | 0.5.3 / 5.6.1 |
| solc | 0.8.27, `cancun`, optimizer 200 |
| viem / TypeScript | 2.58.15 / 6.0.3 |
| forge-std | 1.16.2 (`bf647bd6`) |

**Template: Hardhat**, based on `zama-ai/fhevm-hardhat-template` at commit `6243e615`
(2026-12-16, Hardhat 3 and FHEVM 0.14). The spec needs `npm test`, coverage, and
TypeScript deploy, keeper, web and simulation code, and the plugin meters HCU. The
Foundry template was not tried. The config was adapted, not copied whole.

The Zama skills repository (`zama-ai/skills`, commit `4d94cc0e`) was cloned to a
temporary folder and read. Nothing from it was installed into the project.

## How to reproduce

```
source scripts/wsl-env.sh
npx hardhat test nodejs test/gates/*.ts
```

Last full run 2026-12-26T14:03Z: 34 passing, fork block 150739505. One test file,
`G4-hcu-d33.test.ts`, gained two cases afterwards and was rerun alone: 7 passing.

Two things to know when rerunning on this machine:

- The local chain clock can lag the wall clock by about 30 s on a slow drive, which
  makes a decrypt permit fail with `CleartextErrorStartTimestampInFuture`. The tests
  move the block time forward before decrypting.
- Two Hardhat runs at once in the same folder can collide in the build cache. Rerun.

## Chain facts (read-only)

RPC `https://bsc-testnet-rpc.publicnode.com`, chain id 97, block 150728524 and later.

| Host contract | Address | Version |
|---|---|---|
| ACL | `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` | 0.5.0 |
| FHEVMExecutor | `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` | 0.6.0 |
| InputVerifier | `0xDd378841F0125656b97818d9d371e1027Df4c424` | 0.2.0 |
| KMSVerifier | `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` | 0.4.0 |
| HCULimit | `0x7bDfa66E82659de3e47C6bc69E97B82f7142441E` | 0.5.0 |

- `getMaxHCUPerTx()` = 20,000,000. `getMaxHCUDepthPerTx()` = 5,000,000.
- The local mock's host contracts report the same versions and limits (tested).
- `isAllowlistActivated()` = false at block 150729768. The switch exists, so governance
  could require callers to be allowlisted. Check this before mainnet.
- `GET https://relayer.testnet.zama.org/v2/keyurl` returned HTTP 200.

## G1: encrypted counter and user decryption

- `contracts/prototypes/GateCounter.sol`, `test/gates/G1-counter.test.ts`.
- Local mock: adds encrypted 5 and 2, the caller decrypts 7, a stranger is refused.
- Live on chain 97: PASS, through `scripts/live-gates.ts`. `scripts/g1-testnet.ts` itself was
  not run.

## G2: TSLAB faucet, wrap, unwrap

`test/gates/G2G3-wrap.fork.test.ts`, on a fork.

- TSLAB `0x10d63B1203E5A0719AbbE927C8BFc87135b2F129`: 18 decimals, code size 2364 bytes,
  total supply about 1e72, `owner()` reverts.
- `faucet(uint256)` works from two different addresses, 100e18 each.
- The OpenZeppelin wrapper has 6 decimals and rate 1e12. Wrapped 10,000,000 units and
  unwrapped 5,000,000 (burn, public decryption of the amount, `finalizeUnwrap`).
- The same on live testnet: PASS (see "Live checks on chain 97").

## G3: USDC mock and cUSDC

Same file, on a fork.

- USDCMock `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`: 6 decimals, public mint capped at
  1,000,000e6 per call (`MintAmountExceedsMax`).
- Our own wrapper over it: rate 1, wrapped 1,000,000,000 and unwrapped 500,000,000.
- Official cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78`: underlying is USDCMock,
  rate 1, registry `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43` reports it valid. A wrap of
  1000e6 succeeded and left a nonzero balance handle, which cannot be decrypted on a fork.
- Live: PASS for the official cUSDC wrap and balance decryption, and for wrap and unwrap of
  USDCMock through our own wrapper.

## G4: HCU

### Read this first

All numbers in this section are **local mock numbers** against the limits read on chain (the
live run is in "Live checks on chain 97"). The cost of
every operation comes from the price table shipped with the plugin. **No cost has been
measured on the live coprocessor.** The assumed operations are all those the tick
uses: trivial encryption; `add`, `sub`, `mul`, `div`, `shr`, `min`, `eq`, `lt`, `le`,
`gt`, `ge`, `and`, `or`, `not`, `select` on `euint8`, `euint64`, `euint128` and `ebool`;
and the operations inside ERC-7984 transfers. `total` is HCU per transaction (limit
20M), `depth` the longest dependent chain (limit 5M). Depth restarts in a new
transaction.

### The spec as written: FAIL

Encrypted divisions and `euint128` (`TickPrototype.sol`, `G4-hcu.test.ts`). Rejected at the
real limits, then measured with limits raised:

| Transaction | total | depth |
|---|---|---|
| `tickAll` | 67,834,592 | 23,893,544 |
| section 16 fallback: `tickGuard` | 24,735,800 | 8,995,192 |
| section 16 fallback: `tickLock` | 20,840,056 | 13,747,320 |

The section 16 fallback (accrue, guard, lock) is not enough either.

### With the D33 arithmetic, as it stands now

`TickD33.sol`, `G4-hcu-d33.test.ts`: the corrected bounds and rounding of `vault-spec.md`
1.1 and 4.4 (as of commit `70ba865`), and the real `DemoMarketMaker.sell`. Heaviest case
measured (sale after savings, strict target), worst case that the ledger index has
moved, so `yieldOwed` is updated in every transaction. Measured again on 2026-12-27 with
the buyer's quote as multiply and shift (commit `69e4b99`).

**Three transactions (D33): fit, not used.** `tickSettle` is total 17,658,346 (11.7%
margin) and depth 4,495,000 (10.1%), and `tickPlans` has 10.8% of the total left. Before
`69e4b99` `tickSettle` was over the depth limit.

**Splits that fit**, with the sale and the vault's stock and debt update in one
transaction, as spec 4.4 requires:

| Transaction | total (margin) | depth (margin) |
|---|---|---|
| accrue | 7,301,352 (63.5%) | 3,501,064 (30.0%) |
| plans (defend and lock plan), 4-tx split only | 17,848,088 (**10.8%**) | 3,184,000 (36.3%) |
| defend, 5-tx split only | 12,210,672 (38.9%) | 2,843,000 (43.1%) |
| lock plan, 5-tx split only | 5,637,416 (71.8%) | 2,203,000 (55.9%) |
| re-check, sale, stock and debt update (P4a) | 11,886,450 (40.6%) | 3,318,000 (33.6%) |
| bad debt, code, keeper pay (P4b) | 8,151,928 (59.2%) | 1,326,032 (73.5%) |

- **Four transactions** fit, but `tickPlans` keeps only 10.8% of the total limit, under
  the 15% target.
- **Five transactions** keep at least 30.0% on both limits in every step of the prototype.
- **Decided (D35): five.**

### In the real vault

`docs/hcu-costs.md` has every function of `VigilVault` (local mock). The five tick steps
keep at least 24.9% on both limits. Joining steps would not keep 20%: defend and lock plan
add up to about 18.2M total, sale and finish to about 19.5M. So the tick stays at five.

### What the prototype did not measure

These are in the final `vault-spec.md` (commit `7c715c4`) or the pushed ledger
interface and are **not** in any number above. They are part of the real vault's numbers.

- The second lender rate (paused yield, D34) and the `accruing()` read.
- The limit on new shares.
- `ledger.accrue` moving cUSDC inside a transaction. One ERC-7984 transfer measured
  alone costs 586,032 total and 369,000 depth.
- Savings credits divided by the index rounded up, as newly worded.
- `supply` and `withdrawSupply`, and every non-tick function.
- Gas. Mock gas is not representative.

### Earlier measurements (history, superseded)

| Variant | Result |
|---|---|
| Rearranged spec arithmetic, 3 tx (`TickOptimized.sol`) | largest 18.14M total, 4.55M depth |
| Decided rules with divisions, 5 tx (`TickDecided.sol`) | largest 14,886,320 / 4,880,000; sum 38,135,602 |
| Multiply and shift, before D20 (`TickCheap.sol`) | 2 tx, at least 19.4% margin |
| Final phases, prototype arithmetic, stand-in buyer (`TickPhases.sol`) | 3 tx, settle 15,159,122 / 4,126,000 |
| Same with the real buyer (`TickPhasesBuyer.sol`) | settle 16,910,218 / 4,957,000 (0.9% depth margin) |
| Same, buyer quote as multiply and shift (`ProtoBuyerShift.sol`) | settle 16,229,218 / 4,276,000 |

- An unfunded buyer costs the same as a funded one, and the shares come back (tested).
- `DemoMarketMaker` computes its quote with `FHE.div`. Multiply and shift saves 681,000
  of depth in the settle path. This is a suggestion for its owner; the contract was not
  changed.
- Three rate tiers cost 2,744,256 against 1,720,192 for two. Three were kept.

## G5: Venus oracle

Read-only, testnet block 150731401 (timestamp 1798290168):

```
R=https://bsc-testnet-rpc.publicnode.com
cast call 0x3cD69251D04A28d887Ac14cbe2E14c52F3D57823 'getPrice(address)(uint256)' 0x10d63B1203E5A0719AbbE927C8BFc87135b2F129 -r $R
cast call 0x3cD69251D04A28d887Ac14cbe2E14c52F3D57823 'getTokenConfig(address)((address,address[3],bool[3],bool,bool))' 0x10d63B1203E5A0719AbbE927C8BFc87135b2F129 -r $R
```

- The oracle is a proxy. Its implementation `0x42d122e8bb9ccbe950f8b04a8c5909dbe14be819` is
  `ResilientOracle`, exact match on Sourcify. It has `getPrice(address)` and no timestamp
  or `latestRoundData`.
- `getPrice(TSLAB)` = 400e18, not paused.
- The main oracle `0x7F00af2f30a55e79311392C98fBBfA629D19b3A5` (not verified on Sourcify)
  holds a directly set price: `prices(TSLAB)` = 400e18, its feed config for TSLAB is all
  zero, and there is no pivot or fallback oracle.
- **So staleness cannot be detected on testnet.** A contract that reads this price cannot
  tell when it was set. Spec section 16 applies: our own checks. Decision D3's stale
  heuristic is switched off on testnet.

Mainnet, read-only, block 141605214, `https://bsc-rpc.publicnode.com`, for comparison:

- TSLAB `0x5b1910eAaD6450E50f816082Aa078C41F10C292f`, price 392.10 (`392101897720122011920`).
- Main oracle `0x9E6928Ec418948ceb9f1cd9872fD312b13D841D0`, feed
  `0x63950C265e7CDB4016bA60C288c46291C0148ce2`, maximum age 3800 s.
- Pivot `0x04480f1Ba2252CDF89deB022B58d0a03d1B4cF91`, feed
  `0xe1bc21701Bc8FFa39DaecDb8f58263C1d5e1c0bc`, maximum age 3900 s.

## G6: guest faucet

- `prototypes/guest-faucet/route.ts`, `test/gates/G6-guest-faucet.fork.test.ts`, on a fork.
- A new wallet got 4,000,000,000,000,000 wei and 10 TSLAB. Then: 429 for the same wallet,
  429 for the same IP, 400 for a bad address, 503 when the faucet wallet is empty.
- TSLAB's faucet mints to the caller, so a grant takes three transactions.
- The prototype keeps its rate limit in memory, which does not survive serverless
  restarts. The website needs a shared store.
- **DEFERRED:** a funded server wallet and a real grant.

## Check first on testnet, once deployment is allowed

Items 1 to 7 passed on 2026-12-27 (above). Item 8 is open.

1. Contract versions, both HCU limits and `isAllowlistActivated()` again.
2. `scripts/g1-testnet.ts`: deploy, encrypted input through the relayer, user decryption.
   Then the same through `@zama-fhe/sdk`, which the website uses.
3. **The heaviest tick steps as real transactions** (plans or defend, and P4a). The live
   HCULimit enforces the limits, so a revert shows that the mock prices are wrong. Record
   gas and tBNB cost per step.
4. A transfer from a computed handle between two of our contracts, and that each user can
   decrypt their own balances afterwards.
5. TSLAB faucet and USDCMock mint still open. One wrap and one unwrap of each, including
   public decryption and `finalizeUnwrap`.
6. Wrap into the official cUSDCMock and decrypt the balance.
7. `getPrice(TSLAB)` still answers, and `VenusPriceSource` behaves as tested.
8. One guest faucet grant from the deployed website.

## Problems found in the spec

1. **The tick does not fit one transaction**, nor the spec's three-way split, and D33's
   three transactions fit only with under 12% margin. Spec, keeper and website text that
   says three steps needs updating.
2. **The arithmetic of spec 6.2 is not affordable.** D33 replaced `euint128` and divisions
   with bounded `euint64`, multiply and shift.
3. **Planned sale too small.** Computing the sale as the stock for the remaining debt
   under-sells. Resolved by D12.
4. **Money custody** was not defined. D33 settles it: the vault holds the cUSDC and keeps
   share accounts. Still to handle in the vault:
   - a confidential transfer that cannot be paid moves 0 without reverting, so always
     use the returned amount;
   - total shares must stay within the ledger's `capShares`, including sale proceeds that
     enter savings, or credited yield is unbacked. Prefer input limits and a supply cap
     over an encrypted check in every tick;
   - `vault-spec.md` section 3 describes `yieldOwed` and `harvest()`, while
     `ITBillLedger.accrue()` sends the cUSDC itself. They should agree.
5. **Invariant "no `makePubliclyDecryptable` anywhere"** cannot hold for the standard
   ERC-7984 wrapper: `unwrap` of cTSLAB uses it, and the amount is public by design. State
   the invariant as applying to the vault.
6. **Package versions.** npm `latest` of `@fhevm/solidity` is 0.13.4, which has no chain 97
   config; 0.14.9 is published under `next`. OpenZeppelin confidential-contracts 0.5.3
   declares `@fhevm/solidity` 0.11.1 as its peer, so `package.json` overrides it: outside the
   declared range, tested on the mock only. `@zama-fhe/sdk` 3.10.0 pins `@fhevm/sdk` 0.13.9;
   it ships its own testnet preset, but live compatibility was not tested.

## What blocks the next stage

- Nothing blocks writing the vault. `IVigilVault.sol` is being written.
- G6 and the product itself wait for the owner to allow deployment.
- The five or four transaction split should be decided before the keeper and website
  are finished.
