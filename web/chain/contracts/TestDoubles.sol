// SPDX-License-Identifier: BSD-3-Clause-Clear
// TEST ONLY. Never deploy. Stand-ins for what the testnet already has: the test TSLAB, the USDC mock, the
// official cUSDC wrapper and Venus's oracle. Everything of Vigil's own comes from ../../contracts.
pragma solidity 0.8.27;

import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

contract TestERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory symbol_, uint8 decimals_) ERC20(symbol_, symbol_) {
        _dec = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    /// Like the USDC mock on testnet.
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// Like the Venus test TSLAB: mints to the caller.
    function faucet(uint256 amount) external {
        _mint(msg.sender, amount);
    }
}

contract TestWrapper is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    constructor(IERC20 underlying_) ERC7984("Test cUSDC", "cTEST", "") ERC7984ERC20Wrapper(underlying_) {}
}

contract TestOracle {
    uint256 private _price = 400e18;

    function setPrice(uint256 price) external {
        _price = price;
    }

    function getPrice(address) external view returns (uint256) {
        return _price;
    }
}
