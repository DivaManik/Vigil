// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {Lender, Position, State} from "./VaultTypes.sol";

/// @notice The building blocks of docs/vault-spec.md sections 1.1 and 3. All internal, so each library
/// that uses them carries its own copy.
///
/// No encrypted number is divided by anything. A public divisor is a multiplier and a right shift, and
/// every rounding goes in the pool's favour (D33). The bounds that keep each euint64 product below 2^64
/// are in docs/vault-spec.md 1.1.
library VaultCore {
    uint64 internal constant MAX_STOCK = 1e10;
    uint64 internal constant MAX_PRICE_CENTS = 1e7;
    uint64 internal constant MAX_POSITION_MONEY = 1e13;
    uint64 internal constant MAX_POOL_MONEY = 1e14;
    /// @dev DEBT_CAP and SAVINGS_CAP: what stored values may grow to.
    uint64 internal constant CAP = (1 << 44) - 1;
    uint256 internal constant FACTOR_MAX = 1 << 20;

    /// @dev Accumulators count in 2^-52 of principal: borrowers' unit rounded up, lenders' down.
    uint64 internal constant K_UP = 14_281;
    uint64 internal constant K_DOWN = 14_280;
    /// @dev floor(2^20 / 10) and floor(2^20 / 20).
    uint64 internal constant RESERVE_FACTOR = 104_857;
    uint64 internal constant FIVE_PERCENT = 52_428;

    /// @dev value x LT, with the price in cents and both amounts in 6 decimals: price x 70.
    uint64 internal constant LT_PER_CENT = 70;
    /// @dev The 30% cap of a closed or closing market: debt <= stock x cents x 3 / 1000 (D38).
    uint64 internal constant CAP_DEBT = 1_000;
    uint64 internal constant CAP_PER_CENT = 3;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant SPREAD_BPS = 50;
    uint64 internal constant EMERGENCY_HF = 10_500;

    struct Price {
        uint64 cents;
        bool valid;
        bool confirmed;
        bool possiblyStale;
    }

    /// @dev Public factors of the ledger index (1.1).
    struct Index {
        uint64 value;
        uint64 redeem;
        uint64 credit;
    }

    // ---------------------------------------------------------------- price and public math

    /// @notice D13: 30 minutes between capped sales, 2 minutes in demo mode.
    function cooldown(State storage s) internal view returns (uint64) {
        return s.deps.demoMode ? 120 : 1_800;
    }

    function readPrice(State storage s) internal returns (Price memory p) {
        (p.cents, p.valid, p.confirmed, p.possiblyStale) = s.deps.priceSource.read();
        _bound(p);
    }

    function peekPrice(State storage s) internal view returns (Price memory p) {
        (p.cents, p.valid, p.confirmed, p.possiblyStale) = s.deps.priceSource.peek();
        _bound(p);
    }

    /// @dev The product bounds assume a price of at most 1e7 cents, whatever the source says.
    function _bound(Price memory p) private pure {
        if (p.cents == 0 || p.cents > MAX_PRICE_CENTS) p.valid = false;
    }

    /// @notice What the market maker pays per share, in cents. 0 for a price of 1 cent.
    function netPrice(uint64 cents) internal pure returns (uint256) {
        return (uint256(cents) * (BPS - SPREAD_BPS)) / BPS;
    }

    function ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return (a + b - 1) / b;
    }

    /// @notice The largest shift, up to 62, for which the factor rounded up still fits FACTOR_MAX.
    function shiftFor(uint256 numerator, uint256 divisor) internal pure returns (uint8 shift) {
        while (shift < 62 && ceilDiv(numerator << (shift + 1), divisor) <= FACTOR_MAX) ++shift;
    }

    function ledgerIndex(State storage s) internal view returns (Index memory i) {
        uint256 index = s.deps.ledger.index();
        uint256 down = (index << 19) / 1e9;
        uint256 up = ceilDiv(index << 19, 1e9);
        if (down > FACTOR_MAX - 1) down = FACTOR_MAX - 1;
        if (up > FACTOR_MAX) up = FACTOR_MAX;
        i.value = uint64(down);
        i.redeem = uint64(ceilDiv(1 << 38, down));
        i.credit = uint64((uint256(1) << 38) / up);
    }

    // ---------------------------------------------------------------- encrypted helpers

    function zero() internal returns (euint64) {
        return FHE.asEuint64(0);
    }

    function keep(euint64 v) internal returns (euint64) {
        FHE.allowThis(v);
        return v;
    }

    /// @notice A position or lender handle: the vault keeps it and its owner may decrypt it.
    function own(euint64 v, address owner) internal returns (euint64) {
        FHE.allowThis(v);
        FHE.allow(v, owner);
        return v;
    }

    /// @notice a - b, or 0.
    function satSub(uint64 a, euint64 b) internal returns (euint64) {
        return FHE.sub(a, FHE.min(b, a));
    }

    /// @notice select by the caution (or trigger) index: `second` is index 1, `third` index 2.
    function pick(ebool second, ebool third, uint64 a, uint64 b, uint64 c) internal returns (euint64) {
        return FHE.select(third, FHE.asEuint64(c), FHE.select(second, FHE.asEuint64(b), FHE.asEuint64(a)));
    }

    // ---------------------------------------------------------------- savings ledger shares (1.1)

    function sharesValue(euint64 shares, Index memory i) internal returns (euint64) {
        return FHE.shr(FHE.mul(shares, i.value), 19);
    }

    /// @notice Shares for money received, for amounts up to 2^44.
    function sharesForCredit(euint64 amount, Index memory i) internal returns (euint64) {
        return FHE.shr(FHE.mul(amount, i.credit), 19);
    }

    /// @notice Shares taken for paying `amount` of `shares` worth `value`, for amounts up to 2^44.
    function sharesForDebit(euint64 amount, euint64 value, euint64 shares, Index memory i) internal returns (euint64) {
        euint64 up = FHE.shr(FHE.add(FHE.mul(amount, i.redeem), uint64((1 << 19) - 1)), 19);
        return FHE.select(FHE.eq(amount, value), shares, FHE.min(up, shares));
    }

    /// @notice Idle pool cash, in euint128.
    function poolCash(State storage s, Index memory i) internal returns (euint128) {
        return FHE.shr(FHE.mul(FHE.asEuint128(s.pool.poolShares), uint128(i.value)), 19);
    }

    /// @notice New pool shares for money of any size.
    function poolCredit(euint64 amount, Index memory i) internal returns (euint64) {
        return FHE.asEuint64(FHE.shr(FHE.mul(FHE.asEuint128(amount), uint128(i.credit)), 19));
    }

    /// @notice The pool shares left after paying `amount` of money of any size out of `cash`.
    function poolAfterDebit(State storage s, euint64 amount, euint128 cash, Index memory i) internal returns (euint64) {
        euint64 shares = s.pool.poolShares;
        euint128 money = FHE.asEuint128(amount);
        euint128 up = FHE.shr(FHE.add(FHE.mul(money, uint128(i.redeem)), uint128((1 << 19) - 1)), 19);
        euint64 part = FHE.asEuint64(FHE.min(up, FHE.asEuint128(shares)));
        return FHE.sub(shares, FHE.select(FHE.eq(money, cash), shares, part));
    }

    /// @notice `after_` if the transfer of `planned` happened, else `before`. An ERC-7984 transfer moves all of
    /// the amount or 0, so what follows from it can be computed beside the transfer, not after it: the same
    /// numbers at a much smaller HCU depth.
    function ifMoved(euint64 moved, euint64 planned, euint64 after_, euint64 before) internal returns (euint64) {
        return FHE.select(FHE.eq(moved, planned), after_, before);
    }

    /// @notice capShares minus all shares: what new money may still be given.
    function shareRoom(State storage s) internal returns (euint64) {
        return satSub(s.deps.capShares, FHE.add(s.pool.poolShares, s.pool.totalSavingsShares));
    }

    /// @notice Room for money that need not come in: a supply or a profit lock. Shares to repay today's debt,
    /// and a quarter more for its interest, stay free: a repayment that found no shares would leave money
    /// that no lender can withdraw.
    function openRoom(State storage s) internal returns (euint64) {
        euint64 taken = FHE.add(s.pool.poolShares, s.pool.totalSavingsShares);
        euint64 owed = FHE.add(s.pool.totalDebt, FHE.shr(s.pool.totalDebt, 2));
        return satSub(s.deps.capShares, FHE.add(taken, owed));
    }

    // ---------------------------------------------------------------- accrual and rate (3)

    /// @notice First step of every state-changing call (D7, D34).
    function checkpoint(State storage s) internal {
        uint64 span = uint64(block.timestamp) - s.pool.lastCheckpoint;
        if (span != 0) {
            // Public: was the yield paid for the whole span?
            bool on = s.deps.ledger.pendingIndex() < s.pool.lastCeiling;
            euint64 lenderApr = on ? s.pool.lenderAprOn : s.pool.lenderAprOff;
            s.pool.borrowAcc = keep(FHE.add(s.pool.borrowAcc, FHE.mul(s.pool.borrowApr, span * K_UP)));
            s.pool.lenderAcc = keep(FHE.add(s.pool.lenderAcc, FHE.mul(lenderApr, span * K_DOWN)));
            s.pool.lastCheckpoint = uint64(block.timestamp);
        }
        s.pool.lastCeiling = s.deps.ledger.indexCeiling();
    }

    /// @notice Borrower interest up to the last checkpoint, rounded up, and its 10% and 5% shares.
    function accrueBorrower(State storage s, Position storage p, address owner) internal {
        euint64 debt = p.debt;
        euint128 product = FHE.mul(FHE.asEuint128(debt), FHE.asEuint128(FHE.sub(s.pool.borrowAcc, p.borrowSnap)));
        euint64 interest = FHE.asEuint64(FHE.shr(FHE.add(product, uint128((1 << 52) - 1)), 52));
        interest = FHE.min(interest, FHE.sub(CAP, debt));
        p.borrowSnap = s.pool.borrowAcc;
        p.debt = own(FHE.add(debt, interest), owner);
        s.pool.totalDebt = keep(FHE.add(s.pool.totalDebt, interest));
        s.pool.reserveFund = keep(FHE.add(s.pool.reserveFund, FHE.shr(FHE.mul(interest, RESERVE_FACTOR), 20)));
        s.pool.keeperFund = keep(FHE.add(s.pool.keeperFund, FHE.shr(FHE.mul(interest, FIVE_PERCENT), 20)));
    }

    /// @notice Lender interest up to the last checkpoint, rounded down.
    function accrueLender(State storage s, address who) internal returns (Lender storage lender) {
        lender = s.lenders[who];
        if (!lender.known) {
            lender.known = true;
            lender.balance = own(zero(), who);
        } else {
            euint64 delta = FHE.sub(s.pool.lenderAcc, lender.snapshot);
            euint128 product = FHE.mul(FHE.asEuint128(lender.balance), FHE.asEuint128(delta));
            euint64 interest = FHE.asEuint64(FHE.shr(product, 52));
            lender.balance = own(FHE.add(lender.balance, interest), who);
            s.pool.totalSupplied = keep(FHE.add(s.pool.totalSupplied, interest));
        }
        lender.snapshot = s.pool.lenderAcc;
    }

    /// @notice Last step, after totals changed (D9, D11, D34). `account` may read the new rates.
    function refreshRate(State storage s, address account) internal {
        euint64 debt = s.pool.totalDebt;
        euint64 supplied = s.pool.totalSupplied;
        ebool mid = FHE.gt(debt, FHE.shr(supplied, 1));
        // debt x 5 > supplied x 4, without a product
        ebool high = FHE.gt(FHE.add(debt, FHE.shr(FHE.add(debt, uint64(3)), 2)), supplied);
        s.pool.borrowApr = keep(pick(mid, high, 500, 700, 1200));
        s.pool.lenderAprOn = keep(pick(mid, high, 325, 450, 700));
        s.pool.lenderAprOff = keep(pick(mid, high, 0, 275, 700));
        allowRates(s, account);
    }

    function allowRates(State storage s, address account) internal {
        FHE.allow(s.pool.borrowApr, account);
        FHE.allow(s.pool.lenderAprOn, account);
        FHE.allow(s.pool.lenderAprOff, account);
    }
}
