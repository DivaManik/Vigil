// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity 0.8.27;

// TEST STUBS for the price writer: the parts of PriceBoard, VenusPriceSource and UsEquityCalendar it calls.

contract StubPriceBoard {
    address public writer;
    uint256 public price;
    uint256 public updatedAt;
    uint256 public posts;
    uint256 public constant maxAge = 5_400;
    uint256 public constant minInterval = 600;
    uint256 public constant maxStepBps = 1_500;

    error NotWriter();
    error TooSoon();

    constructor(address writer_) {
        writer = writer_;
    }

    function post(uint256 price18) external {
        if (msg.sender != writer) revert NotWriter();
        if (updatedAt != 0 && block.timestamp < updatedAt + minInterval) revert TooSoon();
        price = price18;
        updatedAt = block.timestamp;
        posts++;
    }
}

contract StubClosing {
    uint256 public constant maxJumpBps = 1_500;
    uint256 public referencePrice;
    // Its own calendar.
    address public immutable calendar = address(this);
    uint256 public currentSessionClose;
    uint256 public previousSessionClose;
    uint64 private _cents;
    uint64 private _session;

    function setSession(uint256 current, uint256 previous) external {
        currentSessionClose = current;
        previousSessionClose = previous;
    }

    function read() external returns (uint64, bool, bool, bool) {
        if (currentSessionClose != 0) (_cents, _session) = (38_400, uint64(currentSessionClose));
        return (38_400, true, true, false);
    }

    function lastClose() external view returns (uint64, uint64) {
        return (_cents, _session);
    }
}

/// @dev An asset for the real VenusPriceSource, which checks its decimals.
contract StubAsset {
    uint8 public constant decimals = 18;
}
