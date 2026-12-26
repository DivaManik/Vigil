// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

/// @notice Stock price in USD cents, with flags that say what it may be used for.
///
/// How the vault must use the flags (docs/decisions.md):
///
/// | Vault action              | needs `valid` | needs `confirmed` | blocked by `possiblyStale` |
/// |---------------------------|---------------|-------------------|----------------------------|
/// | Defend layer 1 (savings)  | yes           | no                | no                         |
/// | Defend layers 2 and 3     | yes           | yes               | not decided yet            |
/// | borrow                    | yes           | yes               | yes                        |
/// | withdrawStock             | yes           | yes               | yes                        |
/// | Profit lock               | yes           | yes               | yes                        |
///
/// - `valid` false: no usable price (oracle reverted, or price zero or out of range).
///   The price is then 0 and both other flags are false. Do nothing that needs a price.
/// - `confirmed` false: the price left the jump band and has not stayed out long enough yet.
///   It is still the latest oracle price.
/// - `possiblyStale` true: a HEURISTIC. The price has not changed for a long stretch of open
///   market time. False is never proof that the price is fresh.
interface IPriceSource {
    /// @notice Latest price; also records it for the jump guard and the stale heuristic.
    function read() external returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale);

    /// @notice Same answer as `read()` would give now, without recording anything.
    function peek() external view returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale);
}
