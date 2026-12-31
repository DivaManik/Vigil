// SPDX-License-Identifier: BSD-3-Clause-Clear
// TEST-ONLY mocks for the vault tests. Never deploy.
pragma solidity 0.8.27;

// The mocks call back into the vault on purpose.
/* solhint-disable avoid-low-level-calls, no-inline-assembly */

/// @notice A price the test sets directly, with every flag of IPriceSource.
contract MockPrice {
    uint64 public price = 40_000;
    bool public valid = true;
    bool public confirmed = true;
    bool public possiblyStale;

    function set(uint64 price_) external {
        price = price_;
    }

    function setFlags(bool valid_, bool confirmed_, bool possiblyStale_) external {
        valid = valid_;
        confirmed = confirmed_;
        possiblyStale = possiblyStale_;
    }

    /// @notice Never an override, as the price source reports it.
    function activeOverride() external pure returns (uint256, uint64) {
        return (10_000, 0);
    }

    function peek() public view returns (uint64, bool, bool, bool) {
        return valid ? (price, true, confirmed, possiblyStale) : (0, false, false, false);
    }

    function read() external view returns (uint64, bool, bool, bool) {
        return peek();
    }

    /// @notice The closing price record; it belongs to `MockCalendar.previousSessionClose()` when `closedAt`
    /// is equal to it.
    uint64 public closeCents = 40_000;
    uint64 public closedAt = 1;

    function setClose(uint64 cents, uint64 session) external {
        closeCents = cents;
        closedAt = session;
    }

    function lastClose() external view returns (uint64, uint64) {
        return (closeCents, closedAt);
    }
}

/// @notice A session the test sets directly.
contract MockCalendar {
    bool public isOpen = true;
    bool public inPreCloseWindow;
    bool public strictTargetActive;
    uint256 public previousSessionClose = 1;
    uint256 public currentSessionClose; // 0: no closing price is recorded from this session

    /// @notice Never a forced session, as the calendar reports it.
    function forcedSession() external pure returns (uint8, uint64) {
        return (0, 0);
    }

    function setPreviousSessionClose(uint256 at) external {
        previousSessionClose = at;
    }

    function set(bool open_, bool preClose_, bool strict_) external {
        isOpen = open_;
        inPreCloseWindow = preClose_;
        strictTargetActive = strict_;
    }
}

/// @notice A price source that calls back into the vault while the vault reads it.
contract ReentrantPrice {
    address public target;
    bytes public payload;

    function arm(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
    }

    function peek() external pure returns (uint64, bool, bool, bool) {
        return (40_000, true, true, false);
    }

    function lastClose() external pure returns (uint64, uint64) {
        return (40_000, 1);
    }

    function read() external returns (uint64, bool, bool, bool) {
        if (target != address(0)) {
            (bool ok, bytes memory reason) = target.call(payload);
            if (!ok) {
                assembly {
                    revert(add(reason, 32), mload(reason))
                }
            }
        }
        return (40_000, true, true, false);
    }
}

/// @notice A keeper that is a contract with no receive or token hooks.
contract MuteKeeper {
    function finish(address vault, address user) external {
        (bool ok, bytes memory reason) = vault.call(abi.encodeWithSignature("tickFinish(address)", user));
        if (!ok) {
            assembly {
                revert(add(reason, 32), mload(reason))
            }
        }
    }
}
