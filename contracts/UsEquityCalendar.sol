// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {IUsEquityCalendar} from "./interfaces/IUsEquityCalendar.sol";

/// @title UsEquityCalendar
/// @notice NYSE core session (09:30 to 16:00 New York time) derived from `block.timestamp`,
/// with US daylight saving time, NYSE holidays and 13:00 early closes for 2026 and 2027.
///
/// Source of the holiday and early-close dates: NYSE, "Holidays & Trading Hours",
/// https://www.nyse.com/trade/hours-calendars (read 2026-12-26).
///
/// Outside 2026 and 2027 the market is reported closed (fail closed). Unscheduled closures and
/// trading halts are not known to this contract.
///
/// Demo mode (testnet only): anyone can force the session for one hour.
contract UsEquityCalendar is IUsEquityCalendar {
    enum Forced {
        None,
        Open,
        Closed,
        ClosingSoon
    }

    uint64 public constant OVERRIDE_DURATION = 1 hours;
    uint256 private constant OPEN_AT = 9 hours + 30 minutes;
    uint256 private constant CLOSE_AT = 16 hours;
    uint256 private constant EARLY_CLOSE_AT = 13 hours;

    // US daylight saving time: second Sunday of March 07:00 UTC to first Sunday of November 06:00 UTC.
    uint256 private constant DST_2026_START = 1_772_953_200; // 2026-03-08
    uint256 private constant DST_2026_END = 1_793_512_800; // 2026-11-01
    uint256 private constant DST_2027_START = 1_805_007_600; // 2027-03-14
    uint256 private constant DST_2027_END = 1_825_567_200; // 2027-11-07

    bool public immutable demoMode;

    Forced private _forced;
    uint64 private _forcedExpiry;

    error DemoDisabled();
    error BadSession();

    /// @param kind 0 = override ended, 1 = forced session.
    event DemoOverride(uint8 kind, uint64 expiry);

    modifier onlyDemo() {
        if (!demoMode) revert DemoDisabled();
        _;
    }

    constructor(bool demoMode_) {
        demoMode = demoMode_;
    }

    /// @inheritdoc IUsEquityCalendar
    function isOpen() external view returns (bool) {
        (Forced mode,) = forcedSession();
        if (mode != Forced.None) return mode != Forced.Closed;
        return _secondsToClose() != 0;
    }

    /// @inheritdoc IUsEquityCalendar
    function closesWithin(uint256 hoursAhead) external view returns (bool) {
        (Forced mode,) = forcedSession();
        if (mode != Forced.None) return mode == Forced.ClosingSoon && hoursAhead != 0;
        uint256 left = _secondsToClose();
        return left != 0 && (left + 1 hours - 1) / 1 hours <= hoursAhead;
    }

    /// @notice False when the current New York date is outside the years this calendar knows.
    function isCovered() external view returns (bool) {
        uint256 year = _yyyymmdd(_newYorkTime() / 1 days) / 10_000;
        return year == 2026 || year == 2027;
    }

    /// @notice Demo only. Forces the session for one hour.
    function forceSession(Forced mode) external onlyDemo {
        if (mode == Forced.None) revert BadSession();
        _forced = mode;
        _forcedExpiry = uint64(block.timestamp) + OVERRIDE_DURATION;
        emit DemoOverride(1, _forcedExpiry);
    }

    /// @notice Demo only. Ends the forced session now.
    function endScenario() external onlyDemo {
        _forcedExpiry = 0;
        emit DemoOverride(0, 0);
    }

    /// @notice Forced session in force and its expiry; (None, 0) when there is none.
    function forcedSession() public view returns (Forced mode, uint64 expiry) {
        if (block.timestamp < _forcedExpiry) return (_forced, _forcedExpiry);
        return (Forced.None, 0);
    }

    /// @dev Seconds until the current session closes; 0 when the market is closed.
    function _secondsToClose() private view returns (uint256) {
        uint256 local = _newYorkTime();
        uint256 day = local / 1 days;
        uint256 weekday = (day + 4) % 7; // 1970-01-01 was a Thursday; 0 = Sunday
        if (weekday == 0 || weekday == 6) return 0;

        uint256 date = _yyyymmdd(day);
        if (date < 2026_01_01 || date > 2027_12_31 || _isHoliday(date)) return 0;

        uint256 time = local % 1 days;
        uint256 close = _isEarlyClose(date) ? EARLY_CLOSE_AT : CLOSE_AT;
        return time >= OPEN_AT && time < close ? close - time : 0;
    }

    /// @dev `block.timestamp` shifted to New York wall-clock time. Saturates at 0.
    function _newYorkTime() private view returns (uint256) {
        uint256 t = block.timestamp;
        bool dst = (t >= DST_2026_START && t < DST_2026_END) || (t >= DST_2027_START && t < DST_2027_END);
        uint256 offset = dst ? 4 hours : 5 hours;
        return t > offset ? t - offset : 0;
    }

    function _isHoliday(uint256 date) private pure returns (bool) {
        if (date < 2027_00_00) {
            return date == 2026_01_01 || date == 2026_01_19 || date == 2026_02_16 || date == 2026_04_03
                || date == 2026_05_25 || date == 2026_06_19 || date == 2026_07_03 || date == 2026_09_07
                || date == 2026_11_26 || date == 2026_12_25;
        }
        return date == 2027_01_01 || date == 2027_01_18 || date == 2027_02_15 || date == 2027_03_26
            || date == 2027_05_31 || date == 2027_06_18 || date == 2027_07_05 || date == 2027_09_06
            || date == 2027_11_25 || date == 2027_12_24;
    }

    function _isEarlyClose(uint256 date) private pure returns (bool) {
        return date == 2026_11_27 || date == 2026_12_24 || date == 2027_11_26;
    }

    /// @dev Civil date of a day number counted from 1970-01-01, as yyyymmdd.
    /// Algorithm: Howard Hinnant, "chrono-Compatible Low-Level Date Algorithms", civil_from_days.
    function _yyyymmdd(uint256 day) private pure returns (uint256) {
        uint256 z = day + 719_468;
        uint256 era = z / 146_097;
        uint256 doe = z - era * 146_097;
        uint256 yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        uint256 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        uint256 mp = (5 * doy + 2) / 153;
        uint256 d = doy - (153 * mp + 2) / 5 + 1;
        uint256 m = mp < 10 ? mp + 3 : mp - 9;
        uint256 y = yoe + era * 400 + (m <= 2 ? 1 : 0);
        return y * 10_000 + m * 100 + d;
    }
}
