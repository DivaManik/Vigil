// SPDX-License-Identifier: BSD-3-Clause-Clear
// GATE PROTOTYPE (G4). Not product code: no access control, state is seeded from plaintext, and the
// token and market are stand-ins. Its only job is to reproduce the FHE operation mix of spec 6.6/6.7
// so HCU can be measured.
pragma solidity 0.8.27;

import {FHE, ebool, euint8, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

contract ProtoToken is ERC7984, ZamaMultiChainConfig {
    constructor(string memory name_) ERC7984(name_, name_, "") {}

    function mint(address to, uint64 amount) external {
        _mint(to, FHE.asEuint64(amount));
    }
}

/// Stand-in for DemoMarketMaker: pays cUSDC for the cTSLAB it actually received.
contract ProtoMarket is ZamaMultiChainConfig {
    ProtoToken public immutable money;

    constructor(ProtoToken money_) {
        money = money_;
    }

    function settle(euint64 stockReceived, uint64 priceCents) external returns (euint64 paid) {
        euint128 value = FHE.div(FHE.mul(FHE.asEuint128(stockReceived), uint128(priceCents)), uint128(100));
        euint64 proceeds = FHE.asEuint64(FHE.div(FHE.mul(value, uint128(9950)), uint128(10_000)));
        FHE.allowTransient(proceeds, address(money));
        paid = _pay(proceeds);
    }

    /// Same payment with the spread folded into the public price first: one mul and one div, in euint64.
    function settleFolded(euint64 stockReceived, uint64 priceCents) external returns (euint64) {
        uint64 netPrice = (priceCents * 9950) / 10_000;
        return _pay(FHE.div(FHE.mul(stockReceived, netPrice), 100));
    }

    /// The same payment with no division: price folded into a 2^14 fixed-point factor.
    function settleShifted(euint64 stockReceived, uint64 priceCents) external returns (euint64) {
        uint64 factor = uint64((uint256((priceCents * 9950) / 10_000) << 14) / 100);
        return _pay(FHE.shr(FHE.mul(stockReceived, factor), 14));
    }

    function _pay(euint64 proceeds) private returns (euint64 paid) {
        FHE.allowTransient(proceeds, address(money));
        paid = money.confidentialTransfer(msg.sender, proceeds);
        FHE.allowTransient(paid, msg.sender);
    }
}

contract TickPrototype is ZamaMultiChainConfig {
    uint128 private constant LT_BPS = 7000;
    uint128 private constant EMERGENCY_BPS = 10_500;
    uint128 private constant YEAR_BPS = 10_000 * 365 days;
    uint128 private constant INDEX_SCALE = 1e9;
    uint64 private constant KEEPER_FEE = 10_000;

    ProtoToken public immutable stockToken;
    ProtoToken public immutable money;
    ProtoMarket public immutable market;

    // position
    euint64 public stock;
    euint64 public debt;
    euint64 public savingsShares;
    euint64 public anchorValue;
    euint8 public choiceTrigger;
    euint8 public choiceShare;
    euint8 public choiceCaution;
    euint8 public lastAction;
    uint64 public lastTick;

    // pool
    euint64 public totalDebt;
    euint64 public totalSupplied;
    euint64 public borrowAprBps;
    euint64 public pendingInterest;
    euint64 public lenderPot;
    euint64 public reserveFund;
    euint64 public keeperFund;

    // public market data
    uint64 public priceCents = 40_000;
    uint64 public ledgerIndex = 1e9;
    bool public sessionOpen = true;
    bool public nearClose;

    // carried between the split transactions
    ebool internal _safe;
    ebool internal _emergency;
    ebool internal _paidFromSavings;
    euint64 internal _sellStock;
    ebool internal _sold;

    constructor(ProtoToken stockToken_, ProtoToken money_, ProtoMarket market_) {
        stockToken = stockToken_;
        money = money_;
        market = market_;
    }

    function setMarket(uint64 priceCents_, bool open_, bool nearClose_) external {
        priceCents = priceCents_;
        sessionOpen = open_;
        nearClose = nearClose_;
    }

    function seed(uint64 stock_, uint64 debt_, uint64 savings_, uint64 anchor_, uint8 caution_) external {
        stock = _keep(FHE.asEuint64(stock_));
        debt = _keep(FHE.asEuint64(debt_));
        savingsShares = _keep(FHE.asEuint64(savings_));
        anchorValue = _keep(FHE.asEuint64(anchor_));
        choiceTrigger = _keep8(FHE.asEuint8(1));
        choiceShare = _keep8(FHE.asEuint8(1));
        choiceCaution = _keep8(FHE.asEuint8(caution_));
        lastAction = _keep8(FHE.asEuint8(0));
        totalDebt = _keep(FHE.asEuint64(600_000e6));
        totalSupplied = _keep(FHE.asEuint64(1_000_000e6));
        borrowAprBps = _keep(FHE.asEuint64(700));
        pendingInterest = _keep(FHE.asEuint64(0));
        lenderPot = _keep(FHE.asEuint64(0));
        reserveFund = _keep(FHE.asEuint64(10_000e6));
        keeperFund = _keep(FHE.asEuint64(100e6));
        lastTick = uint64(block.timestamp);
    }

    // ---- the whole of spec 6.6 in one transaction ----
    function tickAll() external {
        _accrue();
        _split();
        _guard();
        _sell();
        _lockAndFinish();
    }

    // ---- the same code, one phase per transaction ----
    function tickAccrue() external {
        _accrue();
    }

    function tickSplit() external {
        _split();
    }

    function tickGuard() external {
        _guard();
    }

    function tickSell() external {
        _sell();
    }

    function tickLock() external {
        _lockAndFinish();
    }

    /// Accrual written the way spec 6.6/6.7 reads it (accrue, then split, then refresh the rate).
    function accrueAsWritten() external {
        euint128 p = FHE.mul(FHE.asEuint128(debt), FHE.asEuint128(borrowAprBps));
        p = FHE.div(FHE.mul(p, uint128(block.timestamp - lastTick)), YEAR_BPS);
        euint64 interest = FHE.asEuint64(p);
        debt = _keep(FHE.add(debt, interest));
        totalDebt = _keep(FHE.add(totalDebt, interest));
        pendingInterest = _keep(interest);
        _split();
        _refreshRate();
    }

    // ---- phases ----
    function _accrue() internal {
        // Rate comes from the totals as they stood before this tick, which keeps the two chains apart.
        euint64 oldRate = borrowAprBps;
        _refreshRate();

        uint64 dt = uint64(block.timestamp) - lastTick;
        euint64 rateDt = FHE.mul(oldRate, dt);
        euint128 p = FHE.mul(FHE.asEuint128(debt), FHE.asEuint128(rateDt)); // enc x enc
        euint64 interest = FHE.asEuint64(FHE.div(p, YEAR_BPS));
        debt = _keep(FHE.add(debt, interest));
        totalDebt = _keep(FHE.add(totalDebt, interest));
        pendingInterest = _keep(FHE.add(pendingInterest, interest));
        lastTick = uint64(block.timestamp);
    }

    function _refreshRate() internal {
        euint128 used = FHE.mul(FHE.asEuint128(totalDebt), uint128(10_000));
        euint128 supplied = FHE.asEuint128(totalSupplied);
        ebool b1 = FHE.ge(used, FHE.mul(supplied, uint128(5000)));
        ebool b2 = FHE.ge(used, FHE.mul(supplied, uint128(8000)));
        borrowAprBps = _keep(
            FHE.select(b2, FHE.asEuint64(1200), FHE.select(b1, FHE.asEuint64(700), FHE.asEuint64(500)))
        );
    }

    function _split() internal {
        euint64 toReserve = _bps(pendingInterest, 1000);
        euint64 toKeeper = _bps(pendingInterest, 500);
        euint64 toLenders = FHE.sub(pendingInterest, FHE.add(toReserve, toKeeper));
        reserveFund = _keep(FHE.add(reserveFund, toReserve));
        keeperFund = _keep(FHE.add(keeperFund, toKeeper));
        lenderPot = _keep(FHE.add(lenderPot, toLenders));
        pendingInterest = _keep(FHE.asEuint64(0));
    }

    function _guard() internal {
        euint128 value = _valueOf(stock);
        bool tight = nearClose || !sessionOpen;

        ebool isCareful = FHE.eq(choiceCaution, 1);
        ebool isVery = FHE.eq(choiceCaution, 2);
        euint64 guardHf = _pick(isCareful, isVery, tight ? 16_000 : 14_000, tight ? 19_000 : 16_000, tight ? 21_000 : 18_000);

        euint128 weighted = FHE.mul(value, LT_BPS);
        euint128 debtWide = FHE.asEuint128(debt);
        ebool safe = FHE.ge(weighted, FHE.mul(debtWide, FHE.asEuint128(guardHf))); // enc x enc

        euint64 maxDebt = _pickEnc(
            isCareful,
            isVery,
            FHE.asEuint64(FHE.div(weighted, uint128(17_000))),
            FHE.asEuint64(FHE.div(weighted, uint128(20_000))),
            FHE.asEuint64(FHE.div(weighted, uint128(23_000)))
        );
        euint64 need = _satSub(debt, maxDebt);

        // layer 1: savings
        euint64 savingsValue = FHE.asEuint64(
            FHE.div(FHE.mul(FHE.asEuint128(savingsShares), uint128(ledgerIndex)), INDEX_SCALE)
        );
        euint64 pay = FHE.select(safe, FHE.asEuint64(0), FHE.min(need, savingsValue));
        savingsShares = _keep(FHE.sub(savingsShares, _toShares(pay)));
        debt = _keep(FHE.sub(debt, pay));
        totalDebt = _keep(FHE.sub(totalDebt, pay));
        euint64 rest = FHE.sub(need, pay);

        // layers 2 and 3: sell value = rest * target / (target - LT), so the sale really restores the target
        euint64 sellValue = _pickEnc(
            isCareful,
            isVery,
            _mulDiv(rest, 17_000, 10_000),
            _mulDiv(rest, 20_000, 13_000),
            _mulDiv(rest, 23_000, 16_000)
        );
        euint64 sellNeed = _mulDiv(sellValue, 100, priceCents);
        euint64 cap5 = _bps(stock, 500);
        ebool emergency = FHE.lt(weighted, FHE.mul(debtWide, EMERGENCY_BPS));
        euint64 amount = FHE.asEuint64(0);
        if (sessionOpen) {
            amount = FHE.select(safe, amount, FHE.min(sellNeed, FHE.select(emergency, stock, cap5)));
        }

        _safe = _keepBool(safe);
        _emergency = _keepBool(emergency);
        _paidFromSavings = _keepBool(FHE.gt(pay, 0));
        _sellStock = _keep(amount);
    }

    function _sell() internal {
        euint64 proceeds = _sellToMarket(_sellStock);
        euint64 repay = FHE.min(proceeds, debt);
        debt = _keep(FHE.sub(debt, repay));
        totalDebt = _keep(FHE.sub(totalDebt, repay));
        savingsShares = _keep(FHE.add(savingsShares, _toShares(FHE.sub(proceeds, repay))));
        _sold = _keepBool(FHE.gt(proceeds, 0));

        // bad debt: only once the shares are gone
        euint64 shortfall = _satSub(debt, FHE.asEuint64(_valueOf(stock)));
        euint64 cover = FHE.select(FHE.eq(stock, 0), FHE.min(shortfall, reserveFund), FHE.asEuint64(0));
        reserveFund = _keep(FHE.sub(reserveFund, cover));
        debt = _keep(FHE.sub(debt, cover));
        totalDebt = _keep(FHE.sub(totalDebt, cover));
    }

    function _lockAndFinish() internal {
        euint128 value = _valueOf(stock);
        euint64 trigger = _pick(FHE.eq(choiceTrigger, 1), FHE.eq(choiceTrigger, 2), 11_000, 12_000, 13_000);
        ebool up = FHE.ge(
            FHE.mul(value, uint128(10_000)),
            FHE.mul(FHE.asEuint128(anchorValue), FHE.asEuint128(trigger)) // enc x enc
        );
        ebool doLock = FHE.and(up, _safe);

        euint64 share = _pick(FHE.eq(choiceShare, 1), FHE.eq(choiceShare, 2), 2000, 3000, 5000);
        euint64 gain = _satSub(FHE.asEuint64(value), anchorValue);
        euint64 shared = FHE.asEuint64(
            FHE.div(FHE.mul(FHE.asEuint128(gain), FHE.asEuint128(share)), uint128(10_000)) // enc x enc
        );
        euint64 lockValue = FHE.select(doLock, shared, FHE.asEuint64(0));
        euint64 lockStock = FHE.min(_mulDiv(lockValue, 100, priceCents), stock);
        euint64 proceeds = _sellToMarket(lockStock);
        savingsShares = _keep(FHE.add(savingsShares, _toShares(proceeds)));
        anchorValue = _keep(FHE.select(doLock, FHE.asEuint64(_valueOf(stock)), anchorValue));

        euint8 code = FHE.select(_paidFromSavings, FHE.asEuint8(nearClose ? 3 : 2), FHE.asEuint8(0));
        code = FHE.select(_sold, FHE.select(_emergency, FHE.asEuint8(5), FHE.asEuint8(4)), code);
        if (!sessionOpen) code = FHE.select(_safe, code, FHE.asEuint8(6));
        lastAction = _keep8(FHE.select(doLock, FHE.asEuint8(1), code));

        euint64 fee = FHE.select(FHE.ge(keeperFund, KEEPER_FEE), FHE.asEuint64(KEEPER_FEE), FHE.asEuint64(0));
        keeperFund = _keep(FHE.sub(keeperFund, fee));
        FHE.allowTransient(fee, address(money));
        money.confidentialTransfer(msg.sender, fee);
    }

    // ---- helpers ----
    function _sellToMarket(euint64 amount) internal returns (euint64 proceeds) {
        FHE.allowTransient(amount, address(stockToken));
        euint64 moved = stockToken.confidentialTransfer(address(market), amount);
        stock = _keep(FHE.sub(stock, moved));
        FHE.allowTransient(moved, address(market));
        proceeds = market.settle(moved, priceCents);
    }

    function _valueOf(euint64 amount) internal returns (euint128) {
        return FHE.div(FHE.mul(FHE.asEuint128(amount), uint128(priceCents)), uint128(100));
    }

    function _mulDiv(euint64 a, uint64 m, uint64 d) internal returns (euint64) {
        return FHE.asEuint64(FHE.div(FHE.mul(FHE.asEuint128(a), uint128(m)), uint128(d)));
    }

    function _bps(euint64 a, uint64 bps) internal returns (euint64) {
        return _mulDiv(a, bps, 10_000);
    }

    function _toShares(euint64 amount) internal returns (euint64) {
        return _mulDiv(amount, uint64(INDEX_SCALE), ledgerIndex);
    }

    function _satSub(euint64 a, euint64 b) internal returns (euint64) {
        return FHE.sub(a, FHE.min(a, b));
    }

    function _pick(ebool second, ebool third, uint64 a, uint64 b, uint64 c) internal returns (euint64) {
        return _pickEnc(second, third, FHE.asEuint64(a), FHE.asEuint64(b), FHE.asEuint64(c));
    }

    function _pickEnc(ebool second, ebool third, euint64 a, euint64 b, euint64 c) internal returns (euint64) {
        return FHE.select(third, c, FHE.select(second, b, a));
    }

    function _keep(euint64 v) internal returns (euint64) {
        FHE.allowThis(v);
        return v;
    }

    function _keep8(euint8 v) internal returns (euint8) {
        FHE.allowThis(v);
        return v;
    }

    function _keepBool(ebool v) internal returns (ebool) {
        FHE.allowThis(v);
        return v;
    }
}
