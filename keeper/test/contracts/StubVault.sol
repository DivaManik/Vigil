// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity 0.8.27;

// TEST STUB, not the vault: only the public tick machine of docs/vault-spec.md 4.1, with no FHE, and
// counters the keeper tests read.

contract StubLedger {
    uint64 public index = 1e9;
    uint64 public pendingIndex = 1e9;
    uint256 public accruals;

    function setPending(uint64 pending) external {
        pendingIndex = pending;
    }

    function accrue() external returns (uint64) {
        index = pendingIndex;
        accruals++;
        return index;
    }
}

contract StubVault {
    // Its own price source and calendar.
    address public immutable priceSource = address(this);
    address public immutable calendar = address(this);
    bool public constant demoMode = true;
    uint64 public priceCents = 40_000;
    bool public constant isOpen = true;
    bool public constant inPreCloseWindow = false;
    bool public constant strictTargetActive = false;
    address public immutable ledger;
    bool public priceValid = true;

    mapping(address => uint8) public phaseOf;
    mapping(address => uint256) public runCount;
    mapping(address => uint256) public startedAt;
    /// @dev user => step 1 to 5 => successful calls.
    mapping(address => mapping(uint8 => uint256)) public calls;
    mapping(address => address) public finishedBy;
    mapping(address => uint256) public lenderAccruals;

    event VaultOpened(address indexed user);
    event Supplied(address indexed lender);
    event Repaid(address indexed user);
    event Deposited(address indexed user);

    error TickOutOfOrder(uint8 phase);
    error PlanExpired();
    error PlanStillFresh();

    constructor(address ledger_) {
        ledger = ledger_;
    }

    function open(address user) external {
        emit VaultOpened(user);
        emit Deposited(user);
    }

    function repay(address user) external {
        emit Repaid(user);
    }

    function setPrice(uint64 cents) external {
        priceCents = cents;
    }

    function peek() external view returns (uint64, bool, bool, bool) {
        return (priceCents, priceValid, true, false);
    }

    function join(address lender) external {
        emit Supplied(lender);
    }

    function setPriceValid(bool valid) external {
        priceValid = valid;
    }

    function planStale(address user) public view returns (bool) {
        uint8 phase = phaseOf[user];
        if (phase == 0 || phase == 4) return false;
        return !priceValid || block.timestamp - startedAt[user] > 120;
    }

    function accrueLender(address lender) external {
        lenderAccruals[lender]++;
    }

    function tickAccrue(address user) external {
        uint8 phase = phaseOf[user];
        if (phase == 4) revert TickOutOfOrder(4);
        if (phase != 0 && !planStale(user)) revert PlanStillFresh();
        calls[user][1]++;
        phaseOf[user] = priceValid ? 1 : 0;
        startedAt[user] = block.timestamp;
    }

    function tickDefend(address user) external {
        _advance(user, 1, 2);
    }

    function tickLockPlan(address user) external {
        _advance(user, 2, 3);
    }

    function tickSell(address user) external {
        _advance(user, 3, 4);
    }

    function tickFinish(address user) external {
        if (phaseOf[user] != 4) revert TickOutOfOrder(phaseOf[user]);
        calls[user][5]++;
        phaseOf[user] = 0;
        runCount[user]++;
        finishedBy[user] = msg.sender;
    }

    function _advance(address user, uint8 from, uint8 to) private {
        if (phaseOf[user] != from) revert TickOutOfOrder(phaseOf[user]);
        if (planStale(user)) revert PlanExpired();
        calls[user][to]++;
        phaseOf[user] = to;
    }
}
