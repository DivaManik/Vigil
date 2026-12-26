// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

// MOCKS for tests only. Never deploy.

contract MockResilientOracle {
    enum Break {
        None,
        Revert,
        Empty
    }

    uint256 internal price;
    Break internal broken;
    uint256 internal maxAge;
    uint256 internal updatedAt;

    function setPrice(uint256 price_) external {
        price = price_;
        updatedAt = block.timestamp;
    }

    /// Mimics a Venus source that reverts once its price is older than `maxAge_`.
    function setMaxAge(uint256 maxAge_) external {
        maxAge = maxAge_;
    }

    function setBroken(Break broken_) external {
        broken = broken_;
    }

    function getPrice(address) external view returns (uint256) {
        require(broken != Break.Revert, "MOCK: oracle down");
        require(maxAge == 0 || block.timestamp - updatedAt <= maxAge, "MOCK: price expired");
        if (broken == Break.Empty) {
            assembly {
                return(0, 0)
            }
        }
        return price;
    }
}

contract MockToken {
    uint8 public immutable decimals;

    constructor(uint8 decimals_) {
        decimals = decimals_;
    }
}
