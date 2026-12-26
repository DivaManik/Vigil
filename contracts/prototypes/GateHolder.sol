// SPDX-License-Identifier: BSD-3-Clause-Clear
// GATE PROTOTYPE (live testnet check, item 4 of docs/gates.md), not product code. It holds a confidential
// token and passes on half of its balance: an amount it computed itself, never an input.
pragma solidity 0.8.27;

import {FHE, euint64} from '@fhevm/solidity/lib/FHE.sol';
import {ZamaMultiChainConfig} from '@fhevm/solidity/config/ZamaConfig.sol';
import {IERC7984} from '@openzeppelin/confidential-contracts/interfaces/IERC7984.sol';

contract GateHolder is ZamaMultiChainConfig {
    address private immutable _owner = msg.sender;

    function pass(IERC7984 token, address to) external {
        require(msg.sender == _owner, 'owner');
        euint64 half = FHE.shr(token.confidentialBalanceOf(address(this)), 1);
        FHE.allowTransient(half, address(token));
        token.confidentialTransfer(to, half);
    }
}
