// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {VaultCore} from "./VaultCore.sol";
import {Plan, Position, State} from "./VaultTypes.sol";

/// @notice When a tick's plan is stale (D25). Public values only; owner calls are not among them.
library PlanCheck {
    uint256 internal constant MAX_PLAN_AGE = 120;
    uint256 internal constant MAX_PLAN_DRIFT_BPS = 200;

    function isStale(State storage s, Position storage p) internal view returns (bool) {
        Plan storage plan = p.plan;
        if (block.timestamp - plan.startedAt > MAX_PLAN_AGE) return true;
        VaultCore.Price memory price = VaultCore.peekPrice(s);
        if (!price.valid) return true;
        if ((s.deps.calendar.isOpen() && price.confirmed) != (plan.open && plan.confirmed)) return true;
        if (price.possiblyStale && !plan.possiblyStale) return true;
        if (s.deps.calendar.strictTargetActive() != plan.strict) return true;
        uint256 move = price.cents > plan.price ? price.cents - plan.price : plan.price - price.cents;
        return move * VaultCore.BPS > uint256(plan.price) * MAX_PLAN_DRIFT_BPS;
    }

    /// @notice Accrued and layer 1 not run yet: `withdrawSavings` pays 0 (D27).
    function layer1Pending(State storage s, Position storage p) internal view returns (bool) {
        return p.phase == 1 && !isStale(s, p);
    }
}
