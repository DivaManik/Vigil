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

    function peek() public view returns (uint64, bool, bool, bool) {
        return valid ? (price, true, confirmed, possiblyStale) : (0, false, false, false);
    }

    function read() external view returns (uint64, bool, bool, bool) {
        return peek();
    }
}

/// @notice A session the test sets directly.
contract MockCalendar {
    bool public isOpen = true;
    bool public inPreCloseWindow;
    bool public strictTargetActive;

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
