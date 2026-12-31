// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

/// @notice NYSE regular trading session.
interface IUsEquityCalendar {
    function isOpen() external view returns (bool);

    /// @notice True only while the session is open and its close is near. "Near" is
    /// `longCloseWindowH` hours when the next open is more than 24 hours after that close
    /// (weekend or holiday), otherwise `dailyWindowH` hours.
    /// False while closed, so callers must check `isOpen()` as well.
    function inPreCloseWindow() external view returns (bool);

    /// @notice True when the stricter (weekend) health target applies: in the last
    /// `longCloseWindowH` hours before a long close, and for the whole of that close until the
    /// next open. False on ordinary nights and in the `dailyWindowH` window before them.
    /// Selling still needs `isOpen()`; loans are smaller while `!isOpen() || inPreCloseWindow()`.
    function strictTargetActive() external view returns (bool);

    /// @notice When the real NYSE session now running closes; 0 outside a session. Ignores demo overrides.
    function currentSessionClose() external view returns (uint256);

    /// @notice When the latest real NYSE session that has ended did so; 0 outside the covered years.
    /// Ignores demo overrides.
    function previousSessionClose() external view returns (uint256);

    /// @notice Seconds of real NYSE session between `since` and now, looking back at most
    /// 30 days. Ignores demo overrides.
    function openSecondsSince(uint256 since) external view returns (uint256);
}
