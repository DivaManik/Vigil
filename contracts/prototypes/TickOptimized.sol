// SPDX-License-Identifier: BSD-3-Clause-Clear
// GATE PROTOTYPE (G4). Same decisions as TickPrototype, rearranged to fit the HCU limits in three
// transactions: tickAccrue -> tickGuardOpt -> tickExecuteOpt.
//   - euint64 wherever spec 6.2 bounds keep the product below 2^64 (stock <= 1e10, price <= 1e7 cents,
//     debt and savings <= 1e13); accrual stays euint128.
//   - public factors (price, spread, target ratios) are folded in plaintext before touching ciphertext.
//   - the lock sale and the defend sale exclude each other, so they share one market sale.
//   - interest split is left to a separate, occasional tickSplit().
pragma solidity 0.8.27;

import {FHE, ebool, euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {TickPrototype, ProtoToken, ProtoMarket} from "./TickPrototype.sol";

contract TickOptimized is TickPrototype {
    uint64 private constant SCALE = 1e6;

    ebool private _doLock;

    constructor(ProtoToken s, ProtoToken m, ProtoMarket k) TickPrototype(s, m, k) {}

    function tickGuardOpt() external {
        euint64 value = FHE.div(FHE.mul(stock, priceCents), 100);
        (ebool safe, euint64 defendStock) = _defendPlan(value);
        (ebool doLock, euint64 lockStock) = _lockPlan(value, safe);
        _sellStock = _keep(FHE.select(safe, FHE.select(doLock, lockStock, FHE.asEuint64(0)), defendStock));
        _safe = _keepBool(safe);
        _doLock = _keepBool(doLock);
    }

    function _defendPlan(euint64 value) private returns (ebool safe, euint64 defendStock) {
        bool tight = nearClose || !sessionOpen;
        euint64 weighted = FHE.mul(value, 7000);
        ebool isCareful = FHE.eq(choiceCaution, 1);
        ebool isVery = FHE.eq(choiceCaution, 2);
        euint64 guardHf = _pick(isCareful, isVery, tight ? 16_000 : 14_000, tight ? 19_000 : 16_000, tight ? 21_000 : 18_000);
        safe = FHE.ge(weighted, FHE.mul(debt, guardHf));
        ebool emergency = FHE.lt(weighted, FHE.mul(debt, 10_500));
        _emergency = _keepBool(emergency);

        euint64 rest = _fromSavings(safe, weighted, isCareful, isVery);

        // layers 2 and 3: stock units = rest * T/(T-LT) * 100/price
        defendStock = FHE.asEuint64(0);
        if (sessionOpen) {
            euint64 sellNeed = _pickEnc(
                isCareful,
                isVery,
                _stockFor(rest, 17_000, 10_000),
                _stockFor(rest, 20_000, 13_000),
                _stockFor(rest, 23_000, 16_000)
            );
            euint64 cap5 = FHE.div(FHE.mul(stock, 500), 10_000);
            defendStock = FHE.min(sellNeed, FHE.select(emergency, stock, cap5));
        }
    }

    // layer 1
    function _fromSavings(ebool safe, euint64 weighted, ebool isCareful, ebool isVery) private returns (euint64) {
        euint64 maxDebt = _pickEnc(
            isCareful, isVery, FHE.div(weighted, 17_000), FHE.div(weighted, 20_000), FHE.div(weighted, 23_000)
        );
        euint64 need = _satSub(debt, maxDebt);
        uint64 index = ledgerIndex / 1000; // 1e6 scale
        euint64 savingsValue = FHE.div(FHE.mul(savingsShares, index), SCALE);
        euint64 pay = FHE.select(safe, FHE.asEuint64(0), FHE.min(need, savingsValue));
        savingsShares = _keep(FHE.sub(savingsShares, FHE.div(FHE.mul(pay, SCALE), index)));
        debt = _keep(FHE.sub(debt, pay));
        totalDebt = _keep(FHE.sub(totalDebt, pay));
        _paidFromSavings = _keepBool(FHE.gt(pay, 0));
        return FHE.sub(need, pay);
    }

    function _lockPlan(euint64 value, ebool safe) private returns (ebool doLock, euint64 lockStock) {
        euint64 trigger = _pick(FHE.eq(choiceTrigger, 1), FHE.eq(choiceTrigger, 2), 11_000, 12_000, 13_000);
        doLock = FHE.and(FHE.ge(FHE.mul(value, 10_000), FHE.mul(anchorValue, trigger)), safe);
        euint64 share = _pick(FHE.eq(choiceShare, 1), FHE.eq(choiceShare, 2), 2000, 3000, 5000);
        euint64 lockValue = FHE.div(FHE.mul(_satSub(value, anchorValue), share), 10_000);
        lockStock = FHE.min(FHE.div(FHE.mul(lockValue, 100), priceCents), stock);
    }

    function tickExecuteOpt() external {
        FHE.allowTransient(_sellStock, address(stockToken));
        euint64 moved = stockToken.confidentialTransfer(address(market), _sellStock);
        stock = _keep(FHE.sub(stock, moved));
        FHE.allowTransient(moved, address(market));
        euint64 proceeds = market.settleFolded(moved, priceCents);
        euint64 repay = FHE.select(_safe, FHE.asEuint64(0), FHE.min(proceeds, debt));
        debt = _keep(FHE.sub(debt, repay));
        totalDebt = _keep(FHE.sub(totalDebt, repay));
        uint64 index = ledgerIndex / 1000;
        savingsShares = _keep(FHE.add(savingsShares, FHE.div(FHE.mul(FHE.sub(proceeds, repay), SCALE), index)));
        ebool sold = FHE.gt(repay, 0);

        euint64 valueAfter = FHE.div(FHE.mul(stock, priceCents), 100);
        anchorValue = _keep(FHE.select(_doLock, valueAfter, anchorValue));

        euint64 cover = FHE.select(
            FHE.eq(stock, 0), FHE.min(_satSub(debt, valueAfter), reserveFund), FHE.asEuint64(0)
        );
        reserveFund = _keep(FHE.sub(reserveFund, cover));
        debt = _keep(FHE.sub(debt, cover));
        totalDebt = _keep(FHE.sub(totalDebt, cover));

        euint8 code = FHE.select(_paidFromSavings, FHE.asEuint8(nearClose ? 3 : 2), FHE.asEuint8(0));
        code = FHE.select(sold, FHE.select(_emergency, FHE.asEuint8(5), FHE.asEuint8(4)), code);
        if (!sessionOpen) code = FHE.select(_safe, code, FHE.asEuint8(6));
        lastAction = _keep8(FHE.select(_doLock, FHE.asEuint8(1), code));

        euint64 fee = FHE.select(FHE.ge(keeperFund, 10_000), FHE.asEuint64(10_000), FHE.asEuint64(0));
        keeperFund = _keep(FHE.sub(keeperFund, fee));
        FHE.allowTransient(fee, address(money));
        money.confidentialTransfer(msg.sender, fee);
    }

    function _stockFor(euint64 amount, uint64 target, uint64 targetMinusLt) private returns (euint64) {
        uint64 factor = uint64((uint256(target) * 100 * SCALE) / (uint256(targetMinusLt) * priceCents));
        return FHE.div(FHE.mul(amount, factor), SCALE);
    }
}
