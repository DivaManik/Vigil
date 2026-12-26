// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {IPriceSource} from "./interfaces/IPriceSource.sol";
import {IResilientOracle} from "./interfaces/IResilientOracle.sol";
import {IDecimals} from "./interfaces/IDecimals.sol";

/// @title VenusPriceSource
/// @notice Reads one asset's price from the Venus oracle and returns it in USD cents.
///
/// Not ok when the oracle call reverts, the price is under one cent or over $100,000, or the price
/// jumped more than `maxJumpBps`.
///
/// Staleness: `IResilientOracle.getPrice` returns no timestamp, so this contract CANNOT detect a
/// stale price by itself. A stale price is rejected only when Venus itself reverts:
/// - BSC mainnet: Venus's TSLAB source has a max age and reverts past it (see BscFork.t.sol). The
///   underlying feeds refuse unauthorised contracts, so the timestamp cannot be re-checked here.
/// - BSC testnet: the price is set directly by Venus governance. It never expires.
///
/// Other limits:
/// - The jump guard compares with the last accepted read, however old. Slow drift passes.
/// - A jumped price is accepted once it is seen again at least `jumpConfirmDelay` later. It is
///   sampled at those two moments only.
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
    uint256 public immutable maxJumpBps;
    uint256 public immutable jumpConfirmDelay;
    bool public immutable demoMode;

    /// @notice Last accepted oracle price (18 decimals, before any demo override).
    uint256 public referencePrice;
    /// @notice Jumped price waiting to be confirmed, and when it was first seen.
    uint256 public candidatePrice;
    uint256 public candidateSince;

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

    constructor(address oracle_, address asset_, uint256 maxJumpBps_, uint256 jumpConfirmDelay_, bool demoMode_) {
        if (oracle_.code.length == 0 || asset_.code.length == 0) revert BadConfig();
        if (IDecimals(asset_).decimals() != 18) revert BadConfig();
        if (maxJumpBps_ == 0 || maxJumpBps_ > BPS || jumpConfirmDelay_ == 0) revert BadConfig();

        oracle = oracle_;
        asset = asset_;
        maxJumpBps = maxJumpBps_;
        jumpConfirmDelay = jumpConfirmDelay_;
        demoMode = demoMode_;

        (uint256 raw, bool valid) = _fetch();
        if (valid) referencePrice = raw;
    }

    /// @inheritdoc IPriceSource
    function read() external returns (uint64 priceCents, bool ok) {
        (uint256 raw, bool valid) = _fetch();
        if (!valid) return (0, false);

        if (_passesJumpGuard(raw)) {
            if (referencePrice != raw) referencePrice = raw;
            if (candidatePrice != 0) candidatePrice = 0;
            return _quote(raw);
        }
        if (candidatePrice == 0 || !_near(raw, candidatePrice)) {
            candidatePrice = raw;
            candidateSince = block.timestamp;
        }
        return (0, false);
    }

    /// @inheritdoc IPriceSource
    function peek() external view returns (uint64 priceCents, bool ok) {
        (uint256 raw, bool valid) = _fetch();
        if (!valid || !_passesJumpGuard(raw)) return (0, false);
        return _quote(raw);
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

    function _passesJumpGuard(uint256 raw) private view returns (bool) {
        if (referencePrice == 0 || _near(raw, referencePrice)) return true;
        return candidatePrice != 0 && _near(raw, candidatePrice) && block.timestamp - candidateSince >= jumpConfirmDelay;
    }

    /// @dev Both arguments are bounded by the price cap, so the products cannot overflow.
    function _near(uint256 price, uint256 base) private view returns (bool) {
        uint256 diff = price > base ? price - base : base - price;
        return diff * BPS <= base * maxJumpBps;
    }

    function _quote(uint256 raw) private view returns (uint64, bool) {
        (uint256 multiplierBps,) = activeOverride();
        uint256 cents = raw * multiplierBps / BPS / SCALE_PER_CENT;
        if (cents == 0 || cents > MAX_PRICE_CENTS) return (0, false);
        return (uint64(cents), true);
    }
}
