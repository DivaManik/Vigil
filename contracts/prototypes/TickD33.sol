// SPDX-License-Identifier: BSD-3-Clause-Clear
// G4 only: TickPhases with the corrected arithmetic of docs/vault-spec.md 1.1 and 4.4 (D33) and the
// real DemoMarketMaker.sell. Generated from TickPhases.sol; measures cost, it is not the vault.
pragma solidity 0.8.27;

import {FHE, ebool, euint8, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IDemoMarketMaker} from "../interfaces/IDemoMarketMaker.sol";
import {ProtoToken, ProtoMarket} from "./TickPrototype.sol";

contract TickD33 is ZamaMultiChainConfig {
    uint64 private constant CAP = (1 << 44) - 1; // DEBT_CAP and SAVINGS_CAP
    IDemoMarketMaker public buyer;
    euint64 public totalSavingsShares;
    euint128 public yieldOwed;
    euint64 private _moved;
    euint64 private _paid;
    ebool private _planSafe;

    // ceil(2^52 / (10000 * 365 days)): an accumulator unit is 2^-52 of the principal.
    uint64 private constant K = uint64(((uint256(1) << 52) + 10_000 * 365 days - 1) / (10_000 * 365 days));
    uint64 private constant FIVE_PERCENT = 52_428; // floor(2^20 / 20)
    uint64 private constant COOLDOWN = 30 minutes;
    uint64 private constant KEEPER_FEE = 20_000;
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
    euint64 public poolShares; // C10: all pool cash is held as ledger shares
    ebool private _safeDef;
    ebool private _uncapped;
    uint64 private _planPrice;
    mapping(uint256 day => mapping(address keeper => uint256)) private _runs;
    mapping(uint256 day => uint256) private _totalRuns;

    constructor(ProtoToken stockToken_, ProtoToken money_, ProtoMarket market_) {
        stockToken = stockToken_;
        money = money_;
        market = market_;
    }

    function setBuyer(IDemoMarketMaker buyer_) external {
        buyer = buyer_;
        IERC7984(address(stockToken)).setOperator(address(buyer_), type(uint48).max);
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
        poolShares = _keep(FHE.asEuint64(400_000e6));
        _paidFromSavings = _keepBool(FHE.asEbool(false));
        totalSavingsShares = _keep(FHE.asEuint64(savings_));
        yieldOwed = FHE.asEuint128(0);
        FHE.allowThis(yieldOwed);
    }

    // ---- the phases of docs/vault-spec.md ----
    function tickAccrue() external {
        _checkpoint();
        _accrueBorrower();
        _refreshRate();
        _planPrice = priceCents;
    }

    function tickDefend() external {
        _checkpoint();
        _defend();
        _refreshRate();
    }

    function tickLockPlan() external {
        _lockStock = _keep(_planLock(FHE.eq(choiceCaution, 1), FHE.eq(choiceCaution, 2)));
    }

    function tickSettle() external {
        _checkpoint();
        _recheckAndSell();
        _finish();
        _refreshRate();
    }

    // ---- candidate grouping: defend and lock plan in one transaction ----
    function tickPlans() external {
        _checkpoint();
        _defend();
        _refreshRate();
        _lockStock = _keep(_planLock(FHE.eq(choiceCaution, 1), FHE.eq(choiceCaution, 2)));
    }

    function tickSell() external {
        _checkpoint();
        (ebool safe, euint64 amount) = _recheck(FHE.eq(choiceCaution, 1), FHE.eq(choiceCaution, 2));
        _sell(amount);
        _planSafe = safe;
        FHE.allowThis(_moved);
        FHE.allowThis(_paid);
        FHE.allowThis(_planSafe);
        FHE.allowThis(_stillUncapped);
    }

    function tickFinish() external {
        _checkpoint();
        _apply(_planSafe);
        _finish();
        _refreshRate();
    }

    /// Spec 4.4 P4a: re-check, sale and the vault's own bookkeeping in one transaction.
    function tickP4a() external {
        _checkpoint();
        _recheckAndSell();
        FHE.allowThis(_sold);
        FHE.allowThis(_locked);
        FHE.allowThis(_stillUncapped);
    }

    /// Spec 4.4 P4b: bad debt, action code, keeper pay, rate.
    function tickP4b() external {
        _checkpoint();
        _finish();
        _refreshRate();
    }

    function _checkpoint() internal {
        uint64 span = (uint64(block.timestamp) - lastCheckpoint) * K;
        uint64 spanDown = (uint64(block.timestamp) - lastCheckpoint) * (K - 1);
        euint128 shares = FHE.asEuint128(FHE.add(poolShares, totalSavingsShares));
        yieldOwed = FHE.add(yieldOwed, FHE.shr(FHE.add(FHE.mul(shares, uint128(3)), uint128(524_287)), 19));
        FHE.allowThis(yieldOwed);
        borrowAcc = _keep(FHE.add(borrowAcc, FHE.mul(borrowApr, span)));
        lenderAcc = _keep(FHE.add(lenderAcc, FHE.mul(lenderApr, spanDown)));
        lastCheckpoint = uint64(block.timestamp);
    }

    function _accrueBorrower() private {
        euint128 product = FHE.mul(FHE.asEuint128(debt), FHE.asEuint128(FHE.sub(borrowAcc, borrowSnap)));
        euint64 interest = FHE.asEuint64(FHE.shr(FHE.add(product, uint128((uint256(1) << 52) - 1)), 52));
        interest = FHE.min(interest, FHE.sub(CAP, FHE.min(debt, CAP)));
        borrowSnap = borrowAcc;
        debt = _keep(FHE.add(debt, interest));
        totalDebt = _keep(FHE.add(totalDebt, interest));
        // 10% and 5%, floored; factors are floor(2^20 / 10) and floor(2^20 / 20).
        reserveFund = _keep(FHE.add(reserveFund, FHE.shr(FHE.mul(interest, uint64(104_857)), 20)));
        keeperFund = _keep(FHE.add(keeperFund, FHE.shr(FHE.mul(interest, FIVE_PERCENT), 20)));
    }

    function _defend() private {
        ebool careful = FHE.eq(choiceCaution, 1);
        ebool very = FHE.eq(choiceCaution, 2);
        euint64 weighted = FHE.mul(stock, priceCents * 70);
        euint64 fd = _pick(careful, very, 14_000, 16_000, 18_000);
        euint64 guardHf = strictTarget ? _pick(careful, very, 16_000, 19_000, 21_000) : fd;
        ebool safe = FHE.ge(weighted, FHE.mul(debt, guardHf));
        _safe = _keepBool(safe);
        _safeDef = _keepBool(strictTarget ? FHE.ge(weighted, FHE.mul(debt, fd)) : safe);

        euint64 rest = _fromSavings(safe, careful, very);

        ebool emergency = FHE.lt(weighted, FHE.mul(debt, 10_500)); // debt after layer 1
        ebool uncapped = possiblyStale ? FHE.asEbool(false) : emergency;
        _uncapped = _keepBool(uncapped);
        euint64 amount = FHE.asEuint64(0);
        if (sessionOpen && confirmed) {
            euint64 want = FHE.min(_grossUp(rest, careful, very), stock);
            ebool cooled = FHE.le(lastSaleAt, uint64(block.timestamp) - COOLDOWN);
            euint64 cap = FHE.shr(FHE.mul(stock, FIVE_PERCENT), 20);
            euint64 capped = FHE.select(cooled, FHE.min(want, cap), amount);
            amount = FHE.select(safe, amount, FHE.select(uncapped, want, capped));
        }
        _sellStock = _keep(amount);
    }

    // ---- decisions ----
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
        euint64 up = FHE.shr(FHE.add(FHE.mul(pay, ledgerReciprocal), uint64(524_287)), 19);
        euint64 burn = FHE.select(FHE.eq(pay, savingsValue), savingsShares, FHE.min(up, savingsShares));
        savingsShares = _keep(FHE.sub(savingsShares, burn));
        totalSavingsShares = _keep(FHE.sub(totalSavingsShares, burn));
        debt = _keep(FHE.sub(debt, pay));
        totalDebt = _keep(FHE.sub(totalDebt, pay));
        poolShares = _keep(FHE.add(poolShares, _toShares(pay)));
        _paidFromSavings = _keepBool(FHE.or(_paidFromSavings, FHE.gt(pay, 0)));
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
        return FHE.add(FHE.shr(FHE.mul(rest, factor), shift), FHE.min(rest, uint64(1)));
    }

    // D15 and D16, worked entirely in share units.
    function _planLock(ebool careful, ebool very) private returns (euint64 lockStock) {
        ebool safe = _safe;
        anchorPrice = _keep(FHE.select(FHE.eq(anchorPrice, 0), FHE.asEuint64(priceCents), anchorPrice)); // D26
        if (!sessionOpen || !confirmed || possiblyStale) {
            return FHE.asEuint64(0);
        }
        ebool t1 = FHE.eq(choiceTrigger, 1);
        ebool t2 = FHE.eq(choiceTrigger, 2);
        ebool up = FHE.le(FHE.mul(anchorPrice, _pick(t1, t2, 11_000, 12_000, 13_000)), priceCents * 10_000);

        euint64 wanted = _wanted();
        euint64 headroom = _headroom(careful, very, debt);

        uint256 net = (uint256(priceCents) * 9950) / 10_000;
        uint8 m = _shiftFor(100, net);
        euint64 spare = FHE.sub(CAP, FHE.min(savingsShares, CAP));
        euint64 room = FHE.shr(FHE.mul(spare, uint64((100 << m) / net)), m);
        lockStock = FHE.select(FHE.and(up, safe), FHE.min(FHE.min(wanted, headroom), room), FHE.asEuint64(0));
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

    // ---- last transaction: re-check and sale (P4a), then bad debt, code and keeper pay (P4b) ----
    ebool internal _sold;
    ebool internal _locked;
    ebool internal _stillUncapped;

    function _recheckAndSell() internal {
        ebool careful = FHE.eq(choiceCaution, 1);
        ebool very = FHE.eq(choiceCaution, 2);
        (ebool safe, euint64 amount) = _recheck(careful, very);
        _transfer(safe, amount);
    }

    function _recheck(ebool careful, ebool very) private returns (ebool safe, euint64 amount) {
        euint64 weighted = FHE.mul(stock, priceCents * 70);
        euint64 guardHf = strictTarget
            ? _pick(careful, very, 16_000, 19_000, 21_000)
            : _pick(careful, very, 14_000, 16_000, 18_000);
        safe = FHE.ge(weighted, FHE.mul(debt, guardHf));
        euint64 zero = FHE.asEuint64(0);

        ebool stillUncapped = FHE.and(_uncapped, FHE.lt(weighted, FHE.mul(debt, 10_500)));
        ebool cooled = FHE.le(lastSaleAt, uint64(block.timestamp) - COOLDOWN);
        euint64 cap = FHE.shr(FHE.mul(stock, FIVE_PERCENT), 20);
        euint64 allowed = FHE.select(stillUncapped, stock, FHE.select(cooled, cap, zero));
        // clears = ceil(debt * 100 / net price), the shares that repay all the debt
        uint256 net = (uint256(priceCents) * 9950) / 10_000;
        uint8 shift = _shiftFor(100, net);
        euint64 clears = FHE.add(FHE.shr(FHE.mul(debt, _fxUp(100, net, shift)), shift), uint64(1));
        euint64 sell = FHE.select(safe, zero, FHE.min(_sellStock, FHE.min(allowed, clears)));

        bool lockOk = priceCents >= _planPrice; // the version check is public too
        euint64 lock = lockOk ? FHE.select(safe, FHE.min(_lockStock, stock), zero) : zero;
        amount = FHE.select(safe, lock, sell);
        _stillUncapped = stillUncapped;
    }

    function _transfer(ebool safe, euint64 amount) internal {
        _sell(amount);
        _apply(safe);
    }

    function _sell(euint64 amount) private {
        FHE.allowTransient(amount, address(buyer));
        (_moved, _paid) = buyer.sell(amount);
    }

    function _apply(ebool safe) private {
        euint64 moved = _moved;
        euint64 paid = _paid;
        euint64 zero = FHE.asEuint64(0);
        euint64 repaid = FHE.select(safe, zero, FHE.min(paid, debt));
        stock = _keep(FHE.sub(stock, moved));
        debt = _keep(FHE.sub(debt, repaid));
        totalDebt = _keep(FHE.sub(totalDebt, repaid));
        poolShares = _keep(FHE.add(poolShares, _toShares(repaid)));
        euint64 credit = _toShares(FHE.sub(paid, repaid));
        credit = FHE.min(credit, FHE.sub(CAP, FHE.min(savingsShares, CAP)));
        savingsShares = _keep(FHE.add(savingsShares, credit));
        totalSavingsShares = _keep(FHE.add(totalSavingsShares, credit));

        ebool any_ = FHE.gt(moved, 0);
        _sold = FHE.and(FHE.not(safe), any_);
        _locked = FHE.and(safe, any_);
        lastSaleAt = _keep(FHE.select(_sold, FHE.asEuint64(uint64(block.timestamp)), lastSaleAt));
        anchorPrice = _keep(FHE.select(_locked, FHE.asEuint64(priceCents), anchorPrice));
    }

    function _finish() internal {
        if (sessionOpen && confirmed) {
            ebool none = FHE.and(FHE.eq(stock, 0), FHE.eq(savingsShares, 0));
            euint64 cover = FHE.select(none, FHE.min(debt, reserveFund), FHE.asEuint64(0));
            reserveFund = _keep(FHE.sub(reserveFund, cover));
            debt = _keep(FHE.sub(debt, cover));
            totalDebt = _keep(FHE.sub(totalDebt, cover));
        }
        _recordCode(); // D21
        _payKeeper();
    }

    function _recordCode() private {
        ebool careful = FHE.eq(choiceCaution, 1);
        ebool very = FHE.eq(choiceCaution, 2);
        euint64 weighted = FHE.mul(stock, priceCents * 70);
        euint64 fd = _pick(careful, very, 14_000, 16_000, 18_000);
        ebool belowDefend = FHE.lt(weighted, FHE.mul(debt, fd));
        ebool unsafeNow = strictTarget
            ? FHE.lt(weighted, FHE.mul(debt, _pick(careful, very, 16_000, 19_000, 21_000)))
            : belowDefend;
        euint8 waitCode = sessionOpen ? FHE.asEuint8(7) : FHE.select(belowDefend, FHE.asEuint8(6), FHE.asEuint8(7));
        euint8 savingsCode =
            strictTarget ? FHE.select(_safeDef, FHE.asEuint8(3), FHE.asEuint8(2)) : FHE.asEuint8(2);
        euint8 code = FHE.select(_locked, FHE.asEuint8(1), FHE.asEuint8(0));
        code = FHE.select(_paidFromSavings, savingsCode, code);
        code = FHE.select(unsafeNow, waitCode, code);
        euint8 saleCode = FHE.select(_stillUncapped, FHE.asEuint8(5), FHE.asEuint8(4));
        lastAction = _keep8(FHE.select(_sold, saleCode, code));
        _paidFromSavings = _keepBool(FHE.asEbool(false));
    }

    function _payKeeper() private {
        uint256 day = block.timestamp / 1 days;
        bool eligible = _runs[day][msg.sender]++ < 250;
        if (eligible) eligible = _totalRuns[day]++ < 2500;
        euint64 fee = FHE.asEuint64(0);
        if (eligible) fee = FHE.select(FHE.ge(keeperFund, KEEPER_FEE), FHE.asEuint64(KEEPER_FEE), fee);
        uint64 cost = uint64((uint256(KEEPER_FEE) * ledgerReciprocal + 524_287) >> 19);
        fee = FHE.select(FHE.ge(poolShares, cost), fee, FHE.asEuint64(0));
        poolShares = _keep(FHE.sub(poolShares, FHE.select(FHE.gt(fee, 0), FHE.asEuint64(cost), FHE.asEuint64(0))));
        keeperFund = _keep(FHE.sub(keeperFund, fee));
        FHE.allowTransient(fee, address(money));
        money.confidentialTransfer(msg.sender, fee);
    }

    // D9 strict: debt > supplied / 2, and debt * 5 > supplied * 4. Both exact in euint64.
    function _refreshRate() internal {
        ebool mid = FHE.gt(totalDebt, FHE.shr(totalSupplied, 1));
        ebool high = FHE.gt(FHE.add(totalDebt, FHE.shr(FHE.add(totalDebt, uint64(3)), 2)), totalSupplied);
        borrowApr = _keep(_pick(mid, high, 500, 700, 1200));
        lenderApr = _keep(_pick(mid, high, 325, 450, 700));
    }

    // ---- helpers ----
    function _toShares(euint64 amount) internal returns (euint64) {
        return FHE.shr(FHE.mul(amount, ledgerReciprocal), 19);
    }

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

    function _keep(euint64 v) internal returns (euint64) {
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
