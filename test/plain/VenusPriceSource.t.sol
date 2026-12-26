// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {VenusPriceSource} from "../../contracts/VenusPriceSource.sol";
import {MockResilientOracle, MockToken} from "./Mocks.sol";

contract VenusPriceSourceTest is Test {
    uint256 internal constant USD = 1e18;
    uint256 internal constant MAX_JUMP_BPS = 1500;
    uint256 internal constant CONFIRM = 1 hours;
    uint256 internal constant T0 = 1_798_000_000;

    MockResilientOracle internal oracle;
    MockToken internal asset;
    VenusPriceSource internal source;

    function setUp() public {
        vm.warp(T0);
        oracle = new MockResilientOracle();
        asset = new MockToken(18);
        oracle.setPrice(400 * USD);
        source = _deploy(true);
    }

    function _deploy(bool demo) internal returns (VenusPriceSource) {
        return new VenusPriceSource(address(oracle), address(asset), MAX_JUMP_BPS, CONFIRM, demo);
    }

    function _assertRead(VenusPriceSource s, uint256 cents, bool ok) internal {
        (uint64 peeked, bool peekOk) = s.peek();
        assertEq(peekOk, ok, "peek ok");
        assertEq(peeked, cents, "peek price");
        (uint64 price, bool readOk) = s.read();
        assertEq(readOk, ok, "read ok");
        assertEq(price, cents, "read price");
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

    // ---- T-15 zero, too large, failing oracle

    function test_T15_zeroPriceIsNotOk() public {
        oracle.setPrice(0);
        _assertRead(source, 0, false);
    }

    function test_T15_priceBelowOneCentIsNotOk() public {
        oracle.setPrice(1e16 - 1);
        _assertRead(source, 0, false);
    }

    function test_exactlyHundredThousandDollarsIsOk() public {
        oracle.setPrice(100_000 * USD);
        VenusPriceSource fresh = _deploy(true);
        _assertRead(fresh, 10_000_000, true);
    }

    function testFuzz_tooLargePriceIsNotOk(uint256 raw) public {
        raw = bound(raw, 100_000 * USD + 1e16, type(uint256).max);
        oracle.setPrice(raw);
        _assertRead(source, 0, false);
    }

    function test_revertingOracleIsNotOk() public {
        oracle.setBroken(MockResilientOracle.Break.Revert);
        _assertRead(source, 0, false);
    }

    function test_shortOracleAnswerIsNotOk() public {
        oracle.setBroken(MockResilientOracle.Break.Empty);
        _assertRead(source, 0, false);
    }

    // ---- T-16 staleness: only what Venus itself rejects

    function test_T16_staleRejectedByVenusIsNotOk() public {
        oracle.setMaxAge(3800);
        vm.warp(T0 + 3800);
        _assertRead(source, 40_000, true);
        vm.warp(T0 + 3801);
        _assertRead(source, 0, false);
    }

    function test_T16_limit_unchangedPriceStaysOkWhenVenusHasNoMaxAge() public {
        // Documents the limit: IResilientOracle exposes no timestamp. This is the testnet case.
        vm.warp(T0 + 3650 days);
        _assertRead(source, 40_000, true);
    }

    // ---- T-17 jumps

    function test_T17_moveAtTheLimitIsAccepted() public {
        oracle.setPrice(460 * USD); // +15%
        _assertRead(source, 46_000, true);
    }

    function test_T17_jumpUpIsNotOk() public {
        oracle.setPrice(461 * USD);
        _assertRead(source, 0, false);
    }

    function test_T17_jumpDownIsNotOk() public {
        oracle.setPrice(339 * USD);
        _assertRead(source, 0, false);
    }

    function test_jumpThatPersistsIsAcceptedAfterTheDelay() public {
        oracle.setPrice(300 * USD);
        _assertRead(source, 0, false);
        vm.warp(T0 + CONFIRM - 1);
        _assertRead(source, 0, false);
        vm.warp(T0 + CONFIRM);
        _assertRead(source, 30_000, true);
        // The new level is now the reference.
        oracle.setPrice(400 * USD);
        _assertRead(source, 0, false);
    }

    function test_jumpThatRevertsClearsTheCandidate() public {
        oracle.setPrice(300 * USD);
        source.read();
        oracle.setPrice(400 * USD);
        _assertRead(source, 40_000, true);
        vm.warp(T0 + CONFIRM);
        oracle.setPrice(300 * USD);
        _assertRead(source, 0, false);
    }

    function test_aDifferentJumpRestartsTheDelay() public {
        oracle.setPrice(300 * USD);
        source.read();
        vm.warp(T0 + CONFIRM / 2);
        oracle.setPrice(200 * USD);
        source.read();
        vm.warp(T0 + CONFIRM);
        _assertRead(source, 0, false);
        vm.warp(T0 + CONFIRM / 2 + CONFIRM);
        _assertRead(source, 20_000, true);
    }

    function test_peekNeverMovesTheReference() public {
        oracle.setPrice(450 * USD);
        source.peek();
        oracle.setPrice(339 * USD); // within 15% of 400, not of 450
        (, bool ok) = source.peek();
        assertFalse(ok);
        oracle.setPrice(340 * USD);
        _assertRead(source, 34_000, true);
    }

    function test_invalidPriceDoesNotBecomeTheReference() public {
        oracle.setPrice(0);
        source.read();
        oracle.setPrice(400 * USD);
        _assertRead(source, 40_000, true);
    }

    function test_firstValidPriceAfterABrokenDeployIsAccepted() public {
        oracle.setPrice(0);
        VenusPriceSource s = _deploy(true);
        oracle.setPrice(123 * USD);
        _assertRead(s, 12_300, true);
    }

    function testFuzz_jumpBeyondLimitNeverPassesBeforeTheDelay(uint256 raw, uint256 wait) public {
        raw = bound(raw, 1e16, 100_000 * USD);
        vm.assume(raw > 460 * USD || raw < 340 * USD);
        wait = bound(wait, 0, CONFIRM - 1);
        oracle.setPrice(raw);
        source.read();
        vm.warp(T0 + wait);
        _assertRead(source, 0, false);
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

    function test_overrideIsNotBlockedByTheJumpGuard() public {
        source.setPriceOverride(5_000);
        _assertRead(source, 20_000, true);
    }

    function test_overrideCannotRescueAnInvalidPrice() public {
        source.setPriceOverride(15_000);
        oracle.setPrice(0);
        _assertRead(source, 0, false);
    }

    function test_overriddenPriceAboveTheCapIsNotOk() public {
        oracle.setPrice(90_000 * USD);
        VenusPriceSource s = _deploy(true);
        s.setPriceOverride(15_000);
        _assertRead(s, 0, false);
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

    function _expectBadConfig(address o, address a, uint256 jump, uint256 delay) internal {
        vm.expectRevert(VenusPriceSource.BadConfig.selector);
        new VenusPriceSource(o, a, jump, delay, false);
    }

    function test_constructorRejectsBadConfig() public {
        address o = address(oracle);
        address a = address(asset);
        address eoa = address(0xBEEF);
        address sixDecimals = address(new MockToken(6));
        _expectBadConfig(eoa, a, 1500, 1);
        _expectBadConfig(o, eoa, 1500, 1);
        _expectBadConfig(o, sixDecimals, 1500, 1);
        _expectBadConfig(o, a, 0, 1);
        _expectBadConfig(o, a, 10_001, 1);
        _expectBadConfig(o, a, 1500, 0);
    }
}
