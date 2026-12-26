// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64, euint128, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVigilVault} from "../interfaces/IVigilVault.sol";
import {VaultCore} from "./VaultCore.sol";
import {Lender, State} from "./VaultTypes.sol";

/// @notice Lender calls and the demo seed (docs/vault-spec.md section 5).
library LendingLib {
    using VaultCore for State;

    function supply(State storage s, externalEuint64 amount, bytes calldata proof) external {
        euint64 asked = FHE.fromExternal(amount, proof);
        s.deps.ledger.accrue();
        s.checkpoint();
        Lender storage lender = s.accrueLender(msg.sender);
        euint64 limit = FHE.min(VaultCore.satSub(VaultCore.MAX_POOL_MONEY, s.pool.totalSupplied), s.openRoom());
        euint64 accepted = FHE.select(FHE.le(asked, limit), asked, VaultCore.zero());
        euint64 shares = s.pool.poolShares;
        euint64 more = FHE.add(shares, VaultCore.poolCredit(accepted, s.ledgerIndex()));
        euint64 moved = _pull(s, accepted);
        s.pool.poolShares = VaultCore.keep(VaultCore.ifMoved(moved, accepted, more, shares));
        lender.balance = VaultCore.own(FHE.add(lender.balance, moved), msg.sender);
        s.pool.totalSupplied = VaultCore.keep(FHE.add(s.pool.totalSupplied, moved));
        s.lastMoved[msg.sender] = VaultCore.own(moved, msg.sender);
        s.refreshRate(msg.sender);
        emit IVigilVault.Supplied(msg.sender);
    }

    /// @notice Pays min(amount, balance, pool cash). Never paused.
    function withdrawSupply(State storage s, externalEuint64 amount, bytes calldata proof) external {
        euint64 asked = FHE.fromExternal(amount, proof);
        s.deps.ledger.accrue();
        s.checkpoint();
        Lender storage lender = s.accrueLender(msg.sender);
        VaultCore.Index memory index = s.ledgerIndex();
        euint128 cash = s.poolCash(index);
        euint64 out = FHE.min(FHE.min(asked, FHE.asEuint64(cash)), lender.balance); // the deep value last
        euint64 shares = s.pool.poolShares;
        euint64 left = s.poolAfterDebit(out, cash, index);
        FHE.allowTransient(out, address(s.deps.money));
        euint64 moved = s.deps.money.confidentialTransfer(msg.sender, out);
        s.pool.poolShares = VaultCore.keep(VaultCore.ifMoved(moved, out, left, shares));
        lender.balance = VaultCore.own(FHE.sub(lender.balance, moved), msg.sender);
        s.pool.totalSupplied = VaultCore.keep(FHE.sub(s.pool.totalSupplied, moved));
        s.lastMoved[msg.sender] = VaultCore.own(moved, msg.sender);
        s.refreshRate(msg.sender);
        emit IVigilVault.SupplyWithdrawn(msg.sender);
    }

    /// @notice Permissionless: books a lender's interest. The fraction of a unit that cannot be booked is kept
    /// for the next call, so calling it often takes nothing from the lender. An address that never supplied
    /// or withdrew is left alone and learns no rate.
    function accrueLender(State storage s, address who) external {
        s.checkpoint();
        Lender storage lender = s.lenders[who];
        if (!lender.known) return;
        euint64 delta = FHE.sub(s.pool.lenderAcc, lender.snapshot);
        euint128 product = FHE.mul(FHE.asEuint128(lender.balance), FHE.asEuint128(delta));
        product = FHE.add(product, FHE.asEuint128(lender.carry));
        euint64 interest = FHE.asEuint64(FHE.shr(product, 52));
        lender.carry = VaultCore.keep(FHE.asEuint64(FHE.and(product, uint128((1 << 52) - 1))));
        lender.balance = VaultCore.own(FHE.add(lender.balance, interest), who);
        s.pool.totalSupplied = VaultCore.keep(FHE.add(s.pool.totalSupplied, interest));
        lender.snapshot = s.pool.lenderAcc;
        s.refreshRate(who);
    }

    /// @notice Demo mode only (D28). On mainnet the keeper fund fills only from the 5% share.
    function seedKeeperFund(State storage s, externalEuint64 amount, bytes calldata proof) external {
        if (!s.deps.demoMode) revert IVigilVault.DemoOnly();
        euint64 asked = FHE.fromExternal(amount, proof);
        s.checkpoint();
        euint64 moved = _pull(s, asked);
        s.pool.keeperFund = VaultCore.keep(FHE.add(s.pool.keeperFund, moved));
        euint64 credit = FHE.min(VaultCore.poolCredit(moved, s.ledgerIndex()), s.shareRoom());
        s.pool.poolShares = VaultCore.keep(FHE.add(s.pool.poolShares, credit));
        s.refreshRate(msg.sender);
        emit IVigilVault.KeeperFundSeeded(msg.sender);
    }

    function _pull(State storage s, euint64 amount) private returns (euint64) {
        FHE.allowTransient(amount, address(s.deps.money));
        return s.deps.money.confidentialTransferFrom(msg.sender, address(this), amount);
    }
}
