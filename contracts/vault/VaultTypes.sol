// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {ebool, euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IDemoMarketMaker} from "../interfaces/IDemoMarketMaker.sol";
import {IPriceSource} from "../interfaces/IPriceSource.sol";
import {ITBillLedger} from "../interfaces/ITBillLedger.sol";
import {IUsEquityCalendar} from "../interfaces/IUsEquityCalendar.sol";

// The vault's storage. The libraries in this folder run by delegatecall on it, so FHE permissions and
// token balances are the vault's own.

/// @dev What the tick steps leave for each other (docs/vault-spec.md 4.1).
struct Plan {
    uint32 version;
    uint64 price;
    uint64 startedAt;
    bool confirmed;
    bool possiblyStale;
    bool open;
    bool strict;
    // written by tickSell for tickFinish
    uint64 salePrice;
    bool saleOpen;
    bool saleConfirmed;
    ebool safe;
    ebool safeDef;
    ebool uncapped;
    euint64 sellAmount;
    euint64 lockAmount;
    ebool sold;
    ebool locked;
    ebool stillUncapped;
}

struct HistoryEntry {
    uint64 at;
    euint8 code;
}

struct Position {
    bool open;
    uint8 phase;
    uint32 version;
    uint64 lastTick;
    uint256 runCount;
    euint64 stock;
    euint64 debt;
    euint64 savingsShares;
    euint64 anchorPrice;
    euint64 lastSellAt;
    euint64 borrowSnap;
    euint8 trigger;
    euint8 share;
    euint8 caution;
    euint8 lastAction;
    ebool paidSinceCode;
    Plan plan;
    mapping(uint256 slot => HistoryEntry) history;
}

struct Lender {
    bool known;
    euint64 balance;
    euint64 snapshot;
    /// @dev Interest below one unit, in 2^-52 units, left by the last `accrueLender`.
    euint64 carry;
}

/// @dev No account but the vault is ever allowed on these (D23); only the three rates are.
struct PoolState {
    euint64 totalDebt;
    euint64 totalSupplied;
    euint64 reserveFund;
    euint64 keeperFund;
    euint64 poolShares;
    euint64 totalSavingsShares;
    euint64 borrowApr;
    euint64 lenderAprOn;
    euint64 lenderAprOff;
    euint64 borrowAcc;
    euint64 lenderAcc;
    uint64 lastCheckpoint;
    uint64 lastCeiling;
}

/// @dev Set once by the constructor. Nothing writes them again.
struct Deps {
    IERC7984ERC20Wrapper stock;
    IERC7984ERC20Wrapper money;
    IPriceSource priceSource;
    IUsEquityCalendar calendar;
    ITBillLedger ledger;
    IDemoMarketMaker marketMaker;
    uint64 capShares;
    bool demoMode;
}

struct State {
    Deps deps;
    PoolState pool;
    mapping(address user => Position) positions;
    mapping(address lender => Lender) lenders;
    mapping(address account => euint64) lastMoved;
    mapping(uint256 day => mapping(address keeper => uint256)) keeperRuns;
    mapping(uint256 day => uint256) keeperRunsTotal;
}
