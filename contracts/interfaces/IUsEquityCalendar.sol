// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

/// @notice NYSE regular trading session.
interface IUsEquityCalendar {
    function isOpen() external view returns (bool);

    /// @notice True only while the session is open and it closes within `hoursAhead` hours.
    /// False while closed, so callers must check `isOpen()` as well.
    function closesWithin(uint256 hoursAhead) external view returns (bool);
}
