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
        calendar = new UsEquityCalendar(1, 4, true);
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
        assertFalse(calendar.inPreCloseWindow());
    }

    function testFuzz_outsideCoverageNeverOpen(uint256 ts) public {
        ts = bound(ts, 0, type(uint64).max);
        vm.assume(ts < FIRST_DAY_2026 || ts >= END_OF_2027 + 5 hours);
        assertFalse(_openAt(ts));
        assertFalse(calendar.inPreCloseWindow());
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

    // ---- pre-close window (F-10): 1 h before a daily close, 4 h before a long one

    function _assertWindowStartsAt(uint256 close, uint256 hoursBefore) internal {
        uint256 start = close - hoursBefore * 1 hours;
        vm.warp(start - 1);
        assertFalse(calendar.inPreCloseWindow(), "before window");
        vm.warp(start);
        assertTrue(calendar.inPreCloseWindow(), "window start");
        vm.warp(close - 1);
        assertTrue(calendar.inPreCloseWindow(), "last second");
        vm.warp(close);
        assertFalse(calendar.inPreCloseWindow(), "closed is not 'closing'");
    }

    function test_window_ordinaryWeekdayIsOneHour() public {
        _assertWindowStartsAt(_at(2027, 1, 5, 21, 0), 1); // Tuesday
    }

    function test_window_fridayIsFourHours() public {
        _assertWindowStartsAt(_at(2027, 1, 8, 21, 0), 4);
    }

    function test_window_thursdayBeforeAFridayHolidayIsFourHours() public {
        _assertWindowStartsAt(_at(2027, 3, 25, 20, 0), 4); // Good Friday follows
    }

    function test_window_wednesdayBeforeThanksgivingIsFourHours() public {
        // Next open is Friday 09:30, 41.5 hours later.
        _assertWindowStartsAt(_at(2026, 11, 25, 21, 0), 4);
    }

    function test_window_earlyCloseBeforeAHolidayUsesFourHours() public {
        // Thursday 2026-12-24 closes at 13:00 and Friday is Christmas. Four hours before the
        // close is before the 09:30 open, so the whole session is inside the window.
        vm.warp(_at(2026, 12, 24, 14, 30) - 1);
        assertFalse(calendar.inPreCloseWindow());
        vm.warp(_at(2026, 12, 24, 14, 30));
        assertTrue(calendar.inPreCloseWindow());
        vm.warp(_at(2026, 12, 24, 18, 0));
        assertFalse(calendar.inPreCloseWindow());
    }

    /// The window of every session against the real gap to the next open.
    function test_window_everySessionOf2026And2027() public {
        bytes memory data = SessionVectors.DATA;
        for (uint256 i = 0; i < SessionVectors.COUNT; i++) {
            (uint256 open, uint256 close) = _session(data, i);
            bool longClose = true; // the last known session: the next open is unknown
            if (i + 1 < SessionVectors.COUNT) {
                (uint256 nextOpen,) = _session(data, i + 1);
                longClose = nextOpen - close > 24 hours;
            }
            uint256 start = close - (longClose ? 4 hours : 1 hours);
            if (start > open) {
                vm.warp(start - 1);
                assertFalse(calendar.inPreCloseWindow(), "before window");
            }
            vm.warp(start > open ? start : open);
            assertTrue(calendar.inPreCloseWindow(), "in window");
        }
    }

    function test_window_lengthsAreConstructorArguments() public {
        UsEquityCalendar other = new UsEquityCalendar(2, 6, false);
        assertEq(other.dailyWindowH(), 2);
        assertEq(other.longCloseWindowH(), 6);
        vm.warp(_at(2027, 1, 5, 19, 0));
        assertTrue(other.inPreCloseWindow());
    }

    function test_window_constructorRejectsBadLengths() public {
        vm.expectRevert(UsEquityCalendar.BadConfig.selector);
        new UsEquityCalendar(0, 4, false);
        vm.expectRevert(UsEquityCalendar.BadConfig.selector);
        new UsEquityCalendar(5, 4, false);
        vm.expectRevert(UsEquityCalendar.BadConfig.selector);
        new UsEquityCalendar(1, 25, false);
    }

    function testFuzz_windowImpliesOpen(uint256 ts) public {
        vm.warp(bound(ts, FIRST_DAY_2026, END_OF_2027 - 1));
        if (calendar.inPreCloseWindow()) assertTrue(calendar.isOpen());
    }

    // ---- strict (weekend) health target: the 4 h before a long close, and the long close itself

    function _strictAt(uint256 ts) internal returns (bool) {
        vm.warp(ts);
        return calendar.strictTargetActive();
    }

    function test_strict_ordinaryWeeknightIsOff() public {
        // Tuesday 2027-01-05 close to Wednesday open, and the 1 h daily window before it.
        assertFalse(_strictAt(_at(2027, 1, 5, 20, 30)));
        assertTrue(calendar.inPreCloseWindow());
        assertFalse(_strictAt(_at(2027, 1, 5, 21, 0)));
        assertFalse(_strictAt(_at(2027, 1, 6, 5, 0)));
        assertFalse(_strictAt(_at(2027, 1, 6, 14, 30) - 1));
    }

    function test_strict_fridayBeforeAndAfterTheClose() public {
        uint256 close = _at(2027, 1, 8, 21, 0);
        assertFalse(_strictAt(close - 4 hours - 1));
        assertTrue(_strictAt(close - 4 hours));
        assertTrue(_strictAt(close - 1));
        assertTrue(_strictAt(close));
        assertTrue(_strictAt(close + 1));
    }

    function test_strict_theWholeWeekendUntilMondayOpen() public {
        uint256 mondayOpen = _at(2027, 1, 11, 14, 30);
        for (uint256 ts = _at(2027, 1, 8, 21, 0); ts < mondayOpen; ts += 1 hours) {
            assertTrue(_strictAt(ts), "weekend");
        }
        assertTrue(_strictAt(mondayOpen - 1));
        assertFalse(_strictAt(mondayOpen));
    }

    function test_strict_midWeekHoliday() public {
        assertTrue(_strictAt(_at(2026, 11, 25, 22, 0))); // Wednesday night before Thanksgiving
        assertTrue(_strictAt(_at(2026, 11, 26, 16, 0))); // the holiday
        assertTrue(_strictAt(_at(2026, 11, 27, 14, 0))); // Friday before the open
    }

    function test_strict_earlyCloseBeforeALongGap() public {
        // 2026-12-24 closes at 13:00 New York and Christmas follows.
        assertFalse(_strictAt(_at(2026, 12, 23, 22, 0))); // ordinary Wednesday night
        assertTrue(_strictAt(_at(2026, 12, 24, 14, 30)));
        assertTrue(_strictAt(_at(2026, 12, 24, 18, 0)));
        assertTrue(_strictAt(_at(2026, 12, 28, 14, 30) - 1));
        assertFalse(_strictAt(_at(2026, 12, 28, 14, 30)));
    }

    function test_strict_endOfTheCalendarRange() public {
        assertFalse(_strictAt(_at(2027, 12, 31, 17, 0) - 1));
        assertTrue(_strictAt(_at(2027, 12, 31, 17, 0))); // next open unknown: long
        assertTrue(_strictAt(_at(2027, 12, 31, 21, 0)));
        assertTrue(_strictAt(_at(2028, 1, 3, 16, 0)));
        assertTrue(_strictAt(_at(2028, 6, 1, 16, 0)));
    }

    function test_strict_beforeTheCalendarRange() public {
        assertTrue(_strictAt(0));
        assertTrue(_strictAt(_at(2025, 6, 3, 16, 0)));
        assertTrue(_strictAt(_at(2026, 1, 2, 14, 0))); // morning after New Year's Day
        assertFalse(_strictAt(_at(2026, 1, 2, 16, 0)));
    }

    /// Every session and every gap between sessions, against the IANA-based vectors.
    function test_strict_everySessionAndGapOf2026And2027() public {
        bytes memory data = SessionVectors.DATA;
        for (uint256 i = 0; i + 1 < SessionVectors.COUNT; i++) {
            (uint256 open, uint256 close) = _session(data, i);
            (uint256 nextOpen,) = _session(data, i + 1);
            bool longClose = nextOpen - close > 24 hours;
            uint256 windowStart = close - 4 hours;
            if (windowStart > open) {
                assertFalse(_strictAt(windowStart - 1), "session before window");
                assertEq(_strictAt(windowStart), longClose, "window start");
            } else {
                assertEq(_strictAt(open), longClose, "open inside window");
            }
            assertEq(_strictAt(close - 1), longClose, "last second");
            assertEq(_strictAt(close), longClose, "at close");
            assertEq(_strictAt((close + nextOpen) / 2), longClose, "middle of gap");
            assertEq(_strictAt(nextOpen - 1), longClose, "before next open");
        }
    }

    function testFuzz_strictWhileOpenImpliesPreCloseWindow(uint256 ts) public {
        vm.warp(bound(ts, FIRST_DAY_2026, END_OF_2027 - 1));
        if (calendar.strictTargetActive() && calendar.isOpen()) assertTrue(calendar.inPreCloseWindow());
    }

    // ---- open market time, used by the stale-price heuristic

    function _openSeconds(uint256 from, uint256 to) internal returns (uint256) {
        vm.warp(to);
        return calendar.openSecondsSince(from);
    }

    function test_openSeconds_insideOneSession() public {
        uint256 from = _at(2027, 1, 5, 15, 0);
        assertEq(_openSeconds(from, from), 0);
        assertEq(_openSeconds(from, from + 1 hours), 1 hours);
        assertEq(calendar.openSecondsSince(from + 2 hours), 0, "future");
    }

    function test_openSeconds_skipsNightsWeekendsAndHolidays() public {
        // Friday 15:30 to Monday 10:30 New York: 30 minutes plus one hour.
        assertEq(_openSeconds(_at(2027, 1, 8, 20, 30), _at(2027, 1, 11, 15, 30)), 90 minutes);
        // Thursday before Good Friday 15:00 to Monday 09:30.
        assertEq(_openSeconds(_at(2027, 3, 25, 19, 0), _at(2027, 3, 29, 13, 30)), 1 hours);
    }

    function test_openSeconds_ignoresForcedSessions() public {
        uint256 saturday = _at(2027, 1, 9, 17, 0);
        vm.warp(saturday);
        calendar.forceSession(UsEquityCalendar.Forced.Open);
        assertEq(_openSeconds(saturday, saturday + 30 minutes), 0);
    }

    function test_openSeconds_looksBackAtMostThirtyDays() public {
        uint256 to = _at(2027, 6, 1, 0, 0);
        assertEq(_openSeconds(0, to), _openSeconds(to - 30 days, to));
        assertGt(_openSeconds(0, to), 100 hours);
    }

    function testFuzz_openSecondsMatchesTheSessionVectors(uint256 from, uint256 span) public {
        from = bound(from, FIRST_DAY_2026, END_OF_2027 - 20 days);
        span = bound(span, 0, 20 days);
        bytes memory data = SessionVectors.DATA;
        uint256 expected;
        for (uint256 i = 0; i < SessionVectors.COUNT; i++) {
            (uint256 open, uint256 close) = _session(data, i);
            uint256 lo = open > from ? open : from;
            uint256 hi = close < from + span ? close : from + span;
            if (hi > lo) expected += hi - lo;
        }
        assertEq(_openSeconds(from, from + span), expected);
    }

    // ---- demo override (spec 6.5), T-23, T-31

    function _assertSession(bool open, bool closing) internal view {
        assertEq(calendar.isOpen(), open, "isOpen");
        assertEq(calendar.inPreCloseWindow(), closing, "inPreCloseWindow");
    }

    function test_forceOpenOnAWeekend() public {
        vm.warp(_at(2027, 1, 9, 17, 0));
        vm.prank(address(0xBEEF));
        calendar.forceSession(UsEquityCalendar.Forced.Open);
        _assertSession(true, false);
    }

    function test_forceClosedDuringASession() public {
        vm.warp(_at(2027, 1, 8, 20, 0)); // Friday, one hour before a long close
        _assertSession(true, true);
        calendar.forceSession(UsEquityCalendar.Forced.Closed);
        _assertSession(false, false);
    }

    function test_demo_ordinaryPreClose() public {
        vm.warp(_at(2027, 1, 9, 17, 0)); // a real weekend, so the strict target is on before forcing
        assertTrue(calendar.strictTargetActive());
        calendar.forceSession(UsEquityCalendar.Forced.ClosingSoonDaily);
        _assertSession(true, true);
        assertFalse(calendar.strictTargetActive());
    }

    function test_demo_longPreClose() public {
        vm.warp(_at(2027, 1, 5, 15, 0)); // an ordinary Tuesday morning
        assertFalse(calendar.strictTargetActive());
        calendar.forceSession(UsEquityCalendar.Forced.ClosingSoonLong);
        _assertSession(true, true);
        assertTrue(calendar.strictTargetActive());
        vm.warp(block.timestamp + 1 hours);
        assertFalse(calendar.strictTargetActive(), "expired");
    }

    function test_demo_forcedOpenAndClosedUseTheNormalTarget() public {
        vm.warp(_at(2027, 1, 9, 17, 0));
        calendar.forceSession(UsEquityCalendar.Forced.Open);
        assertFalse(calendar.strictTargetActive());
        calendar.forceSession(UsEquityCalendar.Forced.Closed);
        assertFalse(calendar.strictTargetActive());
        calendar.endScenario();
        assertTrue(calendar.strictTargetActive());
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
        UsEquityCalendar live = new UsEquityCalendar(1, 4, false);
        assertFalse(live.demoMode());
        for (uint8 mode = 0; mode < 5; mode++) {
            vm.expectRevert(UsEquityCalendar.DemoDisabled.selector);
            live.forceSession(UsEquityCalendar.Forced(mode));
        }
        vm.expectRevert(UsEquityCalendar.DemoDisabled.selector);
        live.endScenario();
    }
}
