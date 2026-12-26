// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity 0.8.27;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IDemoMarketMaker} from "../interfaces/IDemoMarketMaker.sol";
import {ProtoToken, ProtoMarket} from "./TickPrototype.sol";
import {TickPhases} from "./TickPhases.sol";

/// G4 only: TickPhases whose sale goes through the real DemoMarketMaker.sell.
contract TickPhasesBuyer is TickPhases {
    IDemoMarketMaker public buyer;

    constructor(ProtoToken stockToken_, ProtoToken money_, ProtoMarket market_) TickPhases(stockToken_, money_, market_) {}

    function setBuyer(IDemoMarketMaker buyer_) external {
        buyer = buyer_;
        IERC7984(address(stockToken)).setOperator(address(buyer_), type(uint48).max);
    }

    function _transfer(ebool safe, euint64 amount) internal virtual override {
        euint64 zero = FHE.asEuint64(0);
        FHE.allowTransient(amount, address(buyer));
        (euint64 moved, euint64 paid) = buyer.sell(amount);
        _apply(safe, moved, paid);
    }

    function _apply(ebool safe, euint64 moved, euint64 paid) internal {
        euint64 zero = FHE.asEuint64(0);
        euint64 repaid = FHE.select(safe, zero, FHE.min(paid, debt));
        stock = _keep(FHE.sub(stock, moved));
        debt = _keep(FHE.sub(debt, repaid));
        totalDebt = _keep(FHE.sub(totalDebt, repaid));
        poolShares = _keep(FHE.add(poolShares, _toShares(repaid)));
        savingsShares = _keep(FHE.add(savingsShares, _toShares(FHE.sub(paid, repaid))));

        ebool any_ = FHE.gt(moved, 0);
        _sold = FHE.and(FHE.not(safe), any_);
        _locked = FHE.and(safe, any_);
        lastSaleAt = _keep(FHE.select(_sold, FHE.asEuint64(uint64(block.timestamp)), lastSaleAt));
        anchorPrice = _keep(FHE.select(_locked, FHE.asEuint64(priceCents), anchorPrice));
    }
}

/// Four transaction variant: the sale and the bookkeeping after it are separate.
contract TickPhasesBuyerSplit is TickPhasesBuyer {
    euint64 private _moved;
    euint64 private _paid;
    ebool private _planSafe;

    constructor(ProtoToken stockToken_, ProtoToken money_, ProtoMarket market_) TickPhasesBuyer(stockToken_, money_, market_) {}

    function tickSell() external {
        _checkpoint();
        _recheckAndSell();
    }

    function tickFinish() external {
        _checkpoint();
        _apply(_planSafe, _moved, _paid);
        _finish();
        _refreshRate();
    }

    function _transfer(ebool safe, euint64 amount) internal virtual override {
        FHE.allowTransient(amount, address(buyer));
        (_moved, _paid) = buyer.sell(amount);
        _planSafe = safe;
        FHE.allowThis(_moved);
        FHE.allowThis(_paid);
        FHE.allowThis(_planSafe);
        FHE.allowThis(_stillUncapped);
    }
}

/// Buyer's money token: ProtoToken plus the zero wrap the market's constructor calls.
contract ProtoMoney is ProtoToken {
    constructor() ProtoToken("pUSDC") {}

    function wrap(address to, uint256) external returns (euint64) {
        euint64 none = FHE.asEuint64(0);
        _mint(to, none);
        return none;
    }
}

contract ProtoPrice {
    uint64 public price = 40_000;

    function set(uint64 price_) external {
        price = price_;
    }

    function peek() external view returns (uint64, bool, bool, bool) {
        return (price, true, true, false);
    }
}
