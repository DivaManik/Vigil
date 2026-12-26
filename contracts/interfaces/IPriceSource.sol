// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

/// @notice Stock price in USD cents, with a validity flag.
interface IPriceSource {
    /// @notice Current price; also records it as the reference for the jump guard.
    /// @return priceCents price in USD cents, 0 when not ok
    /// @return ok false means: do not sell and do not lend on this price
    function read() external returns (uint64 priceCents, bool ok);

    /// @notice Same answer as `read()` would give now, without recording anything.
    function peek() external view returns (uint64 priceCents, bool ok);
}
