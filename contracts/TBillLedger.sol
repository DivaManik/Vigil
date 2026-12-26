// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {ITBillLedger} from "./interfaces/ITBillLedger.sol";

/// @title TBillLedger (MOCK, demo only)
/// @notice Stands in for a T-bill product. No T-bills exist behind it. It publishes an index that
/// compounds at 3.5% per year and pays the vault the matching yield in real cUSDC that someone
/// pre-funded with `fund`. It holds no user balances and no encrypted accounting (D33).
///
/// The vault keeps the shares, so the ledger cannot know how many there are. It pays for the public
/// upper bound `capShares`: each rise of the index sends the vault capShares * rise / 1e9. As long
/// as the vault holds at most `capShares` shares, every credited unit is already in the vault.
/// Yield paid for shares that do not exist stays in the vault as surplus.
///
/// Whoever funds the ledger cannot take anything back, and in particular cannot take yield already
/// credited: the ledger has no withdrawal function, and every unit behind `index()` has already left
/// it for the vault. What is not yet credited can only leave as yield, through `accrue`.
///
/// When the funding is used up the index stops at `indexCeiling` and `accruing()` turns false.
/// Funding more resumes growth from that moment, never retroactively.
contract TBillLedger is ITBillLedger, ZamaMultiChainConfig {
    using SafeERC20 for IERC20;

    /// @dev 1.035^(1/31536000) in ray (1e27): 3.5% per 365 days, compounded every second.
    uint256 private constant RATE_PER_SECOND = 1_000_000_001_090_862_085_746_321_732;
    uint256 private constant RAY = 1e27;
    uint64 private constant INDEX_ONE = 1e9;
    /// @dev The index stays below 2.0, a bound the vault arithmetic relies on.
    uint64 private constant INDEX_LIMIT = 2e9 - 1;
    /// @dev Ray to the 1e9 scale of the index.
    uint256 private constant SCALE = 1e18;

    address public immutable deployer;
    IERC7984ERC20Wrapper public immutable money;
    uint64 public immutable capShares;

    address public vault;
    uint64 public index;
    uint64 public indexCeiling;

    uint256 private _checkpointRay;
    uint256 private _checkpointAt;

    event VaultSet(address indexed vault);
    event Funded(address indexed funder, uint64 indexCeiling);
    event Accrued(uint64 index);

    error OnlyDeployer();
    error VaultAlreadySet();
    error VaultNotSet();
    error BadParameter();

    constructor(IERC7984ERC20Wrapper money_, uint64 capShares_) {
        if (capShares_ == 0) revert BadParameter();
        deployer = msg.sender;
        money = money_;
        capShares = capShares_;
        index = INDEX_ONE;
        indexCeiling = INDEX_ONE;
        _checkpointRay = RAY;
        _checkpointAt = block.timestamp;
    }

    /// @notice One time, by the deployer. Growth starts no earlier than this.
    function setVault(address vault_) external {
        if (msg.sender != deployer) revert OnlyDeployer();
        if (vault != address(0)) revert VaultAlreadySet();
        if (vault_ == address(0)) revert BadParameter();
        vault = vault_;
        _checkpointAt = block.timestamp;
        emit VaultSet(vault_);
    }

    /// @inheritdoc ITBillLedger
    /// @dev Anyone may call it. There is no way to take the funding out except as yield. Reverts
    /// for an amount too small to raise the ceiling, or one that would take it to 2.0.
    function fund(uint256 underlyingAmount) external {
        uint256 rate = money.rate();
        uint256 used = underlyingAmount - (underlyingAmount % rate);
        uint256 rise = ((used / rate) * INDEX_ONE) / capShares;
        if (rise == 0 || rise > INDEX_LIMIT - indexCeiling) revert BadParameter();

        if (vault != address(0)) {
            _checkpointRay = _indexRay();
            _checkpointAt = block.timestamp;
        }
        uint64 ceiling = indexCeiling + uint64(rise);
        indexCeiling = ceiling;
        emit Funded(msg.sender, ceiling);

        IERC20 underlying = IERC20(money.underlying());
        underlying.safeTransferFrom(msg.sender, address(this), used);
        underlying.forceApprove(address(money), used);
        money.wrap(address(this), used);
    }

    /// @inheritdoc ITBillLedger
    function accrue() external returns (uint64 newIndex) {
        if (vault == address(0)) revert VaultNotSet();
        uint64 old = index;
        newIndex = pendingIndex();
        // Differences of running totals, so that rounding never loses or invents a unit.
        uint256 due = _paidAt(newIndex) - _paidAt(old);
        if (due == 0) return old;

        index = newIndex;
        emit Accrued(newIndex);
        euint64 amount = FHE.asEuint64(uint64(due));
        FHE.allowTransient(amount, address(money));
        money.confidentialTransfer(vault, amount);
    }

    /// @inheritdoc ITBillLedger
    function pendingIndex() public view returns (uint64) {
        if (vault == address(0)) return index;
        return uint64(_indexRay() / SCALE);
    }

    /// @inheritdoc ITBillLedger
    function accruing() external view returns (bool) {
        return pendingIndex() < indexCeiling;
    }

    /// @dev cUSDC paid in total once the index stands at `at`; never more than was funded.
    function _paidAt(uint64 at) private view returns (uint256) {
        return (uint256(capShares) * (at - INDEX_ONE)) / INDEX_ONE;
    }

    /// @dev Checkpoint compounded to now, stopped at the funded ceiling.
    function _indexRay() private view returns (uint256) {
        uint256 ceiling = uint256(indexCeiling) * SCALE;
        uint256 value = _checkpointRay;
        uint256 factor = RATE_PER_SECOND;
        uint256 elapsed = block.timestamp - _checkpointAt;
        // Square and multiply. The factor is capped at the ceiling: since value >= 1 ray, a factor
        // that large reaches the ceiling anyway, and the cap keeps every product inside 256 bits.
        while (elapsed != 0 && value < ceiling) {
            if (elapsed & 1 != 0) value = (value * factor) / RAY;
            factor = (factor * factor) / RAY;
            if (factor > ceiling) factor = ceiling;
            elapsed >>= 1;
        }
        return value < ceiling ? value : ceiling;
    }
}
