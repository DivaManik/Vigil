// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title IVigilVault
/// @notice The vault as the website and the keeper see it (docs/vault-spec.md, decisions D1 to D38).
///
/// Units: cTSLAB and money have 6 decimals, prices are US cents, rates are basis points per year.
///
/// Reverts happen only for public conditions. A request that fails an encrypted condition moves 0 and
/// the transaction succeeds; `lastMoved` tells the caller what moved. No event carries an amount.
///
/// Amounts and choices come in as encrypted inputs made for the vault and the caller. Before `deposit`,
/// `repay`, `supply` or `seedKeeperFund` the caller makes the vault an ERC-7984 operator of the token.
///
/// Constructor of the implementation, in this order (Solidity interfaces cannot declare it):
/// `(IERC7984ERC20Wrapper stockToken, IERC7984ERC20Wrapper moneyToken, IPriceSource priceSource,
///   IUsEquityCalendar calendar, ITBillLedger ledger, IDemoMarketMaker marketMaker, bool demoMode,
///   address admin)`.
/// It opens its own balances with `wrap(address(this), 0)` on both tokens and makes `marketMaker` its
/// operator of `stockToken`.
interface IVigilVault {
    /// @notice Public fields of a position and the handles only its owner can decrypt.
    struct PositionView {
        bool open;
        /// @dev Time of the last completed tick.
        uint64 lastTick;
        euint64 stock;
        euint64 debt;
        /// @dev Vault-internal shares of the ledger index, not money.
        euint64 savingsShares;
        /// @dev Cents per share.
        euint64 anchorPrice;
        /// @dev 0, 1 or 2; see docs/vault-spec.md section 1.
        euint8 trigger;
        euint8 share;
        euint8 caution;
        /// @dev Unix seconds.
        euint64 lastSellAt;
        /// @dev Action code 0 to 7, docs/vault-spec.md section 4.5.
        euint8 lastAction;
    }

    event VaultOpened(address indexed user);
    event ChoicesUpdated(address indexed user);
    event Deposited(address indexed user);
    event Borrowed(address indexed user);
    event Repaid(address indexed user);
    event Withdrawn(address indexed user);
    event SavingsWithdrawn(address indexed user);
    event Supplied(address indexed lender);
    event SupplyWithdrawn(address indexed lender);
    event KeeperFundSeeded(address indexed from);
    /// @notice A tick completed (`tickFinish`). A tick stopped by an unusable price emits nothing.
    event Ticked(address indexed user, uint64 timestamp);
    /// @notice Emitted with every completed tick, whether or not a fee was paid: the amount is secret.
    event KeeperPaid(address indexed keeper);

    error BadParameter();
    error VaultAlreadyOpen();
    error VaultNotOpen();
    /// @notice `borrow` needs a price that is valid, confirmed and not possibly stale.
    error PriceNotUsable();
    /// @notice `borrow` while the market is closed, with no closing price of the session that just closed.
    error NoClosingPrice();
    /// @notice `borrow` or `supply` while paused.
    error ActionPaused();
    /// @notice Only in demo mode.
    error DemoOnly();
    /// @notice The step needs another phase: `tickDefend` 1, `tickLockPlan` 2, `tickSell` 3, `tickFinish` 4.
    /// `tickAccrue` at phase 4 reverts with this too: finish that tick first.
    error TickOutOfOrder(uint8 phase);
    /// @notice The plan is stale (D25). Start again with `tickAccrue`.
    error PlanExpired();
    /// @notice `tickAccrue` while another plan is still fresh. Continue that one.
    error PlanStillFresh();

    // ---------------------------------------------------------------- owner of a position (msg.sender)

    /// @notice Opens the caller's vault. An index above 2 counts as 0.
    function openVault(
        externalEuint8 trigger,
        externalEuint8 share,
        externalEuint8 caution,
        bytes calldata inputProof
    ) external;

    function setChoices(
        externalEuint8 trigger,
        externalEuint8 share,
        externalEuint8 caution,
        bytes calldata inputProof
    ) external;

    /// @notice Deposits cTSLAB. Needs no price. Above 10,000 shares in the vault, moves 0.
    function deposit(externalEuint64 amount, bytes calldata inputProof) external;

    /// @notice All or nothing. Reverts when the price is unusable, when paused, or while the market is closed
    /// without a recorded closing price. While closed or in a pre-close window total debt stays within 30% of
    /// the shares' value, taken while closed at the lower of the closing and the current price.
    function borrow(externalEuint64 amount, bytes calldata inputProof) external;

    /// @notice Repays up to the debt. No price, never paused.
    function repay(externalEuint64 amount, bytes calldata inputProof) external;

    /// @notice Takes shares out while the target health still holds (D22); while closed or in a pre-close
    /// window the 30% rule of `borrow` applies instead. Never paused.
    function withdrawStock(externalEuint64 amount, bytes calldata inputProof) external;

    /// @notice Takes savings out, in money (D27). Pays 0 below the target or while a tick owes layer 1. While the
    /// market is closed the target is measured at the lower of the closing and the current price (D38).
    function withdrawSavings(externalEuint64 amount, bytes calldata inputProof) external;

    // ---------------------------------------------------------------- lender (msg.sender)

    function supply(externalEuint64 amount, bytes calldata inputProof) external;

    /// @notice Pays min(amount, balance, pool cash). Never paused.
    function withdrawSupply(externalEuint64 amount, bytes calldata inputProof) external;

    // ---------------------------------------------------------------- keeper, open to anyone, never paused

    /// @notice Books a lender's interest.
    function accrueLender(address lender) external;

    /// @notice Tick step 1 of 5: accrue, then record the public plan. Needs phase 0, or phase 1 to 3 with
    /// a stale plan. With an unusable price it accrues only and leaves phase 0.
    function tickAccrue(address user) external;

    /// @notice Tick step 2 of 5: repay from savings and size the sale. Needs a fresh plan.
    function tickDefend(address user) external;

    /// @notice Tick step 3 of 5: size the profit lock. Needs a fresh plan.
    function tickLockPlan(address user) external;

    /// @notice Tick step 4 of 5: check again, sell and book stock, debt and savings. Needs a fresh plan.
    function tickSell(address user) external;

    /// @notice Tick step 5 of 5: bad debt, action code, history and the caller's fee. Uses the price and
    /// session stored by `tickSell`, so it never goes stale and never reverts for a price.
    function tickFinish(address user) external;

    // ---------------------------------------------------------------- demo and admin

    /// @notice Demo mode only: adds to the keeper fund (D28).
    function seedKeeperFund(externalEuint64 amount, bytes calldata inputProof) external;

    /// @notice Admin only. Stops `borrow` and `supply`, nothing else.
    function pause() external;

    function unpause() external;

    /// @dev The four ownership calls are those of OpenZeppelin `Ownable2Step`.
    function owner() external view returns (address);

    function pendingOwner() external view returns (address);

    function transferOwnership(address newOwner) external;

    function acceptOwnership() external;

    // ---------------------------------------------------------------- views (docs/vault-spec.md 5.1)

    /// @return 0 idle, 1 accrued, 2 defended, 3 lock planned, 4 sold and not yet finished
    function phaseOf(address user) external view returns (uint8);

    /// @notice Start of the current plan; meaningful while `phaseOf(user) != 0`.
    function planStartedAt(address user) external view returns (uint64);

    /// @notice True while `withdrawSavings` would pay 0 because a fresh tick still owes layer 1.
    function layer1Pending(address user) external view returns (bool);

    /// @notice True when the phase is 1 to 3 and the plan has expired (D25). False at phase 4.
    function planStale(address user) external view returns (bool);

    /// @notice Completed ticks of the position.
    function runCount(address user) external view returns (uint256);

    /// @notice Entry `i` of the history, 0 newest, `i < min(runCount(user), 288)`.
    function historyAt(address user, uint256 i) external view returns (uint64 at, euint8 code);

    /// @notice What the account's last amount call moved.
    function lastMoved(address account) external view returns (euint64);

    function positionOf(address user) external view returns (PositionView memory);

    /// @notice Balance handle of a lender.
    function lenderOf(address account) external view returns (euint64);

    /// @notice Readable only by an account after it was touched.
    function currentRates() external view returns (euint64 borrowApr, euint64 lenderAprOn, euint64 lenderAprOff);

    /// @notice True while the paused lender tiers apply (D34).
    function lenderPaused() external view returns (bool);

    function paused() external view returns (bool);

    /// @notice Completed runs of `keeper` on UTC day `day` (timestamp / 86400). The first 250 are eligible
    /// for the fee, within 2500 runs of all keepers.
    function keeperRuns(uint256 day, address keeper) external view returns (uint256);

    function keeperRunsTotal(uint256 day) external view returns (uint256);

    // ---------------------------------------------------------------- deployment

    function demoMode() external view returns (bool);

    function stockToken() external view returns (address);

    function moneyToken() external view returns (address);

    function priceSource() external view returns (address);

    function calendar() external view returns (address);

    function ledger() external view returns (address);

    function marketMaker() external view returns (address);
}
