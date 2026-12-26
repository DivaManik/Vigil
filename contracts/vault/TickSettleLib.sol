// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVigilVault} from "../interfaces/IVigilVault.sol";
import {VaultCore} from "./VaultCore.sol";
import {PlanCheck} from "./PlanCheck.sol";
import {HistoryEntry, Plan, Position, State} from "./VaultTypes.sol";

/// @notice Tick steps 4 and 5 (docs/vault-spec.md 4.4): re-check and sale (P4a), then bad debt, action code
/// and keeper pay (P4b). The re-check, the sale and the stock and debt update are one transaction.
library TickSettleLib {
    using VaultCore for State;

    uint256 internal constant HISTORY_SIZE = 288;
    uint64 internal constant KEEPER_FEE = 20_000;
    uint256 internal constant RUNS_PER_ADDRESS = 250;
    uint256 internal constant RUNS_TOTAL = 2_500;

    /// @notice Checks the vault again as it is now and sells, never more than planned (D20).
    function sell(State storage s, address user) external {
        Position storage p = s.positions[user];
        if (p.phase != 3) revert IVigilVault.TickOutOfOrder(p.phase);
        if (PlanCheck.isStale(s, p)) revert IVigilVault.PlanExpired();

        VaultCore.Price memory price = s.readPrice();
        s.checkpoint();
        ebool careful = FHE.eq(p.caution, 1);
        ebool very = FHE.eq(p.caution, 2);
        (ebool safe, euint64 amount) = _recheck(s, p, price.cents, careful, very);

        // The call is made whatever the amount, so a trace shows nothing.
        FHE.allowTransient(amount, address(s.deps.marketMaker));
        (euint64 moved, euint64 paid) = s.deps.marketMaker.sell(amount);
        _apply(s, p, user, safe, moved, paid, price.cents);

        Plan storage plan = p.plan;
        plan.salePrice = price.cents;
        plan.saleOpen = s.deps.calendar.isOpen();
        plan.saleConfirmed = price.confirmed;
        s.refreshRate(user);
        p.phase = 4;
    }

    /// @notice Never stale: it uses the price and session of the sale.
    function finish(State storage s, address user) external {
        Position storage p = s.positions[user];
        if (p.phase != 4) revert IVigilVault.TickOutOfOrder(p.phase);
        s.checkpoint();
        if (p.plan.saleOpen && p.plan.saleConfirmed) _coverBadDebt(s, p, user);
        _record(p, user);
        _payKeeper(s);
        p.lastTick = uint64(block.timestamp);
        s.refreshRate(user);
        p.phase = 0;
        emit IVigilVault.Ticked(user, uint64(block.timestamp));
        emit IVigilVault.KeeperPaid(msg.sender);
    }

    /// @dev `safe` and the amount to sell, from the current stock, debt and choice and the current price.
    function _recheck(
        State storage s,
        Position storage p,
        uint64 cents,
        ebool careful,
        ebool very
    ) private returns (ebool safe, euint64 amount) {
        Plan storage plan = p.plan;
        euint64 weighted = FHE.mul(p.stock, cents * VaultCore.LT_PER_CENT);
        euint64 guardHf =
            plan.strict
                ? VaultCore.pick(careful, very, 16_000, 19_000, 21_000)
                : VaultCore.pick(careful, very, 14_000, 16_000, 18_000);
        safe = FHE.ge(weighted, FHE.mul(p.debt, guardHf));

        // Never wider than the plan.
        p.plan.stillUncapped = FHE.and(plan.uncapped, FHE.lt(weighted, FHE.mul(p.debt, VaultCore.EMERGENCY_HF)));
        FHE.allowThis(p.plan.stillUncapped);

        uint256 net = VaultCore.netPrice(cents);
        euint64 sale = VaultCore.zero();
        if (net == 0) return (safe, sale);
        sale = _sale(s, p, safe, net);
        amount = sale;
        // The profit lock needs an untouched vault and a price no lower than the one it was sized at.
        if (p.version == plan.version && cents >= plan.price) {
            amount = FHE.select(safe, FHE.min(plan.lockAmount, p.stock), sale);
        }
    }

    /// @dev Layers 2 and 3 now: at most what was planned, what the rules allow and what clears the debt.
    function _sale(State storage s, Position storage p, ebool safe, uint256 net) private returns (euint64) {
        euint64 zero = VaultCore.zero();
        ebool cooled = FHE.le(p.lastSellAt, uint64(block.timestamp) - VaultCore.cooldown(s));
        euint64 cap = FHE.shr(FHE.mul(p.stock, VaultCore.FIVE_PERCENT), 20);
        euint64 allowed = FHE.select(p.plan.stillUncapped, p.stock, FHE.select(cooled, cap, zero));
        uint8 shift = VaultCore.shiftFor(100, net);
        uint64 factor = uint64(VaultCore.ceilDiv(uint256(100) << shift, net));
        euint64 clears = FHE.add(FHE.shr(FHE.mul(p.debt, factor), shift), uint64(1)); // repays all debt
        return FHE.select(safe, zero, FHE.min(p.plan.sellAmount, FHE.min(allowed, clears)));
    }

    function _apply(
        State storage s,
        Position storage p,
        address user,
        ebool safe,
        euint64 moved,
        euint64 paid,
        uint64 cents
    ) private {
        euint64 repaid = FHE.select(safe, VaultCore.zero(), FHE.min(paid, p.debt));
        p.stock = VaultCore.own(FHE.sub(p.stock, moved), user);
        p.debt = VaultCore.own(FHE.sub(p.debt, repaid), user);
        s.pool.totalDebt = VaultCore.keep(FHE.sub(s.pool.totalDebt, repaid));
        _credit(s, p, user, repaid, FHE.sub(paid, repaid));

        ebool any = FHE.gt(moved, 0);
        p.plan.sold = FHE.and(FHE.not(safe), any);
        p.plan.locked = FHE.and(safe, any);
        FHE.allowThis(p.plan.sold);
        FHE.allowThis(p.plan.locked);
        p.lastSellAt = VaultCore.own(
            FHE.select(p.plan.sold, FHE.asEuint64(uint64(block.timestamp)), p.lastSellAt),
            user
        );
        p.anchorPrice = VaultCore.own(FHE.select(p.plan.locked, FHE.asEuint64(cents), p.anchorPrice), user);
    }

    /// @dev Proceeds: the debt part to the pool, the rest to the savings, both inside capShares. At the cap,
    /// money that gets no shares stays in the vault, unbooked.
    function _credit(State storage s, Position storage p, address user, euint64 repaid, euint64 surplus) private {
        VaultCore.Index memory index = s.ledgerIndex();
        euint64 room = s.shareRoom();
        euint64 toPool = FHE.min(VaultCore.sharesForCredit(repaid, index), room);
        s.pool.poolShares = VaultCore.keep(FHE.add(s.pool.poolShares, toPool));
        euint64 cap = VaultCore.satSub(VaultCore.CAP, p.savingsShares);
        euint64 toSavings = FHE.min(VaultCore.sharesForCredit(surplus, index), FHE.min(cap, FHE.sub(room, toPool)));
        p.savingsShares = VaultCore.own(FHE.add(p.savingsShares, toSavings), user);
        s.pool.totalSavingsShares = VaultCore.keep(FHE.add(s.pool.totalSavingsShares, toSavings));
    }

    /// @dev D17: the reserve pays only when the vault holds neither stock nor savings. No tokens move.
    function _coverBadDebt(State storage s, Position storage p, address user) private {
        ebool none = FHE.and(FHE.eq(p.stock, 0), FHE.eq(p.savingsShares, 0));
        euint64 cover = FHE.select(none, FHE.min(p.debt, s.pool.reserveFund), VaultCore.zero());
        s.pool.reserveFund = VaultCore.keep(FHE.sub(s.pool.reserveFund, cover));
        p.debt = VaultCore.own(FHE.sub(p.debt, cover), user);
        s.pool.totalDebt = VaultCore.keep(FHE.sub(s.pool.totalDebt, cover));
    }

    /// @dev D21: priority 5, 4, then 6 or 7, then 3 or 2, then 1.
    function _record(Position storage p, address user) private {
        euint8 code = _code(p);
        p.lastAction = code;
        FHE.allowThis(code);
        FHE.allow(code, user);
        p.history[p.runCount % HISTORY_SIZE] = HistoryEntry(uint64(block.timestamp), code);
        ++p.runCount;
        p.paidSinceCode = FHE.asEbool(false);
        FHE.allowThis(p.paidSinceCode);
    }

    function _code(Position storage p) private returns (euint8) {
        Plan storage plan = p.plan;
        ebool careful = FHE.eq(p.caution, 1);
        ebool very = FHE.eq(p.caution, 2);
        euint64 weighted = FHE.mul(p.stock, plan.salePrice * VaultCore.LT_PER_CENT);
        ebool belowDefend = FHE.lt(weighted, FHE.mul(p.debt, VaultCore.pick(careful, very, 14_000, 16_000, 18_000)));
        ebool unsafeNow =
            plan.strict
                ? FHE.lt(weighted, FHE.mul(p.debt, VaultCore.pick(careful, very, 16_000, 19_000, 21_000)))
                : belowDefend;

        euint8 waitCode = plan.saleOpen ? FHE.asEuint8(7) : FHE.select(belowDefend, FHE.asEuint8(6), FHE.asEuint8(7));
        euint8 savingsCode = plan.strict ? FHE.select(plan.safeDef, FHE.asEuint8(3), FHE.asEuint8(2)) : FHE.asEuint8(2);
        euint8 code = FHE.select(plan.locked, FHE.asEuint8(1), FHE.asEuint8(0));
        code = FHE.select(p.paidSinceCode, savingsCode, code);
        code = FHE.select(unsafeNow, waitCode, code);
        euint8 saleCode = FHE.select(plan.stillUncapped, FHE.asEuint8(5), FHE.asEuint8(4));
        return FHE.select(plan.sold, saleCode, code);
    }

    /// @dev D24: the fee comes from the keeper fund only. The limits count completed runs, since whether one
    /// was paid is secret.
    function _payKeeper(State storage s) private {
        uint256 day = block.timestamp / 1 days;
        bool eligible = s.keeperRuns[day][msg.sender] < RUNS_PER_ADDRESS;
        ++s.keeperRuns[day][msg.sender];
        if (eligible) {
            eligible = s.keeperRunsTotal[day] < RUNS_TOTAL;
            ++s.keeperRunsTotal[day];
        }

        euint64 fee = VaultCore.zero();
        // The share cost of the fee is public.
        uint64 cost = uint64((uint256(KEEPER_FEE) * s.ledgerIndex().redeem + (1 << 19) - 1) >> 19);
        if (eligible) {
            fee = FHE.select(FHE.ge(s.pool.keeperFund, KEEPER_FEE), FHE.asEuint64(KEEPER_FEE), fee);
            fee = FHE.select(FHE.ge(s.pool.poolShares, cost), fee, VaultCore.zero()); // never wrap the pool
        }
        FHE.allowTransient(fee, address(s.deps.money));
        euint64 moved = s.deps.money.confidentialTransfer(msg.sender, fee);
        euint64 burned = FHE.select(FHE.gt(moved, 0), FHE.asEuint64(cost), VaultCore.zero());
        s.pool.poolShares = VaultCore.keep(FHE.sub(s.pool.poolShares, burned));
        s.pool.keeperFund = VaultCore.keep(FHE.sub(s.pool.keeperFund, moved));
    }
}
