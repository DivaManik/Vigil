// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {UsEquityCalendar} from "../../contracts/UsEquityCalendar.sol";
import {SessionVectors} from "./SessionVectors.sol";

// UTC literals below: New York is UTC-5 (winter, "EST") or UTC-4 (summer, "EDT").
contract UsEquityCalendarTest is Test {
    UsEquityCalendar internal calendar;

    uint256 internal constant FIRST_DAY_2026 = 1_767_225_600; // 2026-01-01 00:00 UTC
    uint256 internal constant END_OF_2027 = 1_830_297_600; // 2028-01-01 00:00 UTC

    function setUp() public {
        calendar = new UsEquityCalendar(true);
    }

    function _at(uint256 y, uint256 m, uint256 d, uint256 hourUtc, uint256 minute) internal pure returns (uint256) {
        // Independent of the contract: count days year by year and month by month.
        uint256 day;
        for (uint256 i = 1970; i < y; i++) {
            day += _leap(i) ? 366 : 365;
        }
        uint8[12] memory len = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        for (uint256 i = 1; i < m; i++) {
            day += len[i - 1];
            if (i == 2 && _leap(y)) day += 1;
        }
        return (day + d - 1) * 1 days + hourUtc * 1 hours + minute * 1 minutes;
    }

    function _leap(uint256 y) internal pure returns (bool) {
        return y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    }

    function _openAt(uint256 ts) internal returns (bool) {
        vm.warp(ts);
        return calendar.isOpen();
    }

    // ---- regular boundaries, Friday close and Monday open (T-18)

    function test_T18_winterOpenAndCloseBoundaries() public {
        // Tuesday 2027-01-05, EST: 14:30 to 21:00 UTC
        assertFalse(_openAt(_at(2027, 1, 5, 14, 30) - 1));
        assertTrue(_openAt(_at(2027, 1, 5, 14, 30)));
        assertTrue(_openAt(_at(2027, 1, 5, 21, 0) - 1));
        assertFalse(_openAt(_at(2027, 1, 5, 21, 0)));
    }

    function test_T18_summerOpenAndCloseBoundaries() public {
        // Tuesday 2027-07-13, EDT: 13:30 to 20:00 UTC
        assertFalse(_openAt(_at(2027, 7, 13, 13, 30) - 1));
        assertTrue(_openAt(_at(2027, 7, 13, 13, 30)));
        assertTrue(_openAt(_at(2027, 7, 13, 20, 0) - 1));
        assertFalse(_openAt(_at(2027, 7, 13, 20, 0)));
    }

    function test_T18_fridayCloseWeekendAndMondayOpen() public {
        assertTrue(_openAt(_at(2027, 1, 8, 20, 59))); // Friday
        assertFalse(_openAt(_at(2027, 1, 8, 21, 0)));
        assertFalse(_openAt(_at(2027, 1, 9, 17, 0))); // Saturday
        assertFalse(_openAt(_at(2027, 1, 10, 17, 0))); // Sunday
        assertFalse(_openAt(_at(2027, 1, 11, 14, 29))); // Monday
        assertTrue(_openAt(_at(2027, 1, 11, 14, 30)));
    }

    // ---- DST (T-18)

    function test_T18_springForward2027() public {
        // US DST starts Sunday 2027-03-14.
        assertFalse(_openAt(_at(2027, 3, 12, 13, 30))); // Friday before, still EST
        assertTrue(_openAt(_at(2027, 3, 12, 14, 30)));
        assertTrue(_openAt(_at(2027, 3, 15, 13, 30))); // Monday after, EDT
        assertFalse(_openAt(_at(2027, 3, 15, 20, 0)));
    }

    function test_T18_fallBack2026() public {
        // US DST ends Sunday 2026-11-01.
        assertTrue(_openAt(_at(2026, 10, 30, 13, 30))); // EDT
        assertFalse(_openAt(_at(2026, 11, 2, 13, 30))); // EST
        assertTrue(_openAt(_at(2026, 11, 2, 14, 30)));
        assertTrue(_openAt(_at(2026, 11, 2, 20, 30)));
    }

    function test_T18_europeanDstDatesDoNotApply() public {
        // Europe switches on 2027-03-28; New York is already on EDT.
        assertTrue(_openAt(_at(2027, 3, 22, 13, 30)));
    }

    // ---- holidays and early closes (T-18)

    function test_T18_allHolidays() public {
        uint256[3][20] memory h = [
            [uint256(2026), 1, 1],
            [uint256(2026), 1, 19],
            [uint256(2026), 2, 16],
            [uint256(2026), 4, 3],
            [uint256(2026), 5, 25],
            [uint256(2026), 6, 19],
            [uint256(2026), 7, 3],
            [uint256(2026), 9, 7],
            [uint256(2026), 11, 26],
            [uint256(2026), 12, 25],
            [uint256(2027), 1, 1],
            [uint256(2027), 1, 18],
            [uint256(2027), 2, 15],
            [uint256(2027), 3, 26],
            [uint256(2027), 5, 31],
            [uint256(2027), 6, 18],
            [uint256(2027), 7, 5],
            [uint256(2027), 9, 6],
            [uint256(2027), 11, 25],
            [uint256(2027), 12, 24]
        ];
        for (uint256 i = 0; i < h.length; i++) {
            assertFalse(_openAt(_at(h[i][0], h[i][1], h[i][2], 16, 0)), vm.toString(i));
        }
    }

    function _assertEarlyClose(uint256 y, uint256 m, uint256 d) internal {
        // All three are in EST: 13:00 New York is 18:00 UTC.
        assertTrue(_openAt(_at(y, m, d, 14, 30)));
        assertTrue(_openAt(_at(y, m, d, 18, 0) - 1));
        assertFalse(_openAt(_at(y, m, d, 18, 0)));
    }

    function test_T18_earlyCloses() public {
        _assertEarlyClose(2026, 11, 27);
        _assertEarlyClose(2026, 12, 24);
        _assertEarlyClose(2027, 11, 26);
    }

    function test_noEarlyCloseWhereNyseListsNone() public {
        assertTrue(_openAt(_at(2026, 7, 2, 19, 0)));
        assertTrue(_openAt(_at(2027, 7, 2, 19, 0)));
        assertTrue(_openAt(_at(2027, 12, 23, 20, 0)));
        assertTrue(_openAt(_at(2027, 12, 31, 20, 0))); // New Year 2028 falls on Saturday, not observed
    }

    /// Every session of 2026 and 2027 against vectors built with the IANA time zone database.
    function test_T18_everySessionOf2026And2027() public {
        bytes memory data = SessionVectors.DATA;
        assertEq(data.length, SessionVectors.COUNT * 8);
        assertEq(SessionVectors.COUNT, 502);
        uint256 nextDayToCheck = FIRST_DAY_2026 / 1 days;
        for (uint256 i = 0; i < SessionVectors.COUNT; i++) {
            (uint256 open, uint256 close) = _session(data, i);
            // Days between two sessions must be closed at 16:00 UTC (11:00 or 12:00 New York).
            for (; nextDayToCheck < open / 1 days; nextDayToCheck++) {
                assertFalse(_openAt(nextDayToCheck * 1 days + 16 hours), "closed day");
            }
            nextDayToCheck++;
            assertFalse(_openAt(open - 1), "before open");
            assertTrue(_openAt(open), "at open");
            assertTrue(_openAt(close - 1), "before close");
            assertFalse(_openAt(close), "at close");
        }
    }

    function _session(bytes memory data, uint256 i) internal pure returns (uint256 open, uint256 close) {
        uint256 word;
        assembly {
            word := shr(192, mload(add(add(data, 32), mul(i, 8))))
        }
        return (word >> 32, word & type(uint32).max);
    }

    // ---- outside the covered years

    function test_outsideCoverageIsClosed() public {
        assertFalse(_openAt(_at(2025, 12, 31, 16, 0)));
        assertFalse(calendar.isCovered());
        assertFalse(_openAt(_at(2028, 1, 3, 16, 0)));
        assertFalse(calendar.isCovered());
        assertTrue(_openAt(_at(2027, 6, 1, 16, 0)));
        assertTrue(calendar.isCovered());
    }

    function test_tinyTimestampsDoNotRevert() public {
        assertFalse(_openAt(0));
        assertFalse(_openAt(1));
        assertFalse(calendar.closesWithin(4));
    }

    function testFuzz_outsideCoverageNeverOpen(uint256 ts) public {
        ts = bound(ts, 0, type(uint64).max);
        vm.assume(ts < FIRST_DAY_2026 || ts >= END_OF_2027 + 5 hours);
        assertFalse(_openAt(ts));
        assertFalse(calendar.closesWithin(24));
    }

    function testFuzz_openOnlyOnWeekdaysWithinSessionHours(uint256 ts) public {
        ts = bound(ts, FIRST_DAY_2026, END_OF_2027 - 1);
        if (_openAt(ts)) {
            uint256 weekday = (ts / 1 days + 4) % 7; // 0 = Sunday
            assertTrue(weekday >= 1 && weekday <= 5);
            uint256 secondOfDay = ts % 1 days;
            assertGe(secondOfDay, 13 hours + 30 minutes);
            assertLt(secondOfDay, 21 hours);
        }
    }

    // ---- closesWithin (F-10)

    function test_closesWithinBoundary() public {
        uint256 close = _at(2027, 1, 8, 21, 0);
        vm.warp(close - 4 hours - 1);
        assertFalse(calendar.closesWithin(4));
        vm.warp(close - 4 hours);
        assertTrue(calendar.closesWithin(4));
        vm.warp(close - 1);
        assertTrue(calendar.closesWithin(4));
        vm.warp(close);
        assertFalse(calendar.closesWithin(4), "closed is not 'closing'");
    }

    function test_closesWithinUsesTheEarlyClose() public {
        vm.warp(_at(2026, 11, 27, 14, 30));
        assertTrue(calendar.closesWithin(4)); // closes in 3.5 h
        assertFalse(calendar.closesWithin(3));
    }

    function test_closesWithinZeroHoursIsFalse() public {
        vm.warp(_at(2027, 1, 8, 21, 0) - 1);
        assertFalse(calendar.closesWithin(0));
    }

    function testFuzz_closesWithinImpliesOpenAndIsMonotonic(uint256 ts, uint8 hoursAhead) public {
        ts = bound(ts, FIRST_DAY_2026, END_OF_2027 - 1);
        vm.warp(ts);
        if (calendar.closesWithin(hoursAhead)) {
            assertTrue(calendar.isOpen());
            assertTrue(calendar.closesWithin(uint256(hoursAhead) + 1));
        }
    }

    // ---- demo override (spec 6.5), T-23, T-31

    function _assertSession(bool open, bool closing) internal view {
        assertEq(calendar.isOpen(), open, "isOpen");
        assertEq(calendar.closesWithin(4), closing, "closesWithin");
    }

    function test_forceOpenOnAWeekend() public {
        vm.warp(_at(2027, 1, 9, 17, 0));
        vm.prank(address(0xBEEF));
        calendar.forceSession(UsEquityCalendar.Forced.Open);
        _assertSession(true, false);
    }

    function test_forceClosedDuringASession() public {
        vm.warp(_at(2027, 1, 8, 20, 0));
        _assertSession(true, true);
        calendar.forceSession(UsEquityCalendar.Forced.Closed);
        _assertSession(false, false);
    }

    function test_forceClosingSoonOnAWeekend() public {
        vm.warp(_at(2027, 1, 9, 17, 0));
        calendar.forceSession(UsEquityCalendar.Forced.ClosingSoon);
        _assertSession(true, true);
        assertFalse(calendar.closesWithin(0));
    }

    function test_T31_forcedSessionExpiresAfterOneHour() public {
        uint256 start = _at(2027, 1, 9, 17, 0);
        vm.warp(start);
        vm.expectEmit();
        emit UsEquityCalendar.DemoOverride(1, uint64(start + 1 hours));
        calendar.forceSession(UsEquityCalendar.Forced.Open);
        (UsEquityCalendar.Forced mode, uint64 expiry) = calendar.forcedSession();
        assertEq(uint8(mode), 1);
        assertEq(expiry, start + 1 hours);
        vm.warp(start + 1 hours - 1);
        _assertSession(true, false);
        vm.warp(start + 1 hours);
        _assertSession(false, false);
        (mode, expiry) = calendar.forcedSession();
        assertEq(uint8(mode), 0);
        assertEq(expiry, 0);
    }

    function test_T31_endScenarioRestoresTheRealSession() public {
        vm.warp(_at(2027, 1, 9, 17, 0));
        calendar.forceSession(UsEquityCalendar.Forced.Open);
        vm.expectEmit();
        emit UsEquityCalendar.DemoOverride(0, 0);
        vm.prank(address(0xBEEF));
        calendar.endScenario();
        _assertSession(false, false);
    }

    function test_forceNoneReverts() public {
        vm.expectRevert(UsEquityCalendar.BadSession.selector);
        calendar.forceSession(UsEquityCalendar.Forced.None);
    }

    function test_T23_overrideRevertsWhenDemoModeIsOff() public {
        UsEquityCalendar live = new UsEquityCalendar(false);
        assertFalse(live.demoMode());
        for (uint8 mode = 0; mode < 4; mode++) {
            vm.expectRevert(UsEquityCalendar.DemoDisabled.selector);
            live.forceSession(UsEquityCalendar.Forced(mode));
        }
        vm.expectRevert(UsEquityCalendar.DemoDisabled.selector);
        live.endScenario();
    }
}
