// SPDX-License-Identifier: BSD-3-Clause-Clear
// TEST-ONLY mocks and a stand-in for the vault. Never deploy.
pragma solidity 0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IDemoMarketMaker} from "../../contracts/interfaces/IDemoMarketMaker.sol";

contract TestERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory symbol_, uint8 decimals_) ERC20(symbol_, symbol_) {
        _dec = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract TestWrapper is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    constructor(IERC20 underlying_) ERC7984("Test wrapper", "cTEST", "") ERC7984ERC20Wrapper(underlying_) {}
}

contract TestPriceSource {
    uint64 public price;
    bool public valid = true;
    bool public confirmed = true;

    function set(uint64 price_, bool valid_, bool confirmed_) external {
        price = price_;
        valid = valid_;
        confirmed = confirmed_;
    }

    function peek() public view returns (uint64, bool, bool, bool) {
        return valid ? (price, true, confirmed, false) : (0, false, false, false);
    }

    function read() external view returns (uint64, bool, bool, bool) {
        return peek();
    }
}

/// Stands in for VigilVault: it holds tokens and passes encrypted amounts to the market.
/// Results are kept and left readable so tests can decrypt them.
contract VaultStandIn is ZamaMultiChainConfig {
    euint64 public lastSold;
    euint64 public lastPaid;

    function isPublic(euint64 value) external view returns (bool) {
        return FHE.isPubliclyDecryptable(value);
    }

    function approve(IERC7984 token, address operator) external {
        token.setOperator(operator, type(uint48).max);
    }

    function sell(IDemoMarketMaker market, uint64 amount) external {
        _sell(market, amount);
    }

    function _sell(IDemoMarketMaker market, uint64 amount) private returns (euint64 paid) {
        euint64 value = FHE.asEuint64(amount);
        FHE.allowTransient(value, address(market));
        euint64 sold;
        (sold, paid) = market.sell(value);
        lastSold = sold;
        lastPaid = paid;
        FHE.allowThis(sold);
        FHE.allowThis(paid);
    }
}
