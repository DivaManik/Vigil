// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVigilVault} from "../interfaces/IVigilVault.sol";
import {VaultCore} from "./VaultCore.sol";
import {PlanCheck} from "./PlanCheck.sol";
import {Position, State} from "./VaultTypes.sol";

/// @notice Calls of a position's owner (docs/vault-spec.md section 5). `msg.sender` is the owner.
/// Every call bumps the position's version, which cancels only the profit lock of a pending plan (D20).
library PositionLib {
    using VaultCore for State;

    function openVault(
        State storage s,
        externalEuint8 trigger,
        externalEuint8 share,
        externalEuint8 caution,
        bytes calldata proof
    ) external {
        Position storage p = s.positions[msg.sender];
        if (p.open) revert IVigilVault.VaultAlreadyOpen();
        s.checkpoint();
        p.open = true;
        p.stock = VaultCore.own(VaultCore.zero(), msg.sender);
        p.debt = VaultCore.own(VaultCore.zero(), msg.sender);
        p.savingsShares = VaultCore.own(VaultCore.zero(), msg.sender);
        p.anchorPrice = VaultCore.own(VaultCore.zero(), msg.sender);
        p.lastSellAt = VaultCore.own(VaultCore.zero(), msg.sender);
        // The snapshot is a pool value: the owner gets no permission on it.
        p.borrowSnap = s.pool.borrowAcc;
        p.paidSinceCode = FHE.asEbool(false);
        FHE.allowThis(p.paidSinceCode);
        p.lastAction = FHE.asEuint8(0);
        FHE.allowThis(p.lastAction);
        FHE.allow(p.lastAction, msg.sender);
        _storeChoices(p, trigger, share, caution, proof);
        s.refreshRate(msg.sender);
        emit IVigilVault.VaultOpened(msg.sender);
    }

    function setChoices(
        State storage s,
        externalEuint8 trigger,
        externalEuint8 share,
        externalEuint8 caution,
        bytes calldata proof
    ) external {
        Position storage p = _begin(s);
        _storeChoices(p, trigger, share, caution, proof);
        _end(s, p);
        emit IVigilVault.ChoicesUpdated(msg.sender);
    }

    /// @notice Needs no price. A deposit that would pass 10,000 shares moves 0.
    function deposit(State storage s, externalEuint64 amount, bytes calldata proof) external {
        euint64 asked = FHE.fromExternal(amount, proof);
        Position storage p = _begin(s);
        VaultCore.Price memory price = s.readPrice();
        euint64 room = VaultCore.satSub(VaultCore.MAX_STOCK, p.stock);
        euint64 accepted = FHE.select(FHE.le(asked, room), asked, VaultCore.zero());
        FHE.allowTransient(accepted, address(s.deps.stock));
        euint64 moved = s.deps.stock.confidentialTransferFrom(msg.sender, address(this), accepted);
        if (price.valid && price.confirmed) {
            euint64 raised = FHE.max(p.anchorPrice, price.cents);
            p.anchorPrice = VaultCore.own(FHE.select(FHE.gt(moved, 0), raised, p.anchorPrice), msg.sender);
        }
        p.stock = VaultCore.own(FHE.add(p.stock, moved), msg.sender);
        _moved(s, moved);
        _end(s, p);
        emit IVigilVault.Deposited(msg.sender);
    }

    /// @notice All or nothing, up to the target health of the chosen caution, or up to 30% of value while
    /// the market is closed or about to close (D38).
    function borrow(State storage s, externalEuint64 amount, bytes calldata proof, bool paused) external {
        euint64 asked = FHE.fromExternal(amount, proof);
        if (!s.positions[msg.sender].open) revert IVigilVault.VaultNotOpen();
        VaultCore.Price memory price = s.readPrice();
        if (!_usable(price)) revert IVigilVault.PriceNotUsable();
        (uint64 cents, bool capped) = _terms(s, price.cents);
        if (cents == 0) revert IVigilVault.NoClosingPrice();
        if (paused) revert IVigilVault.ActionPaused();
        Position storage p = _begin(s);

        euint64 moved = _lend(s, p, asked, cents, capped);
        p.debt = VaultCore.own(FHE.add(p.debt, moved), msg.sender);
        s.pool.totalDebt = VaultCore.keep(FHE.add(s.pool.totalDebt, moved));
        _moved(s, moved);
        _end(s, p);
        emit IVigilVault.Borrowed(msg.sender);
    }

    /// @dev Pays out of the pool cash, or nothing.
    function _lend(
        State storage s,
        Position storage p,
        euint64 asked,
        uint64 cents,
        bool capped
    ) private returns (euint64 moved) {
        VaultCore.Index memory index = s.ledgerIndex();
        euint64 cash = FHE.asEuint64(s.poolCash(index)); // below 2^61: capShares <= 1e18, index below 2
        ebool fits = FHE.and(_withinPosition(p, asked, cents, capped), _withinPool(s, asked, cash));
        euint64 lent = FHE.select(fits, asked, VaultCore.zero());
        euint64 shares = s.pool.poolShares;
        // The burn of what was asked for, computed beside the checks. It is used only if exactly that moves,
        // and then `asked <= 1e13`; a product that wraps for a larger request is thrown away.
        euint64 left = FHE.sub(shares, VaultCore.sharesForDebit(asked, cash, shares, index));
        FHE.allowTransient(lent, address(s.deps.money));
        moved = s.deps.money.confidentialTransfer(msg.sender, lent);
        s.pool.poolShares = VaultCore.keep(VaultCore.ifMoved(moved, asked, left, shares));
    }

    /// @notice Repays up to the debt. No price, never paused.
    function repay(State storage s, externalEuint64 amount, bytes calldata proof) external {
        euint64 asked = FHE.fromExternal(amount, proof);
        Position storage p = _begin(s);
        euint64 moved = _collect(s, FHE.min(asked, p.debt));
        p.debt = VaultCore.own(FHE.sub(p.debt, moved), msg.sender);
        s.pool.totalDebt = VaultCore.keep(FHE.sub(s.pool.totalDebt, moved));
        _moved(s, moved);
        _end(s, p);
        emit IVigilVault.Repaid(msg.sender);
    }

    /// @notice Keeps the target health, or the 30% rule while closed or about to close (D38). An unusable
    /// price, or a closed market without its closing price, releases shares only without debt (D22).
    function withdrawStock(State storage s, externalEuint64 amount, bytes calldata proof) external {
        euint64 asked = FHE.fromExternal(amount, proof);
        VaultCore.Price memory price = s.readPrice();
        Position storage p = _begin(s);
        // 0 when there is no price to measure a debt against.
        uint64 cents;
        bool capped;
        if (_usable(price)) (cents, capped) = _terms(s, price.cents);
        ebool safe;
        if (cents == 0) {
            safe = FHE.eq(p.debt, 0);
        } else {
            euint64 left = FHE.sub(p.stock, FHE.min(asked, p.stock));
            safe =
                capped
                    ? _withinCap(p.debt, left, cents)
                    : FHE.le(FHE.mul(p.debt, _target(p)), FHE.mul(left, cents * VaultCore.LT_PER_CENT));
        }
        euint64 out = FHE.select(FHE.and(FHE.le(asked, p.stock), safe), asked, VaultCore.zero());
        FHE.allowTransient(out, address(s.deps.stock));
        euint64 moved = s.deps.stock.confidentialTransfer(msg.sender, out);
        p.stock = VaultCore.own(FHE.sub(p.stock, moved), msg.sender);
        _moved(s, moved);
        _end(s, p);
        emit IVigilVault.Withdrawn(msg.sender);
    }

    /// @notice Needs the target health or no debt, and waits while a tick owes layer 1 (D27). While the market
    /// is closed the health is taken at the lower of the closing and the current price, and without a closing
    /// price only a debt-free owner is paid (D38). Never paused.
    function withdrawSavings(State storage s, externalEuint64 amount, bytes calldata proof) external {
        euint64 asked = FHE.fromExternal(amount, proof);
        VaultCore.Price memory price = s.readPrice();
        bool held = PlanCheck.layer1Pending(s, s.positions[msg.sender]);
        Position storage p = _begin(s);
        VaultCore.Index memory index = s.ledgerIndex();
        euint64 value = VaultCore.sharesValue(p.savingsShares, index);
        // The price of `_terms`, but the caution's own target: the 30% cap is for loans and shares.
        uint64 cents;
        if (_usable(price)) (cents, ) = _terms(s, price.cents);
        ebool safe =
            cents != 0
                ? FHE.le(FHE.mul(p.debt, _target(p)), FHE.mul(p.stock, cents * VaultCore.LT_PER_CENT))
                : FHE.eq(p.debt, 0);
        euint64 want = held ? VaultCore.zero() : FHE.min(asked, value);
        euint64 moved = _paySavings(s, p, safe, want, value, index);
        _moved(s, moved);
        _end(s, p);
        emit IVigilVault.SavingsWithdrawn(msg.sender);
    }

    function _begin(State storage s) private returns (Position storage p) {
        p = s.positions[msg.sender];
        if (!p.open) revert IVigilVault.VaultNotOpen();
        s.checkpoint();
        s.accrueBorrower(p, msg.sender);
    }

    function _end(State storage s, Position storage p) private {
        ++p.version;
        s.refreshRate(msg.sender);
    }

    function _moved(State storage s, euint64 moved) private {
        s.lastMoved[msg.sender] = VaultCore.own(moved, msg.sender);
    }

    function _storeChoices(
        Position storage p,
        externalEuint8 trigger,
        externalEuint8 share,
        externalEuint8 caution,
        bytes calldata proof
    ) private {
        p.trigger = FHE.fromExternal(trigger, proof);
        p.share = FHE.fromExternal(share, proof);
        p.caution = FHE.fromExternal(caution, proof);
        FHE.allowThis(p.trigger);
        FHE.allow(p.trigger, msg.sender);
        FHE.allowThis(p.share);
        FHE.allow(p.share, msg.sender);
        FHE.allowThis(p.caution);
        FHE.allow(p.caution, msg.sender);
    }

    function _usable(VaultCore.Price memory price) private pure returns (bool) {
        return price.valid && price.confirmed && !price.possiblyStale;
    }

    /// @dev What a loan is measured against now, from public values only: the price in cents, and whether
    /// the 30% cap applies. While closed the price is the lower of the current one and the closing price of
    /// the session that just closed; (0, true) when there is no such record (D38).
    function _terms(State storage s, uint64 current) private view returns (uint64 cents, bool capped) {
        if (s.deps.calendar.isOpen()) return (current, s.deps.calendar.inPreCloseWindow());
        (uint64 close, uint64 session) = s.deps.priceSource.lastClose();
        if (session != s.deps.calendar.previousSessionClose()) return (0, true);
        return (close < current ? close : current, true);
    }

    /// @dev `debt <= 30% of stock x cents / 100`, exact: debt x 1000 <= stock x cents x 3, computed as
    /// debt <= floor(stock x cents x 3 / 1000), the same for integers. The work is on the stock side, so that
    /// nothing is added to the debt, which is on the longest chain of `borrow`. The cap is below the limit of
    /// every caution (Very careful allows 0.7 / 2.3 = 30.4%), so it is also the smaller of the two.
    /// stock x cents x 3 <= 3e17 stays inside euint64.
    function _withinCap(euint64 debt, euint64 stock, uint64 cents) private returns (ebool) {
        return FHE.le(debt, FHE.div(FHE.mul(stock, cents * VaultCore.CAP_PER_CENT), VaultCore.CAP_DEBT));
    }

    /// @dev The target health of the chosen caution.
    function _target(Position storage p) private returns (euint64) {
        return VaultCore.pick(FHE.eq(p.caution, 1), FHE.eq(p.caution, 2), 17_000, 20_000, 23_000);
    }

    /// @dev Takes the repayment and gives the pool its shares, inside capShares.
    function _collect(State storage s, euint64 due) private returns (euint64 moved) {
        euint64 shares = s.pool.poolShares;
        euint64 credit = VaultCore.sharesForCredit(due, s.ledgerIndex());
        euint64 more = FHE.add(shares, FHE.min(credit, s.shareRoom()));
        FHE.allowTransient(due, address(s.deps.money));
        moved = s.deps.money.confidentialTransferFrom(msg.sender, address(this), due);
        s.pool.poolShares = VaultCore.keep(VaultCore.ifMoved(moved, due, more, shares));
    }

    /// @dev Pays `want` of the savings if `safe`, and burns the shares of what was paid.
    function _paySavings(
        State storage s,
        Position storage p,
        ebool safe,
        euint64 want,
        euint64 value,
        VaultCore.Index memory index
    ) private returns (euint64 moved) {
        euint64 shares = p.savingsShares;
        euint64 total = s.pool.totalSavingsShares;
        euint64 burn = VaultCore.sharesForDebit(want, value, shares, index);
        euint64 sharesLeft = FHE.sub(shares, burn);
        euint64 totalLeft = FHE.sub(total, burn);
        euint64 out = FHE.select(safe, want, VaultCore.zero());
        FHE.allowTransient(out, address(s.deps.money));
        moved = s.deps.money.confidentialTransfer(msg.sender, out);
        ebool paid = FHE.eq(moved, want);
        p.savingsShares = VaultCore.own(FHE.select(paid, sharesLeft, shares), msg.sender);
        s.pool.totalSavingsShares = VaultCore.keep(FHE.select(paid, totalLeft, total));
    }

    /// @dev The target of the chosen caution and $10M a position (D14). Comparisons side by side rather than
    /// one chain of minima, for the HCU depth; `asked <= 1e13` comes first so that no sum can wrap.
    function _withinPosition(Position storage p, euint64 asked, uint64 cents, bool capped) private returns (ebool) {
        euint64 owed = FHE.add(p.debt, asked);
        ebool within = capped ? _withinCap(owed, p.stock, cents) : _withinTarget(p, owed, cents);
        ebool bounded = FHE.le(asked, VaultCore.MAX_POSITION_MONEY);
        ebool small = FHE.le(owed, VaultCore.MAX_POSITION_MONEY);
        return FHE.and(FHE.and(bounded, small), within);
    }

    function _withinTarget(Position storage p, euint64 owed, uint64 cents) private returns (ebool) {
        uint256 unit = (uint256(cents) * VaultCore.LT_PER_CENT) << 15;
        euint64 perUnit = VaultCore.pick(
            FHE.eq(p.caution, 1),
            FHE.eq(p.caution, 2),
            uint64(unit / 17_000),
            uint64(unit / 20_000),
            uint64(unit / 23_000)
        );
        return FHE.le(owed, FHE.shr(FHE.mul(p.stock, perUnit), 15));
    }

    /// @dev $100M in the pool and the pool cash. A sum that wraps fails `_withinPosition`.
    function _withinPool(State storage s, euint64 asked, euint64 cash) private returns (ebool) {
        ebool small = FHE.le(FHE.add(s.pool.totalDebt, asked), VaultCore.MAX_POOL_MONEY);
        return FHE.and(small, FHE.le(asked, cash));
    }
}
