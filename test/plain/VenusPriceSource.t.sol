// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {VenusPriceSource} from "../../contracts/VenusPriceSource.sol";
import {UsEquityCalendar} from "../../contracts/UsEquityCalendar.sol";
import {MockResilientOracle, MockToken} from "./Mocks.sol";

contract VenusPriceSourceTest is Test {
    uint256 internal constant USD = 1e18;
    uint256 internal constant MAX_JUMP_BPS = 1500;
    uint256 internal constant CONFIRM = 10 minutes;
    uint256 internal constant MAX_UNCHANGED = 2 hours;
    // Tuesday 2027-01-05 10:00 New York, market open.
    uint256 internal constant T0 = 1_799_161_200;

    MockResilientOracle internal oracle;
    MockToken internal asset;
    UsEquityCalendar internal calendar;
    VenusPriceSource internal source;

    function setUp() public {
        vm.warp(T0);
        oracle = new MockResilientOracle();
        asset = new MockToken(18);
        calendar = new UsEquityCalendar(1, 4, false);
        oracle.setPrice(400 * USD);
        source = _deploy(true);
    }

    function _deploy(bool demo) internal returns (VenusPriceSource) {
        return new VenusPriceSource(address(oracle), address(asset), address(calendar), MAX_JUMP_BPS, CONFIRM, 0, demo);
    }

    /// Source with the stale-price heuristic switched on.
    function _deployWithHeuristic() internal returns (VenusPriceSource) {
        return new VenusPriceSource(
            address(oracle), address(asset), address(calendar), MAX_JUMP_BPS, CONFIRM, MAX_UNCHANGED, false
        );
    }

    function _assertFlags(VenusPriceSource s, uint256 cents, bool valid, bool confirmed, bool stale) internal {
        (uint64 p, bool v, bool c, bool st) = s.peek();
        assertEq(p, cents, "peek price");
        assertEq(v, valid, "peek valid");
        assertEq(c, confirmed, "peek confirmed");
        assertEq(st, stale, "peek stale");
        (p, v, c, st) = s.read();
        assertEq(p, cents, "read price");
        assertEq(v, valid, "read valid");
        assertEq(c, confirmed, "read confirmed");
        assertEq(st, stale, "read stale");
    }

    /// A valid price, confirmed or not.
    function _assertRead(VenusPriceSource s, uint256 cents, bool confirmed) internal {
        _assertFlags(s, cents, true, confirmed, false);
    }

    function _assertInvalid(VenusPriceSource s) internal {
        _assertFlags(s, 0, false, false, false);
    }

    /// Sets the oracle price in dollars, reads it, and checks the confirmed flag.
    function _move(uint256 dollars, bool confirmed) internal {
        oracle.setPrice(dollars * USD);
        _assertRead(source, dollars * 100, confirmed);
    }

    // ---- conversion

    function test_convertsEighteenDecimalsToCents() public {
        _assertRead(source, 40_000, true);
    }

    function test_truncatesBelowOneCent() public {
        oracle.setPrice(392_101897720122011920);
        _assertRead(source, 39_210, true);
    }

    function testFuzz_convertsAnyValidPrice(uint256 raw) public {
        raw = bound(raw, 1e16, 100_000 * USD);
        oracle.setPrice(raw);
        VenusPriceSource fresh = _deploy(true);
        _assertRead(fresh, raw / 1e16, true);
    }

    // ---- T-15 not valid: zero, out of range, reverting oracle

    function test_T15_zeroPriceIsNotValid() public {
        oracle.setPrice(0);
        _assertInvalid(source);
    }

    function test_T15_priceBelowOneCentIsNotValid() public {
        oracle.setPrice(1e16 - 1);
        _assertInvalid(source);
    }

    function test_exactlyHundredThousandDollarsIsValid() public {
        oracle.setPrice(100_000 * USD);
        VenusPriceSource fresh = _deploy(true);
        _assertRead(fresh, 10_000_000, true);
    }

    function testFuzz_tooLargePriceIsNotValid(uint256 raw) public {
        raw = bound(raw, 100_000 * USD + 1e16, type(uint256).max);
        oracle.setPrice(raw);
        _assertInvalid(source);
    }

    function test_revertingOracleIsNotValid() public {
        oracle.setBroken(MockResilientOracle.Break.Revert);
        _assertInvalid(source);
    }

    function test_shortOracleAnswerIsNotValid() public {
        oracle.setBroken(MockResilientOracle.Break.Empty);
        _assertInvalid(source);
    }

    // ---- T-16 staleness rejected by Venus itself

    function test_T16_staleRejectedByVenusIsNotValid() public {
        oracle.setMaxAge(3800);
        vm.warp(T0 + 3800);
        _assertRead(source, 40_000, true);
        vm.warp(T0 + 3801);
        _assertInvalid(source);
    }

    // ---- T-16 stale heuristic: price unchanged for too much open market time

    function test_heuristic_flagsAPriceUnchangedWhileTheMarketIsOpen() public {
        VenusPriceSource s = _deployWithHeuristic();
        vm.warp(T0 + MAX_UNCHANGED);
        _assertFlags(s, 40_000, true, true, false);
        vm.warp(T0 + MAX_UNCHANGED + 1);
        _assertFlags(s, 40_000, true, true, true);
    }

    function test_heuristic_clearsWhenThePriceChanges() public {
        VenusPriceSource s = _deployWithHeuristic();
        vm.warp(T0 + 3 hours);
        _assertFlags(s, 40_000, true, true, true);
        oracle.setPrice(400 * USD + 1); // one wei is a change
        _assertFlags(s, 40_000, true, true, false);
        vm.warp(T0 + 3 hours + MAX_UNCHANGED + 1);
        _assertFlags(s, 40_000, true, true, true);
    }

    function test_heuristic_doesNotCountTheWeekend() public {
        VenusPriceSource s = _deployWithHeuristic();
        uint256 friday1530 = T0 + 3 days + 5 hours + 30 minutes;
        vm.warp(friday1530);
        oracle.setPrice(401 * USD);
        s.read();
        uint256 monday0930 = friday1530 + 3 days - 6 hours;
        // 30 minutes on Friday plus 90 on Monday is exactly the limit.
        vm.warp(monday0930 + 90 minutes);
        _assertFlags(s, 40_100, true, true, false);
        vm.warp(monday0930 + 90 minutes + 1);
        _assertFlags(s, 40_100, true, true, true);
    }

    function test_heuristic_switchedOffForAStaticTestnetPrice() public {
        assertEq(source.maxUnchangedOpenSeconds(), 0);
        vm.warp(T0 + 100 days);
        _assertRead(source, 40_000, true);
    }

    function test_heuristic_gapInCalls_unchangedPriceIsFlaggedAtOnce() public {
        VenusPriceSource s = _deployWithHeuristic();
        vm.warp(T0 + 2 days);
        _assertFlags(s, 40_000, true, true, true);
    }

    function test_heuristic_gapInCalls_timeRestartsWhenAChangeIsFirstSeen() public {
        VenusPriceSource s = _deployWithHeuristic();
        oracle.setPrice(410 * USD); // changes now, nobody reads for two days
        vm.warp(T0 + 2 days);
        _assertFlags(s, 41_000, true, true, false);
    }

    function test_heuristic_peekDoesNotRecordAChange() public {
        VenusPriceSource s = _deployWithHeuristic();
        oracle.setPrice(410 * USD);
        s.peek();
        oracle.setPrice(400 * USD);
        vm.warp(T0 + 3 hours);
        _assertFlags(s, 40_000, true, true, true);
    }

    function test_heuristic_invalidReadingsDoNotResetTheClock() public {
        VenusPriceSource s = _deployWithHeuristic();
        oracle.setPrice(0);
        vm.warp(T0 + 1 hours);
        s.read();
        oracle.setPrice(400 * USD);
        vm.warp(T0 + 3 hours);
        _assertFlags(s, 40_000, true, true, true);
    }

    // ---- T-17 jumps: valid at once, confirmed only after the move lasts

    function test_T17_moveAtTheLimitIsConfirmed() public {
        _move(460, true); // +15%
    }

    function test_T17_jumpUpIsValidButUnconfirmed() public {
        _move(461, false);
    }

    function test_T17_jumpDownIsValidButUnconfirmed() public {
        _move(339, false);
    }

    function test_jumpSeenAgainAfterTenMinutesIsConfirmed() public {
        _move(300, false);
        vm.warp(T0 + CONFIRM - 1);
        _move(300, false);
        vm.warp(T0 + CONFIRM);
        _move(300, true);
        // The new level is now the reference.
        _move(400, false);
    }

    function test_jumpThatGoesBackIsForgotten() public {
        _move(300, false);
        _move(400, true);
        vm.warp(T0 + CONFIRM);
        _move(300, false);
    }

    function test_continuingCrashIsConfirmedTenMinutesAfterItStarts() public {
        _move(330, false);
        vm.warp(T0 + 5 minutes);
        _move(240, false);
        vm.warp(T0 + CONFIRM);
        _move(150, true); // far below the first reading, confirmed all the same
    }

    function test_priceRecoveringButStillOutsideTheBandKeepsTheSameWait() public {
        _move(200, false);
        vm.warp(T0 + CONFIRM);
        _move(330, true);
    }

    function test_jumpToTheOtherSideRestartsTheWait() public {
        _move(300, false);
        vm.warp(T0 + 5 minutes);
        _move(500, false);
        vm.warp(T0 + CONFIRM);
        _move(500, false);
        vm.warp(T0 + 5 minutes + CONFIRM);
        _move(500, true);
    }

    function test_invalidReadingsDoNotRestartTheWait() public {
        _move(300, false);
        oracle.setPrice(0);
        vm.warp(T0 + 5 minutes);
        source.read();
        oracle.setBroken(MockResilientOracle.Break.Revert);
        source.read();
        oracle.setBroken(MockResilientOracle.Break.None);
        vm.warp(T0 + CONFIRM);
        _move(300, true);
    }

    function test_gapInCalls_jumpIsConfirmedByTheNextReadOnTheSameSide() public {
        _move(300, false);
        vm.warp(T0 + 1 days);
        _move(290, true);
    }

    function test_peekNeverStartsTheWait() public {
        oracle.setPrice(300 * USD);
        source.peek();
        vm.warp(T0 + CONFIRM);
        _move(300, false);
    }

    function test_invalidPriceDoesNotBecomeTheReference() public {
        oracle.setPrice(0);
        source.read();
        _move(400, true);
    }

    function test_firstValidPriceAfterABrokenDeployIsConfirmed() public {
        oracle.setPrice(0);
        VenusPriceSource s = _deploy(true);
        oracle.setPrice(123 * USD);
        _assertRead(s, 12_300, true);
    }

    function testFuzz_jumpIsNeverConfirmedBeforeTheDelay(uint256 raw, uint256 wait) public {
        raw = bound(raw, 1e16, 100_000 * USD);
        vm.assume(raw > 460 * USD || raw < 340 * USD);
        wait = bound(wait, 0, CONFIRM - 1);
        oracle.setPrice(raw);
        source.read();
        vm.warp(T0 + wait);
        _assertRead(source, raw / 1e16, false);
    }

    /// Whatever the price does below the band, the first read after the delay is confirmed.
    function testFuzz_fallingPriceCannotPostponeConfirmation(uint256[5] memory dollars) public {
        for (uint256 i = 0; i < 4; i++) {
            vm.warp(T0 + i * 2 minutes);
            _move(bound(dollars[i], 1, 339), false);
        }
        vm.warp(T0 + CONFIRM);
        _move(bound(dollars[4], 1, 339), true);
    }

    // ---- demo override (spec 6.5), T-23, T-31

    function test_overrideMultipliesThePrice() public {
        source.setPriceOverride(7_000);
        _assertRead(source, 28_000, true);
    }

    function test_overrideIsPublic() public {
        vm.prank(address(0xBEEF));
        source.setPriceOverride(12_500);
        _assertRead(source, 50_000, true);
    }

    function test_overrideActsAtOnce() public {
        // A demo -30% must reach defence layers 2 and 3 immediately: still confirmed.
        source.setPriceOverride(7_000);
        _assertRead(source, 28_000, true);
    }

    function test_overrideKeepsTheFlagsOfTheRealPrice() public {
        oracle.setPrice(300 * USD);
        source.setPriceOverride(5_000);
        _assertRead(source, 15_000, false);
    }

    function test_overrideCannotRescueAnInvalidPrice() public {
        source.setPriceOverride(15_000);
        oracle.setPrice(0);
        _assertInvalid(source);
    }

    function test_overriddenPriceAboveTheCapIsNotOk() public {
        oracle.setPrice(90_000 * USD);
        VenusPriceSource s = _deploy(true);
        s.setPriceOverride(15_000);
        _assertInvalid(s);
    }

    function testFuzz_overrideRange(uint256 multiplier) public {
        if (multiplier < 5_000 || multiplier > 15_000) {
            vm.expectRevert(VenusPriceSource.MultiplierOutOfRange.selector);
            source.setPriceOverride(multiplier);
        } else {
            source.setPriceOverride(multiplier);
            _assertRead(source, 40_000 * multiplier / 10_000, true);
        }
    }

    function test_overrideRangeEdges() public {
        source.setPriceOverride(5_000);
        source.setPriceOverride(15_000);
        vm.expectRevert(VenusPriceSource.MultiplierOutOfRange.selector);
        source.setPriceOverride(4_999);
        vm.expectRevert(VenusPriceSource.MultiplierOutOfRange.selector);
        source.setPriceOverride(15_001);
    }

    function test_T31_overrideExpiresAfterOneHour() public {
        source.setPriceOverride(5_000);
        (uint256 m, uint64 expiry) = source.activeOverride();
        assertEq(m, 5_000);
        assertEq(expiry, T0 + 1 hours);
        vm.warp(T0 + 1 hours - 1);
        _assertRead(source, 20_000, true);
        vm.warp(T0 + 1 hours);
        _assertRead(source, 40_000, true);
        (m, expiry) = source.activeOverride();
        assertEq(m, 10_000);
        assertEq(expiry, 0);
    }

    function test_T31_endScenarioRestoresThePrice() public {
        source.setPriceOverride(5_000);
        vm.expectEmit();
        emit VenusPriceSource.DemoOverride(0, 0);
        vm.prank(address(0xBEEF));
        source.endScenario();
        _assertRead(source, 40_000, true);
    }

    function test_overrideEmitsEvent() public {
        vm.expectEmit();
        emit VenusPriceSource.DemoOverride(1, uint64(T0 + 1 hours));
        source.setPriceOverride(7_000);
    }

    function test_T23_overrideRevertsWhenDemoModeIsOff() public {
        VenusPriceSource s = _deploy(false);
        assertFalse(s.demoMode());
        vm.expectRevert(VenusPriceSource.DemoDisabled.selector);
        s.setPriceOverride(10_000);
        vm.expectRevert(VenusPriceSource.DemoDisabled.selector);
        s.endScenario();
        _assertRead(s, 40_000, true);
    }

    function testFuzz_T23_noCallerCanOverrideOutsideDemoMode(address caller, uint256 multiplier) public {
        VenusPriceSource s = _deploy(false);
        vm.prank(caller);
        vm.expectRevert(VenusPriceSource.DemoDisabled.selector);
        s.setPriceOverride(multiplier);
    }

    // ---- constructor guards

    function _expectBadConfig(address o, address a, address cal, uint256 jump, uint256 delay, uint256 unchanged)
        internal
    {
        vm.expectRevert(VenusPriceSource.BadConfig.selector);
        new VenusPriceSource(o, a, cal, jump, delay, unchanged, false);
    }

    function test_constructorRejectsBadConfig() public {
        address o = address(oracle);
        address a = address(asset);
        address cal = address(calendar);
        address eoa = address(0xBEEF);
        address sixDecimals = address(new MockToken(6));
        _expectBadConfig(eoa, a, cal, 1500, 1, 0);
        _expectBadConfig(o, eoa, cal, 1500, 1, 0);
        _expectBadConfig(o, sixDecimals, cal, 1500, 1, 0);
        _expectBadConfig(o, a, cal, 0, 1, 0);
        _expectBadConfig(o, a, cal, 10_001, 1, 0);
        _expectBadConfig(o, a, cal, 1500, 0, 0);
        _expectBadConfig(o, a, address(0), 1500, 1, 7200);
        _expectBadConfig(o, a, eoa, 1500, 1, 7200);
    }

    function test_calendarIsOptionalWhenTheHeuristicIsOff() public {
        new VenusPriceSource(address(oracle), address(asset), address(0), 1500, 1, 0, false);
    }
}
