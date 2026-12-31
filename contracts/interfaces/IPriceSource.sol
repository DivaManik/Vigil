// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

/// @notice Stock price in USD cents, with flags that say what it may be used for.
///
/// How the vault must use the flags (docs/decisions.md):
///
/// | Vault action              | needs `valid` | needs `confirmed` | blocked by `possiblyStale` |
/// |---------------------------|---------------|-------------------|----------------------------|
/// | Defend layer 1 (savings)  | yes           | no                | no                         |
/// | Defend layer 2 (sell 5%)  | yes           | yes               | no                         |
/// | Defend layer 3 (emergency)| yes           | yes               | no, but capped at 5%       |
/// | borrow                    | yes           | yes               | yes                        |
/// | withdrawStock             | yes           | yes               | yes                        |
/// | Profit lock               | yes           | yes               | yes                        |
///
/// - `valid` false: no usable price (oracle reverted, or price zero or out of range).
///   The price is then 0 and both other flags are false. Do nothing that needs a price.
/// - `confirmed` false: the price left the jump band and has not stayed out long enough yet.
///   It is still the latest oracle price.
/// - `possiblyStale` true: a HEURISTIC with an UNCALIBRATED limit. The price has not changed for a
///   long stretch of open market time. False is never proof that the price is fresh.
///   While it is set, layer 3 sells no more than layer 2's 5% cap and the tick reports code 4,
///   not 5, because layer 3 sizes its sale from the price.
interface IPriceSource {
    /// @notice Latest price; also records it for the jump guard and the stale heuristic.
    function read() external returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale);

    /// @notice Same answer as `read()` would give now, without recording anything.
    function peek() external view returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale);

    /// @notice The closing price of the latest session that was recorded, and when that session closed.
    /// (0, 0) when none was. The caller decides whether the session is the right one.
    function lastClose() external view returns (uint64 priceCents, uint64 sessionClose);
}
