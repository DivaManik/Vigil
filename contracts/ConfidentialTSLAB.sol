// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

/// @notice ERC-7984 wrapper over the test TSLAB token published with the Venus testnet deployment.
/// @dev Unmodified OpenZeppelin wrapper. Over the 18 decimal underlying it has 6 decimals and rate
/// 1e12. Wrap amounts are public, and an unwrap makes the burned amount publicly decryptable: that
/// is how the standard wrapper releases the underlying. The vault never unwraps.
contract ConfidentialTSLAB is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    constructor(
        IERC20 underlying_
    ) ERC7984("Confidential TSLAB", "cTSLAB", "") ERC7984ERC20Wrapper(underlying_) {}
}
