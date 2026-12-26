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

    /// @notice Seconds of real NYSE session between `since` and now, looking back at most
    /// 30 days. Ignores demo overrides.
    function openSecondsSince(uint256 since) external view returns (uint256);
}
