// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IDemoMarketMaker} from "./interfaces/IDemoMarketMaker.sol";
import {IPriceSource} from "./interfaces/IPriceSource.sol";

/// @title DemoMarketMaker (MOCK, demo only)
/// @notice Stands in for a market maker: buys cTSLAB from the vault at the oracle price minus a
/// spread and pays cUSDC from its own balance. Fund it by sending or wrapping cUSDC to it.
///
/// An underfunded market never keeps shares. It takes the shares, tries to pay (an ERC-7984
/// transfer moves everything or nothing), and in the same transaction returns them when the payment
/// moved nothing. Which of the two happened stays encrypted.
///
/// The stock it buys stays here: there is no resale or sweep.
///
/// The quote uses no encrypted division (D33): it is (sold * factor) >> shift, both public. It rounds
/// against the seller: never above floor(sold * net / 100), and short of it by at most
/// 1 + floor(sold * net / 100) / 900,000,000 micro-USD. That holds under two limits enforced here:
/// at most 1e10 units a sale, and nothing bought at a net price above 1e7 cents.
contract DemoMarketMaker is IDemoMarketMaker, ZamaMultiChainConfig {
    uint16 private constant BPS = 10_000;
    /// @dev Largest amount bought in one sale, the vault's limit on a position's stock.
    uint64 private constant MAX_SALE = 1e10;
    uint64 private constant MAX_NET_CENTS = 1e7;
    /// @dev Keeps MAX_SALE * factor below 2^64.
    uint256 private constant MAX_FACTOR = 1_800_000_000;

    address public immutable deployer;
    IERC7984 public immutable stock;
    IERC7984 public immutable money;
    IPriceSource public immutable priceSource;
    uint16 public immutable spreadBps;

    address public vault;

    event VaultSet(address indexed vault);

    error OnlyDeployer();
    error OnlyVault();
    error VaultAlreadySet();
    error BadParameter();
    error UnauthorizedAmount();

    constructor(IERC7984 stock_, IERC7984 money_, IPriceSource priceSource_, uint16 spreadBps_) {
        if (spreadBps_ >= BPS) revert BadParameter();
        deployer = msg.sender;
        stock = stock_;
        money = money_;
        priceSource = priceSource_;
        spreadBps = spreadBps_;
        // A confidential transfer from an account that never held the token reverts. Minting zero
        // lets a sale to a never funded market pay 0 instead of blocking the caller.
        IERC7984ERC20Wrapper(address(money_)).wrap(address(this), 0);
    }

    /// @notice One time, by the deployer.
    function setVault(address vault_) external {
        if (msg.sender != deployer) revert OnlyDeployer();
        if (vault != address(0)) revert VaultAlreadySet();
        if (vault_ == address(0)) revert BadParameter();
        vault = vault_;
        emit VaultSet(vault_);
    }

    /// @inheritdoc IDemoMarketMaker
    /// @dev Uses `peek`: whether the price may be sold at (confirmed, market open) is the vault's
    /// decision, made with `read` earlier in the same transaction.
    function netPriceCents() public view returns (uint64) {
        (uint64 price, bool valid, , ) = priceSource.peek();
        if (!valid) return 0;
        return uint64((uint256(price) * (BPS - spreadBps)) / BPS);
    }

    /// @inheritdoc IDemoMarketMaker
    function sell(euint64 amount) external returns (euint64 sold, euint64 paid) {
        if (msg.sender != vault) revert OnlyVault();
        if (!FHE.isSenderAllowed(amount)) revert UnauthorizedAmount();
        uint64 net = netPriceCents();

        if (net > MAX_NET_CENTS) net = 0;
        euint64 asked = FHE.min(amount, net == 0 ? 0 : MAX_SALE);
        FHE.allowTransient(asked, address(stock));
        euint64 taken = stock.confidentialTransferFrom(msg.sender, address(this), asked);

        // units (1e-6 share) * cents / 100 = micro-USD
        (uint64 factor, uint8 shift) = _quoteFactor(net);
        euint64 quote = FHE.shr(FHE.mul(taken, factor), shift);
        FHE.allowTransient(quote, address(money));
        paid = money.confidentialTransfer(msg.sender, quote);

        ebool settled = FHE.gt(paid, 0);
        sold = FHE.select(settled, taken, FHE.asEuint64(0));
        euint64 refund = FHE.sub(taken, sold);
        FHE.allowTransient(refund, address(stock));
        stock.confidentialTransfer(msg.sender, refund);

        FHE.allowTransient(sold, msg.sender);
        FHE.allowTransient(paid, msg.sender);
    }

    /// @dev factor = floor(net * 2^shift / 100) with the largest shift that keeps it at MAX_FACTOR or
    /// below, so for a non zero net it is at least 9e8: the source of the error bound above.
    function _quoteFactor(uint64 net) private pure returns (uint64 factor, uint8 shift) {
        if (net == 0) return (0, 0);
        while ((uint256(net) << (shift + 1)) / 100 <= MAX_FACTOR) ++shift;
        factor = uint64((uint256(net) << shift) / 100);
    }
}
