// SPDX-License-Identifier: BSD-3-Clause-Clear
// GATE PROTOTYPE (G4, cheaper variant of TickDecided). Same decisions, different arithmetic. Not product code.
//
// No ciphertext division: every divisor is public, so it is folded into a fixed-point multiplier and a
// scalar right shift. Bounds assumed (spec 6.2, to be enforced on inputs): stock <= 1e10, price <= 1e7
// cents, debt and savings shares <= 1e13, pool totals <= 1e14, ledger index < 2.
//
// Error and rounding direction (money and share units are 1e-6):
//   weighted value  stock * (price * 70)            exact
//   maxDebt         down, under 1 + stock / 2^15    (at most $0.31)
//   interest        up, under 0.0015% of itself plus 1 unit
//   savings value   exact for the stored index; shares burned round up by under 1 + pay / 2^19
//   gross-up sale   up to about 2 ppm of itself (factor is at least 9e5), then the shift floors 1 unit
//   5% cap          down (never above 5%)
//   D16 floor       shares to keep round up
//   lock amount     down, under 2^20 * share / (10000 * price) + 1 units
//   sale proceeds   down, under 1 + stock / 2^14    (stand-in market)
//   50% / 80% tests exact
pragma solidity 0.8.27;

import {FHE, ebool, euint8, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ProtoToken, ProtoMarket} from "./TickPrototype.sol";

contract TickCheap is ZamaMultiChainConfig {
    // ceil(2^52 / (10000 * 365 days)): an accumulator unit is 2^-52 of the principal.
    uint64 private constant K = uint64(((uint256(1) << 52) + 10_000 * 365 days - 1) / (10_000 * 365 days));
    uint64 private constant FIVE_PERCENT = 52_428; // floor(2^20 / 20)
    uint64 private constant COOLDOWN = 30 minutes;
    uint64 private constant KEEPER_FEE = 10_000;
    uint256 private constant FACTOR_MAX = 1_800_000; // 1e13 * FACTOR_MAX < 2^64

    ProtoToken public immutable stockToken;
    ProtoToken public immutable money;
    ProtoMarket public immutable market;

    euint64 public stock;
    euint64 public debt;
    euint64 public savingsShares;
    euint64 public anchorPrice;
    euint64 public lastSaleAt;
    euint64 public borrowSnap;
    euint8 public choiceTrigger;
    euint8 public choiceShare;
    euint8 public choiceCaution;
    euint8 public lastAction;

    euint64 public totalDebt;
    euint64 public totalSupplied;
    euint64 public borrowApr;
    euint64 public lenderApr;
    euint64 public borrowAcc;
    euint64 public lenderAcc;
    euint64 public pendingInterest;
    euint64 public reserveFund;
    euint64 public keeperFund;
    uint64 public lastCheckpoint;

    uint64 public priceCents = 40_000;
    bool public confirmed = true;
    bool public possiblyStale;
    bool public sessionOpen = true;
    bool public strictTarget;
    uint64 public ledgerIndex = 524_288; // index * 2^19
    uint64 public ledgerReciprocal = 524_288; // 2^19 / index

    ebool private _safe;
    ebool private _emergency;
    ebool private _paidFromSavings;
    ebool private _strictOnly;
    ebool private _stillShort;
    ebool private _doLock;
    ebool private _soldForDebt;
    euint64 private _sellStock;
    euint64 private _rest;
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

    function tickAccrue() external {
        _accrue();
    }

    function tickPlan() external {
        _plan();
    }

    function tickSettle() external {
        _execute();
        _finish();
    }

    function tickAccruePlan() external {
        _accrue();
        _plan();
    }

    // ---- two transactions: split at the shortest dependency chain, not by feature ----
    function tickFirst() external {
        _accrue();
        ebool careful = FHE.eq(choiceCaution, 1);
        ebool very = FHE.eq(choiceCaution, 2);
        euint64 accrued = debt;
        ebool safe = _check(careful, very);
        _safe = _keepBool(safe);
        _lockStock = _keep(_planLock(careful, very, safe, accrued));
    }

    function tickSecond() external {
        ebool careful = FHE.eq(choiceCaution, 1);
        ebool very = FHE.eq(choiceCaution, 2);
        euint64 defendStock = _planSale(careful, very, _emergency);
        _sellStock = _keep(FHE.select(_safe, _lockStock, defendStock));
        _execute();
        _finish();
    }

    // ---- accrual (D7) ----
    function _accrue() private {
        uint64 span = (uint64(block.timestamp) - lastCheckpoint) * K;
        borrowAcc = _keep(FHE.add(borrowAcc, FHE.mul(borrowApr, span)));
        lenderAcc = _keep(FHE.add(lenderAcc, FHE.mul(lenderApr, span)));
        lastCheckpoint = uint64(block.timestamp);

        euint128 product = FHE.mul(FHE.asEuint128(debt), FHE.asEuint128(FHE.sub(borrowAcc, borrowSnap)));
        euint64 interest = FHE.asEuint64(FHE.shr(FHE.add(product, uint128((uint256(1) << 52) - 1)), 52));
        borrowSnap = borrowAcc;
        debt = _keep(FHE.add(debt, interest));
        totalDebt = _keep(FHE.add(totalDebt, interest));
        pendingInterest = _keep(FHE.add(pendingInterest, interest));
    }

    // ---- decisions ----
    function _plan() private {
        euint64 accrued = debt;
        ebool careful = FHE.eq(choiceCaution, 1);
        ebool very = FHE.eq(choiceCaution, 2);
        ebool safe = _check(careful, very);
        euint64 defendStock = _planSale(careful, very, _emergency);
        euint64 lockStock = _planLock(careful, very, safe, accrued);
        _sellStock = _keep(FHE.select(safe, lockStock, defendStock));
        _safe = _keepBool(safe);
    }

    function _check(ebool careful, ebool very) private returns (ebool safe) {
        euint64 weighted = FHE.mul(stock, priceCents * 70); // value * LT, exact
        euint64 guardHf = strictTarget
            ? _pick(careful, very, 16_000, 19_000, 21_000)
            : _pick(careful, very, 14_000, 16_000, 18_000);
        safe = FHE.ge(weighted, FHE.mul(debt, guardHf));
        if (strictTarget) {
            _strictOnly = _keepBool(FHE.ge(weighted, FHE.mul(debt, _pick(careful, very, 14_000, 16_000, 18_000))));
        } else {
            _strictOnly = _keepBool(FHE.asEbool(false));
        }
        ebool emergency = FHE.lt(weighted, FHE.mul(debt, 10_500));
        _emergency = _keepBool(emergency);

        euint64 rest = _fromSavings(safe, careful, very);
        _stillShort = _keepBool(FHE.gt(rest, 0));
        _rest = _keep(rest);
    }

    // layers 2 and 3
    function _planSale(ebool careful, ebool very, ebool emergency) private returns (euint64 defendStock) {
        if (!sessionOpen || !confirmed) {
            defendStock = FHE.asEuint64(0);
        } else {
            defendStock = FHE.min(_grossUp(_rest, careful, very), _saleLimit(emergency));
        }
        _soldForDebt = _keepBool(FHE.gt(defendStock, 0));
    }

    // layer 1. Unsafe implies debt > maxDebt, so the plain subtraction only wraps in a discarded branch.
    function _fromSavings(ebool safe, ebool careful, ebool very) private returns (euint64 rest) {
        uint64 unit = priceCents * 70;
        euint64 perUnit = _pick(careful, very, _fx(unit, 17_000, 15), _fx(unit, 20_000, 15), _fx(unit, 23_000, 15));
        euint64 need = FHE.sub(debt, FHE.shr(FHE.mul(stock, perUnit), 15));
        euint64 savingsValue = FHE.shr(FHE.mul(savingsShares, ledgerIndex), 19);
        euint64 zero = FHE.asEuint64(0);
        euint64 pay = FHE.select(safe, zero, FHE.min(need, savingsValue));
        // Taken from `need`, not `pay`, to keep the chain short. If savings do not cover the need, all shares go.
        // ledgerReciprocal is floored, so a partial burn can never exceed the shares held.
        euint64 partialBurn = FHE.shr(FHE.add(FHE.mul(need, ledgerReciprocal), uint64(524_287)), 19);
        euint64 burn = FHE.select(FHE.lt(need, savingsValue), partialBurn, savingsShares);
        savingsShares = _keep(FHE.sub(savingsShares, FHE.select(safe, zero, burn)));
        debt = _keep(FHE.sub(debt, pay));
        totalDebt = _keep(FHE.sub(totalDebt, pay));
        _paidFromSavings = _keepBool(FHE.gt(pay, 0));
        rest = FHE.select(safe, zero, FHE.sub(need, pay));
    }

    // D12: stock = rest * T * 100 / ((0.995 T - LT) * price), folded per caution choice.
    function _grossUp(euint64 rest, ebool careful, ebool very) private returns (euint64) {
        uint256 d17 = 9915 * uint256(priceCents); // 17000 * 0.995 - 7000 = 9915
        uint8 shift = _shiftFor(17_000 * 100, d17); // the largest of the three factors
        euint64 factor = _pick(
            careful,
            very,
            _fxUp(17_000 * 100, d17, shift),
            _fxUp(20_000 * 100, 12_900 * uint256(priceCents), shift),
            _fxUp(23_000 * 100, 15_885 * uint256(priceCents), shift)
        );
        return FHE.shr(FHE.mul(rest, factor), shift);
    }

    // D13 and D4: layer 3 takes up to all shares; layer 2, or a possibly stale price, 5% after the cooldown.
    function _saleLimit(ebool emergency) private returns (euint64) {
        ebool cooled = FHE.le(lastSaleAt, uint64(block.timestamp) - COOLDOWN);
        euint64 capped = FHE.select(cooled, FHE.shr(FHE.mul(stock, FIVE_PERCENT), 20), FHE.asEuint64(0));
        return possiblyStale ? capped : FHE.select(emergency, stock, capped);
    }

    // D15 and D16, worked entirely in share units.
    function _planLock(ebool careful, ebool very, ebool safe, euint64 owed) private returns (euint64 lockStock) {
        if (!sessionOpen || !confirmed || possiblyStale) {
            _doLock = _keepBool(FHE.asEbool(false));
            return FHE.asEuint64(0);
        }
        ebool t1 = FHE.eq(choiceTrigger, 1);
        ebool t2 = FHE.eq(choiceTrigger, 2);
        ebool up = FHE.le(FHE.mul(anchorPrice, _pick(t1, t2, 11_000, 12_000, 13_000)), priceCents * 10_000);

        euint64 wanted = _wanted();
        euint64 headroom = _headroom(careful, very, owed);

        lockStock = FHE.select(FHE.and(up, safe), FHE.min(wanted, headroom), FHE.asEuint64(0));
        _doLock = _keepBool(FHE.and(FHE.and(up, safe), FHE.and(FHE.gt(wanted, 0), FHE.gt(headroom, 0))));
    }

    // wanted = stock * (price - anchor) * share / (10000 * price)
    function _wanted() private returns (euint64) {
        euint64 rise = FHE.sub(FHE.asEuint64(priceCents), FHE.min(anchorPrice, priceCents));
        euint64 coarse = FHE.shr(FHE.mul(stock, rise), 20); // stock * rise <= 1e17
        uint256 denominator = 10_000 * uint256(priceCents);
        uint8 shift = 20;
        while (((uint256(5000) << (shift + 1)) / denominator) <= 100_000_000 && shift < 60) ++shift;
        euint64 share = _pick(
            FHE.eq(choiceShare, 1),
            FHE.eq(choiceShare, 2),
            uint64((uint256(2000) << shift) / denominator),
            uint64((uint256(3000) << shift) / denominator),
            uint64((uint256(5000) << shift) / denominator)
        );
        return FHE.shr(FHE.mul(coarse, share), shift - 20);
    }

    // D16: keep at least debt * T / (LT * price) shares.
    function _headroom(ebool careful, ebool very, euint64 owed) private returns (euint64) {
        uint256 per = 7000 * uint256(priceCents);
        uint8 shift = _shiftFor(23_000 * 100, per);
        euint64 factor = _pick(
            careful,
            very,
            _fxUp(17_000 * 100, per, shift),
            _fxUp(20_000 * 100, per, shift),
            _fxUp(23_000 * 100, per, shift)
        );
        // One share unit is set aside up front so that the floored shift still rounds in the pool's favour.
        euint64 usable = FHE.sub(stock, FHE.min(stock, uint64(1)));
        euint64 keep = FHE.shr(FHE.mul(owed, factor), shift);
        return FHE.sub(usable, FHE.min(usable, keep));
    }

    // ---- sale and bookkeeping ----
    function _execute() private {
        lastSaleAt = _keep(FHE.select(_soldForDebt, FHE.asEuint64(uint64(block.timestamp)), lastSaleAt));

        FHE.allowTransient(_sellStock, address(stockToken));
        euint64 moved = stockToken.confidentialTransfer(address(market), _sellStock);
        stock = _keep(FHE.sub(stock, moved));
        FHE.allowTransient(moved, address(market));
        euint64 proceeds = market.settleShifted(moved, priceCents);

        euint64 repay = FHE.select(_safe, FHE.asEuint64(0), FHE.min(proceeds, debt));
        debt = _keep(FHE.sub(debt, repay));
        totalDebt = _keep(FHE.sub(totalDebt, repay));
        euint64 added = FHE.shr(FHE.mul(FHE.sub(proceeds, repay), ledgerReciprocal), 19);
        savingsShares = _keep(FHE.add(savingsShares, added));
    }

    function _finish() private {
        anchorPrice = _keep(FHE.select(_doLock, FHE.asEuint64(priceCents), anchorPrice));

        if (sessionOpen && confirmed) {
            ebool empty = FHE.and(FHE.eq(stock, 0), FHE.eq(savingsShares, 0));
            euint64 cover = FHE.select(empty, FHE.min(debt, reserveFund), FHE.asEuint64(0));
            reserveFund = _keep(FHE.sub(reserveFund, cover));
            debt = _keep(FHE.sub(debt, cover));
            totalDebt = _keep(FHE.sub(totalDebt, cover));
        }

        euint8 code = FHE.select(_doLock, FHE.asEuint8(1), FHE.asEuint8(0));
        code = FHE.select(_paidFromSavings, FHE.select(_strictOnly, FHE.asEuint8(3), FHE.asEuint8(2)), code);
        code = FHE.select(FHE.and(_stillShort, FHE.not(_soldForDebt)), FHE.asEuint8(6), code);
        euint8 saleCode = possiblyStale ? FHE.asEuint8(4) : FHE.select(_emergency, FHE.asEuint8(5), FHE.asEuint8(4));
        lastAction = _keep8(FHE.select(_soldForDebt, saleCode, code));

        euint64 fee = FHE.select(FHE.ge(keeperFund, KEEPER_FEE), FHE.asEuint64(KEEPER_FEE), FHE.asEuint64(0));
        keeperFund = _keep(FHE.sub(keeperFund, fee));
        FHE.allowTransient(fee, address(money));
        money.confidentialTransfer(msg.sender, fee);

        _refreshRate(); // D7, D11: last
    }

    // D9 strict: debt > supplied / 2, and debt * 5 > supplied * 4. Both exact in euint64.
    function _refreshRate() private {
        ebool mid = FHE.gt(totalDebt, FHE.shr(totalSupplied, 1));
        ebool high = FHE.gt(FHE.mul(totalDebt, uint64(5)), FHE.mul(totalSupplied, uint64(4)));
        borrowApr = _keep(_pick(mid, high, 500, 700, 1200));
        lenderApr = _keep(_pick(mid, high, 325, 450, 700));
    }

    // ---- helpers ----
    function _fx(uint64 numerator, uint64 divisor, uint8 shift) private pure returns (uint64) {
        return uint64((uint256(numerator) << shift) / divisor);
    }

    function _fxUp(uint256 numerator, uint256 divisor, uint8 shift) private pure returns (uint64) {
        return uint64(((numerator << shift) + divisor - 1) / divisor);
    }

    function _shiftFor(uint256 numerator, uint256 divisor) private pure returns (uint8 shift) {
        while (shift < 62 && _fxUp(numerator, divisor, shift + 1) <= FACTOR_MAX) ++shift;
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
