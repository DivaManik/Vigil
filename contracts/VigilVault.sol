// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IDemoMarketMaker} from "./interfaces/IDemoMarketMaker.sol";
import {IPriceSource} from "./interfaces/IPriceSource.sol";
import {ITBillLedger} from "./interfaces/ITBillLedger.sol";
import {IUsEquityCalendar} from "./interfaces/IUsEquityCalendar.sol";
import {IVigilVault} from "./interfaces/IVigilVault.sol";
import {LendingLib} from "./vault/LendingLib.sol";
import {PlanCheck} from "./vault/PlanCheck.sol";
import {PositionLib} from "./vault/PositionLib.sol";
import {TickPlanLib} from "./vault/TickPlanLib.sol";
import {TickSettleLib} from "./vault/TickSettleLib.sol";
import {VaultCore} from "./vault/VaultCore.sol";
import {HistoryEntry, Position, State} from "./vault/VaultTypes.sol";

/// @title VigilVault
/// @notice Confidential stock lending: positions, the lender pool, encrypted rates, the reserve and keeper
/// funds, and the five step tick that guards a vault (docs/vault-spec.md, docs/decisions.md).
///
/// The logic is in the libraries under contracts/vault, linked at deployment and run by delegatecall, only
/// because one contract cannot hold it under the 24 KB limit. There is no proxy and nothing is upgradeable.
/// Every constant is compiled in: the admin can pause `borrow` and `supply`, and nothing else.
///
/// The admin is never allowed to decrypt anything, no value is made publicly decryptable and no event
/// carries an amount.
contract VigilVault is IVigilVault, ZamaMultiChainConfig, Ownable2Step, Pausable, ReentrancyGuardTransient {
    State private _s;

    constructor(
        IERC7984ERC20Wrapper stockToken_,
        IERC7984ERC20Wrapper moneyToken_,
        IPriceSource priceSource_,
        IUsEquityCalendar calendar_,
        ITBillLedger ledger_,
        IDemoMarketMaker marketMaker_,
        bool demoMode_,
        address admin
    ) Ownable(admin) {
        // The units of docs/vault-spec.md 1 assume 6 decimals, and its share math a capShares that fits.
        uint64 capShares = ledger_.capShares();
        if (stockToken_.decimals() != 6 || moneyToken_.decimals() != 6 || capShares > 1e18) revert BadParameter();

        _s.deps.stock = stockToken_;
        _s.deps.money = moneyToken_;
        _s.deps.priceSource = priceSource_;
        _s.deps.calendar = calendar_;
        _s.deps.ledger = ledger_;
        _s.deps.marketMaker = marketMaker_;
        _s.deps.capShares = capShares;
        _s.deps.demoMode = demoMode_;

        _s.pool.totalDebt = _zero();
        _s.pool.totalSupplied = _zero();
        _s.pool.reserveFund = _zero();
        _s.pool.keeperFund = _zero();
        _s.pool.poolShares = _zero();
        _s.pool.totalSavingsShares = _zero();
        _s.pool.borrowAcc = _zero();
        _s.pool.lenderAcc = _zero();
        _s.pool.borrowApr = VaultCore.keep(FHE.asEuint64(500));
        _s.pool.lenderAprOn = VaultCore.keep(FHE.asEuint64(325));
        _s.pool.lenderAprOff = _zero();
        _s.pool.lastCheckpoint = uint64(block.timestamp);
        _s.pool.lastCeiling = ledger_.indexCeiling();

        // A transfer from a balance that was never written reverts.
        stockToken_.wrap(address(this), 0);
        moneyToken_.wrap(address(this), 0);
        stockToken_.setOperator(address(marketMaker_), type(uint48).max);
    }

    // ---------------------------------------------------------------- owner of a position (msg.sender)

    function openVault(
        externalEuint8 trigger,
        externalEuint8 share,
        externalEuint8 caution,
        bytes calldata inputProof
    ) external nonReentrant {
        PositionLib.openVault(_s, trigger, share, caution, inputProof);
    }

    function setChoices(
        externalEuint8 trigger,
        externalEuint8 share,
        externalEuint8 caution,
        bytes calldata inputProof
    ) external nonReentrant {
        PositionLib.setChoices(_s, trigger, share, caution, inputProof);
    }

    function deposit(externalEuint64 amount, bytes calldata inputProof) external nonReentrant {
        PositionLib.deposit(_s, amount, inputProof);
    }

    function borrow(externalEuint64 amount, bytes calldata inputProof) external nonReentrant {
        PositionLib.borrow(_s, amount, inputProof, paused());
    }

    function repay(externalEuint64 amount, bytes calldata inputProof) external nonReentrant {
        PositionLib.repay(_s, amount, inputProof);
    }

    function withdrawStock(externalEuint64 amount, bytes calldata inputProof) external nonReentrant {
        PositionLib.withdrawStock(_s, amount, inputProof);
    }

    function withdrawSavings(externalEuint64 amount, bytes calldata inputProof) external nonReentrant {
        PositionLib.withdrawSavings(_s, amount, inputProof);
    }

    // ---------------------------------------------------------------- lender (msg.sender)

    function supply(externalEuint64 amount, bytes calldata inputProof) external nonReentrant whenOpen {
        LendingLib.supply(_s, amount, inputProof);
    }

    function withdrawSupply(externalEuint64 amount, bytes calldata inputProof) external nonReentrant {
        LendingLib.withdrawSupply(_s, amount, inputProof);
    }

    // ---------------------------------------------------------------- keeper, open to anyone, never paused

    function accrueLender(address lender) external nonReentrant {
        LendingLib.accrueLender(_s, lender);
    }

    function tickAccrue(address user) external nonReentrant {
        TickPlanLib.accrue(_s, user);
    }

    function tickDefend(address user) external nonReentrant {
        TickPlanLib.defend(_s, user);
    }

    function tickLockPlan(address user) external nonReentrant {
        TickPlanLib.lockPlan(_s, user);
    }

    function tickSell(address user) external nonReentrant {
        TickSettleLib.sell(_s, user);
    }

    function tickFinish(address user) external nonReentrant {
        TickSettleLib.finish(_s, user);
    }

    // ---------------------------------------------------------------- demo and admin

    function seedKeeperFund(externalEuint64 amount, bytes calldata inputProof) external nonReentrant {
        LendingLib.seedKeeperFund(_s, amount, inputProof);
    }

    /// @dev A pause must not outlive the only account that can lift it.
    function renounceOwnership() public override onlyOwner {
        if (paused()) revert IVigilVault.ActionPaused();
        super.renounceOwnership();
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function owner() public view override(Ownable, IVigilVault) returns (address) {
        return super.owner();
    }

    function pendingOwner() public view override(Ownable2Step, IVigilVault) returns (address) {
        return super.pendingOwner();
    }

    function transferOwnership(address newOwner) public override(Ownable2Step, IVigilVault) {
        super.transferOwnership(newOwner);
    }

    function acceptOwnership() public override(Ownable2Step, IVigilVault) {
        super.acceptOwnership();
    }

    function paused() public view override(Pausable, IVigilVault) returns (bool) {
        return super.paused();
    }

    // ---------------------------------------------------------------- views (docs/vault-spec.md 5.1)

    function phaseOf(address user) external view returns (uint8) {
        return _s.positions[user].phase;
    }

    function planStartedAt(address user) external view returns (uint64) {
        return _s.positions[user].plan.startedAt;
    }

    function layer1Pending(address user) external view returns (bool) {
        return PlanCheck.layer1Pending(_s, _s.positions[user]);
    }

    function planStale(address user) external view returns (bool) {
        Position storage p = _s.positions[user];
        return p.phase != 0 && p.phase != 4 && PlanCheck.isStale(_s, p);
    }

    function runCount(address user) external view returns (uint256) {
        return _s.positions[user].runCount;
    }

    function historyAt(address user, uint256 i) external view returns (uint64 at, euint8 code) {
        Position storage p = _s.positions[user];
        if (i >= p.runCount || i >= TickSettleLib.HISTORY_SIZE) revert BadParameter();
        HistoryEntry storage entry = p.history[(p.runCount - 1 - i) % TickSettleLib.HISTORY_SIZE];
        return (entry.at, entry.code);
    }

    function lastMoved(address account) external view returns (euint64) {
        return _s.lastMoved[account];
    }

    function positionOf(address user) external view returns (PositionView memory v) {
        Position storage p = _s.positions[user];
        v.open = p.open;
        v.lastTick = p.lastTick;
        v.stock = p.stock;
        v.debt = p.debt;
        v.savingsShares = p.savingsShares;
        v.anchorPrice = p.anchorPrice;
        v.trigger = p.trigger;
        v.share = p.share;
        v.caution = p.caution;
        v.lastSellAt = p.lastSellAt;
        v.lastAction = p.lastAction;
    }

    function lenderOf(address account) external view returns (euint64) {
        return _s.lenders[account].balance;
    }

    function currentRates() external view returns (euint64 borrowApr, euint64 lenderAprOn, euint64 lenderAprOff) {
        return (_s.pool.borrowApr, _s.pool.lenderAprOn, _s.pool.lenderAprOff);
    }

    function lenderPaused() external view returns (bool) {
        return _s.deps.ledger.pendingIndex() >= _s.pool.lastCeiling;
    }

    function keeperRuns(uint256 day, address keeper) external view returns (uint256) {
        return _s.keeperRuns[day][keeper];
    }

    function keeperRunsTotal(uint256 day) external view returns (uint256) {
        return _s.keeperRunsTotal[day];
    }

    // ---------------------------------------------------------------- deployment

    function demoMode() external view returns (bool) {
        return _s.deps.demoMode;
    }

    function stockToken() external view returns (address) {
        return address(_s.deps.stock);
    }

    function moneyToken() external view returns (address) {
        return address(_s.deps.money);
    }

    function priceSource() external view returns (address) {
        return address(_s.deps.priceSource);
    }

    function calendar() external view returns (address) {
        return address(_s.deps.calendar);
    }

    function ledger() external view returns (address) {
        return address(_s.deps.ledger);
    }

    function marketMaker() external view returns (address) {
        return address(_s.deps.marketMaker);
    }

    modifier whenOpen() {
        if (paused()) revert ActionPaused();
        _;
    }

    function _zero() private returns (euint64) {
        return VaultCore.keep(VaultCore.zero());
    }
}
