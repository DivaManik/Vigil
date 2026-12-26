// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVigilVault} from "../interfaces/IVigilVault.sol";
import {VaultCore} from "./VaultCore.sol";
import {PlanCheck} from "./PlanCheck.sol";
import {Plan, Position, State} from "./VaultTypes.sol";

/// @notice Tick steps 1 to 3 (docs/vault-spec.md 4.4): accrue (P1), layer 1 and the sale plan (P2), the
/// profit lock plan (P3). Permissionless, never paused. Branches use public values only, so every position
/// goes through the same operations whether or not anything happens.
library TickPlanLib {
    using VaultCore for State;

    function accrue(State storage s, address user) external {
        Position storage p = s.positions[user];
        if (!p.open) revert IVigilVault.VaultNotOpen();
        // A sale has run and its bookkeeping is due: restarting would lose it.
        if (p.phase == 4) revert IVigilVault.TickOutOfOrder(4);
        if (p.phase != 0 && !PlanCheck.isStale(s, p)) revert IVigilVault.PlanStillFresh();

        VaultCore.Price memory price = s.readPrice();
        s.checkpoint();
        s.accrueBorrower(p, user);
        s.refreshRate(user);
        if (!price.valid) {
            p.lastAction = FHE.asEuint8(0);
            FHE.allowThis(p.lastAction);
            FHE.allow(p.lastAction, user);
            p.phase = 0;
            return;
        }
        Plan storage plan = p.plan;
        plan.version = p.version;
        plan.price = price.cents;
        plan.startedAt = uint64(block.timestamp);
        plan.confirmed = price.confirmed;
        plan.possiblyStale = price.possiblyStale;
        plan.open = s.deps.calendar.isOpen();
        plan.strict = s.deps.calendar.strictTargetActive();
        p.phase = 1;
    }

    /// @notice Layer 1 repays from savings; layers 2 and 3 are only sized here.
    function defend(State storage s, address user) external {
        Position storage p = _require(s, user, 1);
        s.checkpoint();
        ebool careful = FHE.eq(p.caution, 1);
        ebool very = FHE.eq(p.caution, 2);
        ebool safe = _health(p, careful, very);
        euint64 rest = _layerOne(s, p, user, safe, careful, very);
        _sizeSale(s, p, safe, rest, careful, very);
        s.refreshRate(user);
        p.phase = 2;
    }

    /// @notice No totals change, so there is no checkpoint and no rate refresh.
    function lockPlan(State storage s, address user) external {
        Position storage p = _require(s, user, 2);
        Plan storage plan = p.plan;
        euint64 amount = VaultCore.zero();
        if (plan.open && plan.confirmed && !plan.possiblyStale) {
            uint64 price = plan.price;
            // A zero anchor is set now; nothing is locked against it.
            p.anchorPrice = VaultCore.own(
                FHE.select(FHE.eq(p.anchorPrice, 0), FHE.asEuint64(price), p.anchorPrice),
                user
            );
            if (p.version == plan.version) amount = _lockAmount(s, p, price);
        }
        plan.lockAmount = VaultCore.keep(amount);
        p.phase = 3;
    }

    function _require(State storage s, address user, uint8 phase) private view returns (Position storage p) {
        p = s.positions[user];
        if (p.phase != phase) revert IVigilVault.TickOutOfOrder(p.phase);
        if (PlanCheck.isStale(s, p)) revert IVigilVault.PlanExpired();
    }

    /// @dev Is the vault at its guard health? Kept for the lock plan and the action code.
    function _health(Position storage p, ebool careful, ebool very) private returns (ebool safe) {
        Plan storage plan = p.plan;
        euint64 weighted = FHE.mul(p.stock, plan.price * VaultCore.LT_PER_CENT); // value x LT, exact
        euint64 defendHf = VaultCore.pick(careful, very, 14_000, 16_000, 18_000);
        euint64 guardHf = plan.strict ? VaultCore.pick(careful, very, 16_000, 19_000, 21_000) : defendHf;
        safe = FHE.ge(weighted, FHE.mul(p.debt, guardHf));
        plan.safe = safe;
        plan.safeDef = plan.strict ? FHE.ge(weighted, FHE.mul(p.debt, defendHf)) : safe;
        FHE.allowThis(plan.safe);
        FHE.allowThis(plan.safeDef);
    }

    /// @dev Layer 1. Returns what savings could not cover.
    function _layerOne(
        State storage s,
        Position storage p,
        address user,
        ebool safe,
        ebool careful,
        ebool very
    ) private returns (euint64 rest) {
        // What must go for the target health. Wraps only when safe, and is then unused.
        euint64 perUnit = _perUnit(p.plan.price * VaultCore.LT_PER_CENT, careful, very);
        euint64 need = FHE.sub(p.debt, FHE.shr(FHE.mul(p.stock, perUnit), 15));

        euint64 paid = _spendSavings(s, p, user, safe, need);
        p.debt = VaultCore.own(FHE.sub(p.debt, paid), user);
        s.pool.totalDebt = VaultCore.keep(FHE.sub(s.pool.totalDebt, paid));
        p.paidSinceCode = FHE.or(p.paidSinceCode, FHE.gt(paid, 0));
        FHE.allowThis(p.paidSinceCode);
        rest = FHE.select(safe, VaultCore.zero(), FHE.sub(need, paid));
    }

    /// @dev Pays up to `need` with savings: the shares move from the owner to the pool, no token moves.
    function _spendSavings(
        State storage s,
        Position storage p,
        address user,
        ebool safe,
        euint64 need
    ) private returns (euint64 paid) {
        VaultCore.Index memory index = s.ledgerIndex();
        euint64 available = VaultCore.sharesValue(p.savingsShares, index);
        paid = FHE.select(safe, VaultCore.zero(), FHE.min(need, available));
        euint64 burned = VaultCore.sharesForDebit(paid, available, p.savingsShares, index);
        p.savingsShares = VaultCore.own(FHE.sub(p.savingsShares, burned), user);
        s.pool.totalSavingsShares = VaultCore.keep(FHE.sub(s.pool.totalSavingsShares, burned));
        // The credit is never above the shares burned, so the pool needs no cap check.
        s.pool.poolShares = VaultCore.keep(FHE.add(s.pool.poolShares, VaultCore.sharesForCredit(paid, index)));
    }

    /// @dev floor((price x 70 x 2^15) / target) for each caution.
    function _perUnit(uint64 unit, ebool careful, ebool very) private returns (euint64) {
        uint256 shifted = uint256(unit) << 15;
        return
            VaultCore.pick(careful, very, uint64(shifted / 17_000), uint64(shifted / 20_000), uint64(shifted / 23_000));
    }

    /// @dev D4, D12, D13. The debt and savings are those after layer 1.
    function _sizeSale(
        State storage s,
        Position storage p,
        ebool safe,
        euint64 rest,
        ebool careful,
        ebool very
    ) private {
        Plan storage plan = p.plan;
        ebool emergency = FHE.lt(
            FHE.mul(p.stock, plan.price * VaultCore.LT_PER_CENT),
            FHE.mul(p.debt, VaultCore.EMERGENCY_HF)
        );
        plan.uncapped = plan.possiblyStale ? FHE.asEbool(false) : emergency;
        FHE.allowThis(plan.uncapped);

        euint64 sell = VaultCore.zero();
        if (plan.open && plan.confirmed) {
            euint64 want = _grossUp(p, rest, careful, very);
            ebool cooled = FHE.le(p.lastSellAt, uint64(block.timestamp) - VaultCore.cooldown(s));
            euint64 cap = FHE.shr(FHE.mul(p.stock, VaultCore.FIVE_PERCENT), 20);
            euint64 capped = FHE.select(cooled, FHE.min(want, cap), sell);
            sell = FHE.select(safe, sell, FHE.select(plan.uncapped, want, capped));
        }
        plan.sellAmount = VaultCore.keep(sell);
    }

    /// @dev Shares to sell so that the debt left fits the target:
    /// rest x T / (T x net - LT x price), rounded up, at most the stock. 0 if selling cannot raise health.
    function _grossUp(Position storage p, euint64 rest, ebool careful, ebool very) private returns (euint64) {
        uint256 price = p.plan.price;
        uint256 net = VaultCore.netPrice(p.plan.price);
        if (17_000 * net <= 7_000 * price) return VaultCore.zero();
        uint256 balanced = 17_000 * net - 7_000 * price;
        // One shift for all choices, set by the largest factor (Balanced).
        uint8 shift = VaultCore.shiftFor(17_000 * 100, balanced);
        euint64 factor = VaultCore.pick(
            careful,
            very,
            uint64(VaultCore.ceilDiv(uint256(17_000 * 100) << shift, balanced)),
            uint64(VaultCore.ceilDiv(uint256(20_000 * 100) << shift, 20_000 * net - 7_000 * price)),
            uint64(VaultCore.ceilDiv(uint256(23_000 * 100) << shift, 23_000 * net - 7_000 * price))
        );
        euint64 floored = FHE.shr(FHE.mul(rest, factor), shift);
        // One unit is added when anything is owed, so that the target is reached.
        return FHE.min(FHE.add(floored, FHE.min(rest, uint64(1))), p.stock);
    }

    /// @dev D15, D16 and capShares: the smallest of the gain's share, what health allows, what the savings
    /// limit allows and what the ledger's funding covers; 0 unless safe and the trigger is met.
    function _lockAmount(State storage s, Position storage p, uint64 price) private returns (euint64) {
        ebool t1 = FHE.eq(p.trigger, 1);
        ebool t2 = FHE.eq(p.trigger, 2);
        euint64 target = VaultCore.pick(t1, t2, 11_000, 12_000, 13_000);
        ebool up = FHE.and(p.plan.safe, FHE.le(FHE.mul(p.anchorPrice, target), price * 10_000));

        euint64 amount = FHE.min(_wanted(p, price), _headroom(p, price));
        amount = FHE.min(amount, _room(s, p, price));
        return FHE.select(up, amount, VaultCore.zero());
    }

    function _wanted(Position storage p, uint64 price) private returns (euint64) {
        euint64 rise = FHE.sub(price, FHE.min(p.anchorPrice, price));
        euint64 coarse = FHE.shr(FHE.mul(p.stock, rise), 20); // stock x rise <= 1e17
        uint256 denominator = VaultCore.BPS * price;
        uint8 shift = 20;
        while ((uint256(5_000) << (shift + 1)) / denominator <= 1e8 && shift < 60) ++shift;
        euint64 share = VaultCore.pick(
            FHE.eq(p.share, 1),
            FHE.eq(p.share, 2),
            uint64((uint256(2_000) << shift) / denominator),
            uint64((uint256(3_000) << shift) / denominator),
            uint64((uint256(5_000) << shift) / denominator)
        );
        return FHE.shr(FHE.mul(coarse, share), shift - 20);
    }

    /// @dev What may go while the rest still covers the debt at the target.
    function _headroom(Position storage p, uint64 price) private returns (euint64) {
        uint256 per = 7_000 * uint256(price);
        uint8 shift = VaultCore.shiftFor(23_000 * 100, per);
        euint64 factor = VaultCore.pick(
            FHE.eq(p.caution, 1),
            FHE.eq(p.caution, 2),
            uint64(VaultCore.ceilDiv(uint256(17_000 * 100) << shift, per)),
            uint64(VaultCore.ceilDiv(uint256(20_000 * 100) << shift, per)),
            uint64(VaultCore.ceilDiv(uint256(23_000 * 100) << shift, per))
        );
        euint64 keep = FHE.shr(FHE.mul(p.debt, factor), shift);
        euint64 usable = FHE.sub(p.stock, FHE.min(p.stock, uint64(1)));
        return FHE.sub(usable, FHE.min(usable, keep));
    }

    /// @dev Shares whose proceeds keep the savings at or below 1e13 and inside capShares.
    function _room(State storage s, Position storage p, uint64 price) private returns (euint64) {
        uint256 net = VaultCore.netPrice(price);
        if (net == 0) return VaultCore.zero();
        uint8 shift = VaultCore.shiftFor(100, net);
        uint64 perMoney = uint64((uint256(100) << shift) / net);
        euint64 spare = VaultCore.satSub(VaultCore.MAX_POSITION_MONEY, p.savingsShares);
        spare = FHE.min(spare, FHE.min(s.shareRoom(), VaultCore.MAX_POSITION_MONEY));
        return FHE.shr(FHE.mul(spare, perMoney), shift);
    }
}
