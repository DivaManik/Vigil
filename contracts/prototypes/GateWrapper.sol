// SPDX-License-Identifier: BSD-3-Clause-Clear
// GATE PROTOTYPE (G2/G3), not the product cTSLAB: the unmodified OpenZeppelin wrapper plus network config.
pragma solidity 0.8.27;

import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract GateWrapper is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    constructor(IERC20 underlying_) ERC7984("Gate wrapper", "cGATE", "") ERC7984ERC20Wrapper(underlying_) {}
}
