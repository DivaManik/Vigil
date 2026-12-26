// SPDX-License-Identifier: BSD-3-Clause-Clear
// GATE PROTOTYPE (G4, second measurement). Not product code: no access control, state seeded from
// plaintext, stand-in token and market. It carries the operation mix of spec 6.6/6.7 as changed by the
// decided rules D2, D4, D5, D7, D9, D10, D12, D13 and D15 to D18, using euint64 where the spec 6.2
// bounds keep a product below 2^64 and euint128 for interest.
pragma solidity 0.8.27;

import {FHE, ebool, euint8, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ProtoToken, ProtoMarket} from "./TickPrototype.sol";

contract TickDecided is ZamaMultiChainConfig {
    uint128 private constant DEN = 10_000 * 365 days;
    uint64 private constant SCALE = 1e6;
    uint64 private constant COOLDOWN = 30 minutes;
    uint64 private constant KEEPER_FEE = 10_000;

    ProtoToken public immutable stockToken;
    ProtoToken public immutable money;
    ProtoMarket public immutable market;

    // position
    euint64 public stock;
    euint64 public debt;
    euint64 public savingsShares;
    euint64 public anchorPrice; // D15: cents per share
    euint64 public lastSaleAt; // D13
    euint64 public borrowSnap; // D7
    euint8 public choiceTrigger;
    euint8 public choiceShare;
    euint8 public choiceCaution;
    euint8 public lastAction;

    // pool
    euint64 public totalDebt;
    euint64 public totalSupplied;
    euint64 public borrowApr;
    euint64 public lenderApr;
    euint64 public borrowAcc; // D7
    euint64 public lenderAcc; // D7
    euint64 public pendingInterest;
    euint64 public reserveFund;
    euint64 public keeperFund;
    uint64 public lastCheckpoint;

    // public market data (stand-ins for IPriceSource and IUsEquityCalendar)
    uint64 public priceCents = 40_000;
    bool public confirmed = true;
    bool public possiblyStale;
    bool public sessionOpen = true;
    bool public strictTarget;
    uint64 public ledgerIndex = 1e6;

    // carried between transactions
    ebool private _safe;
    ebool private _emergency;
    ebool private _paidFromSavings;
    ebool private _strictOnly;
    ebool private _stillShort;
    ebool private _doLock;
    ebool private _soldForDebt;
    euint64 private _defendStock;
    euint64 private _lockStock;

    constructor(ProtoToken stockToken_, ProtoToken money_, ProtoMarket market_) {
        stockToken = stockToken_;
        money = money_;
        market = market_;
    }

    function setMarket(uint64 price_, bool confirmed_, bool stale_, bool open_, bool strict_) external {
        priceCents = price_;
        confirmed = confirmed_;
        possiblyStale = stale_;
        sessionOpen = open_;
        strictTarget = strict_;
    }

    function seed(uint64 stock_, uint64 debt_, uint64 savings_, uint64 anchorPrice_) external {
        stock = _keep(FHE.asEuint64(stock_));
        debt = _keep(FHE.asEuint64(debt_));
        savingsShares = _keep(FHE.asEuint64(savings_));
        anchorPrice = _keep(FHE.asEuint64(anchorPrice_));
        lastSaleAt = _keep(FHE.asEuint64(0));
        borrowSnap = _keep(FHE.asEuint64(0));
        choiceTrigger = _keep8(FHE.asEuint8(1));
        choiceShare = _keep8(FHE.asEuint8(1));
        choiceCaution = _keep8(FHE.asEuint8(0));
        lastAction = _keep8(FHE.asEuint8(0));
        totalDebt = _keep(FHE.asEuint64(600_000e6));
        totalSupplied = _keep(FHE.asEuint64(1_000_000e6));
        borrowApr = _keep(FHE.asEuint64(700));
        lenderApr = _keep(FHE.asEuint64(450));
        borrowAcc = _keep(FHE.asEuint64(0));
        lenderAcc = _keep(FHE.asEuint64(0));
        pendingInterest = _keep(FHE.asEuint64(0));
        reserveFund = _keep(FHE.asEuint64(10_000e6));
        keeperFund = _keep(FHE.asEuint64(100e6));
        lastCheckpoint = uint64(block.timestamp);
    }

    // ---- single steps, one per transaction ----
    function tickAccrue() external {
        _accrue();
    }

    function tickDefend() external {
        _planDefend();
    }

    function tickLockPlan() external {
        _planLock();
    }

    function tickExecute() external {
        _execute();
    }

    function tickFinish() external {
        _finish();
    }

    // ---- candidate groupings ----
    function tickPlan() external {
        _planDefend();
        _planLock();
    }

    function tickSettle() external {
        _execute();
        _finish();
    }

    /// Occasional, not part of every tick: D10 books only the 10% and the 5%.
    function tickSplit() external {
        reserveFund = _keep(FHE.add(reserveFund, FHE.div(FHE.mul(pendingInterest, 1000), 10_000)));
        keeperFund = _keep(FHE.add(keeperFund, FHE.div(FHE.mul(pendingInterest, 500), 10_000)));
        pendingInterest = _keep(FHE.asEuint64(0));
    }

    // ---- tier count comparison (D9 strict >) ----
    function refreshThreeTiers() external {
        _refreshRate();
    }

    function refreshTwoTiers() external {
        ebool high = FHE.gt(
            FHE.mul(FHE.asEuint128(totalDebt), uint128(10_000)),
            FHE.mul(FHE.asEuint128(totalSupplied), uint128(8000))
        );
        borrowApr = _keep(FHE.select(high, FHE.asEuint64(1200), FHE.asEuint64(500)));
        lenderApr = _keep(FHE.select(high, FHE.asEuint64(700), FHE.asEuint64(325)));
    }

    // ---- steps ----
    function _accrue() private {
        // D7: checkpoint both accumulators first.
        uint64 dt = uint64(block.timestamp) - lastCheckpoint;
        borrowAcc = _keep(FHE.add(borrowAcc, FHE.mul(borrowApr, dt)));
        lenderAcc = _keep(FHE.add(lenderAcc, FHE.mul(lenderApr, dt)));
        lastCheckpoint = uint64(block.timestamp);

        euint128 product = FHE.mul(FHE.asEuint128(debt), FHE.asEuint128(FHE.sub(borrowAcc, borrowSnap)));
        euint64 interest = FHE.asEuint64(FHE.div(FHE.add(product, DEN - 1), DEN)); // rounds up
        borrowSnap = borrowAcc;
        debt = _keep(FHE.add(debt, interest));
        totalDebt = _keep(FHE.add(totalDebt, interest));
        pendingInterest = _keep(FHE.add(pendingInterest, interest));
    }

    function _planDefend() private {
        euint64 weighted = FHE.mul(FHE.div(FHE.mul(stock, priceCents), 100), 7000);
        ebool careful = FHE.eq(choiceCaution, 1);
        ebool very = FHE.eq(choiceCaution, 2);

        // D5: the weekend target only while the strict target is active.
        euint64 guardHf = strictTarget
            ? _pick(careful, very, 16_000, 19_000, 21_000)
            : _pick(careful, very, 14_000, 16_000, 18_000);
        ebool safe = FHE.ge(weighted, FHE.mul(debt, guardHf));
        _safe = _keepBool(safe);
        // Code 3 rather than 2: unsafe only because of the stricter target.
        ebool strictOnly = FHE.asEbool(false);
        if (strictTarget) {
            strictOnly = FHE.ge(weighted, FHE.mul(debt, _pick(careful, very, 14_000, 16_000, 18_000)));
        }
        _strictOnly = _keepBool(strictOnly);
        ebool emergency = FHE.lt(weighted, FHE.mul(debt, 10_500));
        _emergency = _keepBool(emergency);

        euint64 rest = _fromSavings(safe, weighted, careful, very);
        _stillShort = _keepBool(FHE.gt(rest, 0));
        _defendStock = _keep(_sellPlan(rest, emergency, careful, very));
    }

    // layer 1
    function _fromSavings(ebool safe, euint64 weighted, ebool careful, ebool very) private returns (euint64) {
        euint64 maxDebt = FHE.select(
            very,
            FHE.div(weighted, 23_000),
            FHE.select(careful, FHE.div(weighted, 20_000), FHE.div(weighted, 17_000))
        );
        euint64 need = _satSub(debt, maxDebt);
        euint64 savingsValue = FHE.div(FHE.mul(savingsShares, ledgerIndex), SCALE);
        euint64 pay = FHE.select(safe, FHE.asEuint64(0), FHE.min(need, savingsValue));
        savingsShares = _keep(FHE.sub(savingsShares, FHE.div(FHE.mul(pay, SCALE), ledgerIndex)));
        debt = _keep(FHE.sub(debt, pay));
        totalDebt = _keep(FHE.sub(totalDebt, pay));
        _paidFromSavings = _keepBool(FHE.gt(pay, 0));
        return FHE.select(safe, FHE.asEuint64(0), FHE.sub(need, pay));
    }

    // layers 2 and 3
    function _sellPlan(euint64 rest, ebool emergency, ebool careful, ebool very) private returns (euint64) {
        if (!sessionOpen || !confirmed) return FHE.asEuint64(0); // D2

        // D12: gross-up, stock = rest * T / (T * (1 - spread) - LT) * 100 / price, clamped to the shares held.
        euint64 need = FHE.select(
            very,
            _grossUp(rest, 23_000),
            FHE.select(careful, _grossUp(rest, 20_000), _grossUp(rest, 17_000))
        );
        need = FHE.min(need, stock);

        // D13: cooldown for layer 2. D4: a possibly stale price removes the layer 3 exemption.
        ebool cooled = FHE.le(lastSaleAt, uint64(block.timestamp) - COOLDOWN);
        euint64 cap5 = FHE.div(FHE.mul(stock, 500), 10_000);
        euint64 capped = FHE.select(cooled, FHE.min(need, cap5), FHE.asEuint64(0));
        return possiblyStale ? capped : FHE.select(emergency, need, capped);
    }

    function _grossUp(euint64 rest, uint64 target) private returns (euint64) {
        uint256 denominator = (uint256(target) * 9950) / 10_000 - 7000;
        uint64 factor = uint64((uint256(target) * 100 * SCALE + denominator * priceCents - 1) / (denominator * priceCents));
        return FHE.div(FHE.mul(rest, factor), SCALE);
    }

    // D15 and D16
    function _planLock() private {
        if (!sessionOpen || !confirmed || possiblyStale) {
            _doLock = _keepBool(FHE.asEbool(false));
            _lockStock = _keep(FHE.asEuint64(0));
            return;
        }
        euint64 multiplier = _pick(FHE.eq(choiceTrigger, 1), FHE.eq(choiceTrigger, 2), 11_000, 12_000, 13_000);
        ebool up = FHE.le(FHE.mul(anchorPrice, multiplier), priceCents * 10_000);

        euint64 share = _pick(FHE.eq(choiceShare, 1), FHE.eq(choiceShare, 2), 2000, 3000, 5000);
        euint64 rise = FHE.sub(FHE.asEuint64(priceCents), FHE.min(anchorPrice, priceCents));
        euint64 gain = FHE.div(FHE.mul(stock, rise), 100);
        euint64 wanted = FHE.div(FHE.mul(gain, share), 10_000);

        // D16: never sell past target health. debt is the figure before layer 1, which is all that
        // matters here: a lock needs a healthy vault, and then layer 1 has paid nothing.
        euint64 value = FHE.div(FHE.mul(stock, priceCents), 100);
        euint64 target = _pick(FHE.eq(choiceCaution, 1), FHE.eq(choiceCaution, 2), 17_000, 20_000, 23_000);
        euint64 needed = FHE.div(FHE.mul(debt, target), 7000);
        euint64 lockValue = FHE.min(wanted, _satSub(value, needed));

        ebool doLock = FHE.and(up, FHE.gt(lockValue, 0));
        _doLock = _keepBool(doLock);
        euint64 units = FHE.div(FHE.mul(lockValue, 100), priceCents);
        _lockStock = _keep(FHE.select(doLock, FHE.min(units, stock), FHE.asEuint64(0)));
    }

    // one netted market sale: the two sources exclude each other
    function _execute() private {
        euint64 amount = FHE.select(_safe, _lockStock, _defendStock);
        _soldForDebt = _keepBool(FHE.gt(_defendStock, 0));
        lastSaleAt = _keep(FHE.select(_soldForDebt, FHE.asEuint64(uint64(block.timestamp)), lastSaleAt));

        FHE.allowTransient(amount, address(stockToken));
        euint64 moved = stockToken.confidentialTransfer(address(market), amount);
        stock = _keep(FHE.sub(stock, moved));
        FHE.allowTransient(moved, address(market));
        euint64 proceeds = market.settleFolded(moved, priceCents);

        euint64 repay = FHE.select(_safe, FHE.asEuint64(0), FHE.min(proceeds, debt));
        debt = _keep(FHE.sub(debt, repay));
        totalDebt = _keep(FHE.sub(totalDebt, repay));
        euint64 surplus = FHE.sub(proceeds, repay);
        savingsShares = _keep(FHE.add(savingsShares, FHE.div(FHE.mul(surplus, SCALE), ledgerIndex)));
    }

    function _finish() private {
        // D15
        anchorPrice = _keep(FHE.select(_doLock, FHE.asEuint64(priceCents), anchorPrice));

        // D17
        if (sessionOpen && confirmed) {
            ebool empty = FHE.and(FHE.eq(stock, 0), FHE.eq(savingsShares, 0));
            euint64 cover = FHE.select(empty, FHE.min(debt, reserveFund), FHE.asEuint64(0));
            reserveFund = _keep(FHE.sub(reserveFund, cover));
            debt = _keep(FHE.sub(debt, cover));
            totalDebt = _keep(FHE.sub(totalDebt, cover));
        }

        // D18: 5, 4, then 3 or 2, then 1; 6 when still unsafe and nothing could be sold.
        euint8 code = FHE.select(_doLock, FHE.asEuint8(1), FHE.asEuint8(0));
        euint8 savingsCode = FHE.select(_strictOnly, FHE.asEuint8(3), FHE.asEuint8(2));
        code = FHE.select(_paidFromSavings, savingsCode, code);
        ebool stuck = FHE.and(_stillShort, FHE.not(_soldForDebt));
        code = FHE.select(stuck, FHE.asEuint8(6), code);
        euint8 saleCode = possiblyStale ? FHE.asEuint8(4) : FHE.select(_emergency, FHE.asEuint8(5), FHE.asEuint8(4));
        lastAction = _keep8(FHE.select(_soldForDebt, saleCode, code));

        euint64 fee = FHE.select(FHE.ge(keeperFund, KEEPER_FEE), FHE.asEuint64(KEEPER_FEE), FHE.asEuint64(0));
        keeperFund = _keep(FHE.sub(keeperFund, fee));
        FHE.allowTransient(fee, address(money));
        money.confidentialTransfer(msg.sender, fee);

        _refreshRate(); // D7 and D11: last
    }

    function _refreshRate() private {
        euint128 used = FHE.mul(FHE.asEuint128(totalDebt), uint128(10_000));
        euint128 supplied = FHE.asEuint128(totalSupplied);
        ebool mid = FHE.gt(used, FHE.mul(supplied, uint128(5000)));
        ebool high = FHE.gt(used, FHE.mul(supplied, uint128(8000)));
        borrowApr = _keep(FHE.select(high, FHE.asEuint64(1200), FHE.select(mid, FHE.asEuint64(700), FHE.asEuint64(500))));
        lenderApr = _keep(FHE.select(high, FHE.asEuint64(700), FHE.select(mid, FHE.asEuint64(450), FHE.asEuint64(325))));
    }

    // ---- helpers ----
    function _satSub(euint64 a, euint64 b) private returns (euint64) {
        return FHE.sub(a, FHE.min(a, b));
    }

    function _pick(ebool second, ebool third, uint64 a, uint64 b, uint64 c) private returns (euint64) {
        return FHE.select(third, FHE.asEuint64(c), FHE.select(second, FHE.asEuint64(b), FHE.asEuint64(a)));
    }

    function _keep(euint64 v) private returns (euint64) {
        FHE.allowThis(v);
        return v;
    }

    function _keep8(euint8 v) private returns (euint8) {
        FHE.allowThis(v);
        return v;
    }

    function _keepBool(ebool v) private returns (ebool) {
        FHE.allowThis(v);
        return v;
    }
}
