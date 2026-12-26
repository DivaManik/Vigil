// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @notice MOCK buyer of cTSLAB at the oracle price minus a spread, paying cUSDC.
interface IDemoMarketMaker {
    /// @notice Buys `amount` cTSLAB units from the vault (which must have made the market its
    /// operator). Either the vault is paid floor(sold * netPriceCents() / 100) or it keeps its shares.
    /// @param amount the caller must `FHE.allowTransient` it to the market first
    /// @return sold cTSLAB units the market kept
    /// @return paid cUSDC sent to the vault
    function sell(euint64 amount) external returns (euint64 sold, euint64 paid);

    /// @notice floor(price * (10000 - spreadBps) / 10000); 0 while the price is not valid.
    function netPriceCents() external view returns (uint64);
}
