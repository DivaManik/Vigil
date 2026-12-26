// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

/// @notice MOCK savings yield (D33): a public compounding index and the pre-funded cUSDC behind it.
/// Share accounting and the cUSDC itself stay in the vault. value(shares) = floor(shares * index() / 1e9).
interface ITBillLedger {
    /// @notice Index the vault may use, scaled by 1e9. Starts at 1e9, never falls, stays below 2e9.
    /// Every step of it was paid to the vault in cUSDC in the transaction that made it.
    function index() external view returns (uint64);

    /// @notice What `index()` would be after `accrue()` now.
    function pendingIndex() external view returns (uint64);

    /// @notice Highest index the funding so far can pay.
    function indexCeiling() external view returns (uint64);

    /// @notice False when the funding is used up: the index stops at `indexCeiling()`.
    function accruing() external view returns (bool);

    /// @notice Most savings shares (pool cash plus all positions) the funding is sized for.
    function capShares() external view returns (uint64);

    /// @notice Permissionless. Raises `index()` to `pendingIndex()` and sends the vault
    /// capShares * rise / 1e9 cUSDC. Does nothing, with no transfer, when there is nothing to send.
    function accrue() external returns (uint64 newIndex);

    /// @notice Pre-funds yield with the plain underlying of cUSDC. Anyone may call it.
    function fund(uint256 underlyingAmount) external;
}
