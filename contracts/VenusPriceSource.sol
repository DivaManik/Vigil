// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {IPriceSource} from "./interfaces/IPriceSource.sol";
import {IResilientOracle} from "./interfaces/IResilientOracle.sol";
import {IDecimals} from "./interfaces/IDecimals.sol";
import {IUsEquityCalendar} from "./interfaces/IUsEquityCalendar.sol";

/// @title VenusPriceSource
/// @notice Reads one asset's price from the Venus oracle and returns it in USD cents.
///
/// `read()` returns the latest price with three flags; see IPriceSource for what each permits.
///
/// Not valid: the oracle call reverts, or the price is under one cent or over $100,000.
///
/// Jump guard: a price within `maxJumpBps` of the reference is confirmed and becomes the reference.
/// A price outside it starts a wait and is unconfirmed. The first read at least `jumpConfirmDelay`
/// later that is still outside the band on the SAME side is confirmed, wherever the price has moved
/// to meanwhile, so a continuing crash cannot postpone it. A read back inside the band, or outside
/// on the other side, ends that wait. Readings that are not valid change nothing.
///
/// Staleness: `IResilientOracle.getPrice` returns no timestamp, so this contract CANNOT prove that
/// a price is fresh.
/// - A stale price is rejected as not valid only when Venus itself reverts. On BSC mainnet Venus's
///   TSLAB source has a max age; its feeds refuse contract callers, so we cannot re-check it. On BSC
///   testnet the price is set directly by Venus governance and never expires.
/// - Heuristic: `possiblyStale` is set when the price has not changed during more than
///   `maxUnchangedOpenSeconds` of open market time (0 switches it off, as on testnet). The mainnet
///   value of 2 hours is UNCALIBRATED: it was not measured against how long the price normally
///   stays unchanged. A change is only recorded when someone calls `read()`, so "last changed"
///   means "first seen by this contract". After a gap in calls, a price that moved meanwhile starts
///   counting from the next `read()` (the flag can be late), and a price that reads the same counts
///   the whole gap.
///
/// Other limits:
/// - The jump guard compares with the last confirmed read, however old. Slow drift passes.
/// - The wait is sampled at read times only; what the price did between reads is unknown, and a wait
///   left open during a gap in calls is confirmed by the next read on the same side.
/// - A single bad print that arrives after the delay, on the same side, is confirmed.
/// - A valid price does not mean the stock market is trading.
///
/// Demo mode (testnet only): anyone can scale the price for one hour. The scale is applied after
/// all checks on the real price.
contract VenusPriceSource is IPriceSource {
    uint256 internal constant BPS = 10_000;
    /// @dev The asset has 18 decimals (checked), so the oracle price has 18 too.
    uint256 internal constant SCALE_PER_CENT = 1e16;
    uint256 internal constant MAX_PRICE_CENTS = 100_000_00;
    uint256 internal constant MIN_MULTIPLIER_BPS = 5_000;
    uint256 internal constant MAX_MULTIPLIER_BPS = 15_000;
    uint64 public constant OVERRIDE_DURATION = 1 hours;

    address public immutable oracle;
    address public immutable asset;
    IUsEquityCalendar public immutable calendar;
    uint256 public immutable maxJumpBps;
    uint256 public immutable jumpConfirmDelay;
    /// @notice Limit of the stale-price heuristic; 0 = off. UNCALIBRATED (see contract notes).
    uint256 public immutable maxUnchangedOpenSeconds;
    bool public immutable demoMode;

    /// @notice Last confirmed oracle price (18 decimals, before any demo override).
    uint256 public referencePrice;
    /// @notice When the price left the jump band, 0 if no wait is running, and to which side.
    uint256 public jumpSince;
    bool public jumpUp;
    /// @notice Last valid oracle price seen by `read()`, and when it was first seen.
    uint256 public lastPrice;
    uint256 public lastChangedAt;

    uint256 private _multiplierBps;
    uint64 private _overrideExpiry;

    error BadConfig();
    error DemoDisabled();
    error MultiplierOutOfRange();

    /// @param kind 0 = override ended, 1 = price override.
    event DemoOverride(uint8 kind, uint64 expiry);

    modifier onlyDemo() {
        if (!demoMode) revert DemoDisabled();
        _;
    }

    constructor(
        address oracle_,
        address asset_,
        address calendar_,
        uint256 maxJumpBps_,
        uint256 jumpConfirmDelay_,
        uint256 maxUnchangedOpenSeconds_,
        bool demoMode_
    ) {
        if (oracle_.code.length == 0 || asset_.code.length == 0) revert BadConfig();
        if (IDecimals(asset_).decimals() != 18) revert BadConfig();
        if (maxJumpBps_ == 0 || maxJumpBps_ > BPS || jumpConfirmDelay_ == 0) revert BadConfig();
        if (maxUnchangedOpenSeconds_ != 0 && calendar_.code.length == 0) revert BadConfig();

        oracle = oracle_;
        asset = asset_;
        calendar = IUsEquityCalendar(calendar_);
        maxJumpBps = maxJumpBps_;
        jumpConfirmDelay = jumpConfirmDelay_;
        maxUnchangedOpenSeconds = maxUnchangedOpenSeconds_;
        demoMode = demoMode_;

        (uint256 raw, bool valid) = _fetch();
        if (valid) {
            referencePrice = raw;
            lastPrice = raw;
            lastChangedAt = block.timestamp;
        }
    }

    /// @inheritdoc IPriceSource
    function read() external returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale) {
        (uint256 raw, bool fetched) = _fetch();
        if (!fetched) return (0, false, false, false);
        (priceCents, valid, confirmed, possiblyStale) = _assess(raw);

        if (raw != lastPrice) {
            lastPrice = raw;
            lastChangedAt = block.timestamp;
        }
        // The guard follows the real price, whatever a demo override makes of it.
        if (_isConfirmed(raw)) {
            if (referencePrice != raw) referencePrice = raw;
            if (jumpSince != 0) jumpSince = 0;
        } else {
            bool up = raw > referencePrice;
            if (jumpSince == 0 || jumpUp != up) {
                jumpSince = block.timestamp;
                jumpUp = up;
            }
        }
    }

    /// @inheritdoc IPriceSource
    function peek() external view returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale) {
        (uint256 raw, bool fetched) = _fetch();
        if (!fetched) return (0, false, false, false);
        return _assess(raw);
    }

    /// @notice Demo only. Scales the price for one hour; 10000 = unchanged, range 50% to 150%.
    function setPriceOverride(uint256 multiplierBps) external onlyDemo {
        if (multiplierBps < MIN_MULTIPLIER_BPS || multiplierBps > MAX_MULTIPLIER_BPS) revert MultiplierOutOfRange();
        _multiplierBps = multiplierBps;
        _overrideExpiry = uint64(block.timestamp) + OVERRIDE_DURATION;
        emit DemoOverride(1, _overrideExpiry);
    }

    /// @notice Demo only. Ends the override now.
    function endScenario() external onlyDemo {
        _overrideExpiry = 0;
        emit DemoOverride(0, 0);
    }

    /// @notice Multiplier in force and its expiry; (10000, 0) when there is none.
    function activeOverride() public view returns (uint256 multiplierBps, uint64 expiry) {
        if (block.timestamp < _overrideExpiry) return (_multiplierBps, _overrideExpiry);
        return (BPS, 0);
    }

    /// @dev Real oracle price with the validity checks. Never reverts on a bad answer.
    function _fetch() private view returns (uint256 raw, bool valid) {
        (bool success, bytes memory data) = oracle.staticcall(abi.encodeCall(IResilientOracle.getPrice, (asset)));
        if (!success || data.length < 32) return (0, false);
        raw = abi.decode(data, (uint256));
        uint256 cents = raw / SCALE_PER_CENT;
        if (cents == 0 || cents > MAX_PRICE_CENTS) return (0, false);
        return (raw, true);
    }

    /// @dev The answer for a fetched price, from the state as it is before this reading.
    function _assess(uint256 raw)
        private
        view
        returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale)
    {
        (uint256 multiplierBps,) = activeOverride();
        uint256 cents = raw * multiplierBps / BPS / SCALE_PER_CENT;
        if (cents == 0 || cents > MAX_PRICE_CENTS) return (0, false, false, false);
        return (uint64(cents), true, _isConfirmed(raw), _isPossiblyStale(raw));
    }

    function _isConfirmed(uint256 raw) private view returns (bool) {
        if (referencePrice == 0 || _near(raw, referencePrice)) return true;
        return jumpSince != 0 && jumpUp == (raw > referencePrice) && block.timestamp - jumpSince >= jumpConfirmDelay;
    }

    function _isPossiblyStale(uint256 raw) private view returns (bool) {
        if (maxUnchangedOpenSeconds == 0 || raw != lastPrice) return false;
        return calendar.openSecondsSince(lastChangedAt) > maxUnchangedOpenSeconds;
    }

    /// @dev Both arguments are bounded by the price cap, so the products cannot overflow.
    function _near(uint256 price, uint256 base) private view returns (bool) {
        uint256 diff = price > base ? price - base : base - price;
        return diff * BPS <= base * maxJumpBps;
    }
}
