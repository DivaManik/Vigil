// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

/// @notice The part of the Venus ResilientOracle that VenusPriceSource uses.
/// The price is scaled by 10^(36 - asset decimals). No timestamp is exposed.
interface IResilientOracle {
    function getPrice(address asset) external view returns (uint256);
}
