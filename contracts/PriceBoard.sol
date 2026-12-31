// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IResilientOracle} from "./interfaces/IResilientOracle.sol";

/// @title PriceBoard (TESTNET ONLY)
/// @notice Holds one asset's price, posted by one trusted writer: on testnet a robot that copies Venus's
/// mainnet price. It answers like the Venus oracle, so `VenusPriceSource` reads it unchanged. A mainnet
/// version reads Venus directly and has no writer.
///
/// The writer is trusted. The board checks that a price is not old, that posts are at least `minInterval`
/// apart, and that each is within `maxStepBps` of the one before, however old that one is; only the first
/// post has no band. So a wrong writer moves the price by at most that step each interval, compounding; it
/// is slowed, not stopped, and the owner can replace it or pause the vault. A real move larger than a step
/// reaches the board in several posts, and the board trails the market until then.
contract PriceBoard is IResilientOracle, Ownable {
    address public immutable asset;
    /// @notice A price older than this is not given out.
    uint256 public immutable maxAge;
    /// @notice The least time between two posts, a repeat of the same price included.
    uint256 public immutable minInterval;
    /// @notice The furthest a post may be from the one before, in basis points of that one.
    uint256 public immutable maxStepBps;

    address public writer;
    /// @notice USD with 18 decimals, as Venus gives it for an 18 decimal asset.
    uint256 public price;
    /// @notice When `price` was posted; 0 before the first post.
    uint256 public updatedAt;

    event Posted(uint256 price);
    event WriterChanged(address writer);

    error BadConfig();
    error NotWriter();
    error BadPrice();
    error WrongAsset();
    error NoPrice();
    error PriceTooOld();
    error TooSoon();

    constructor(
        address asset_,
        address owner_,
        address writer_,
        uint256 maxAge_,
        uint256 minInterval_,
        uint256 maxStepBps_
    ) Ownable(owner_) {
        if (asset_ == address(0) || writer_ == address(0) || minInterval_ == 0 || minInterval_ >= maxAge_) {
            revert BadConfig();
        }
        if (maxStepBps_ == 0 || maxStepBps_ >= 10_000) revert BadConfig();
        asset = asset_;
        writer = writer_;
        maxAge = maxAge_;
        minInterval = minInterval_;
        maxStepBps = maxStepBps_;
        emit WriterChanged(writer_);
    }

    /// @notice Posting the same price again renews its age.
    function post(uint256 price18) external {
        if (msg.sender != writer) revert NotWriter();
        if (price18 == 0) revert BadPrice();
        if (updatedAt != 0 && block.timestamp - updatedAt < minInterval) revert TooSoon();
        uint256 old = price;
        // The same integer test as the price source's jump guard, so that a full step passes both.
        uint256 move = price18 > old ? price18 - old : old - price18;
        if (old != 0 && move * 10_000 > old * maxStepBps) revert BadPrice();
        price = price18;
        updatedAt = block.timestamp;
        emit Posted(price18);
    }

    function setWriter(address writer_) external onlyOwner {
        if (writer_ == address(0)) revert BadConfig();
        writer = writer_;
        emit WriterChanged(writer_);
    }

    /// @inheritdoc IResilientOracle
    function getPrice(address asset_) external view returns (uint256) {
        if (asset_ != asset) revert WrongAsset();
        if (updatedAt == 0) revert NoPrice();
        if (block.timestamp - updatedAt > maxAge) revert PriceTooOld();
        return price;
    }
}
