// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {PriceBoard} from "../../contracts/PriceBoard.sol";
import {VenusPriceSource} from "../../contracts/VenusPriceSource.sol";
import {UsEquityCalendar} from "../../contracts/UsEquityCalendar.sol";
import {MockToken} from "./Mocks.sol";

/// The closing price record (D38), the two session closes it rests on, and the PriceBoard, all real.
contract ClosingPriceTest is Test {
    uint256 internal constant USD = 1e18;
    uint256 internal constant CONFIRM = 10 minutes;
    uint256 internal constant MAX_AGE = 90 minutes;
    // One second, so that the record's window can be tried second by second; the deployed 10 minutes are
    // tried in `test_boardTakesOnePostAnInterval` and `test_whatAWrongWriterCanStillDo`.
    uint256 internal constant MIN_INTERVAL = 1;
    // Wide, so that one post can make a price the jump guard holds back; the deployed 15% and 10 minutes are
    // tried on `_deployed()`.
    uint256 internal constant WIDE_STEP = 5000;
    // New York 16:00 on Monday 4, Tuesday 5 and Friday 8 January 2027.
    uint256 internal constant MONDAY_CLOSE = 1_799_096_400;
    uint256 internal constant CLOSE = 1_799_182_800;
    uint256 internal constant FRIDAY_CLOSE = 1_799_442_000;

    address internal writer = address(0xB0B);
    MockToken internal asset;
    UsEquityCalendar internal calendar;
    PriceBoard internal board;
    VenusPriceSource internal source;

    function setUp() public {
        vm.warp(CLOSE - 6 hours);
        asset = new MockToken(18);
        calendar = new UsEquityCalendar(1, 4, true);
        board = new PriceBoard(address(asset), address(this), writer, MAX_AGE, MIN_INTERVAL, WIDE_STEP);
        _post(400);
        source = new VenusPriceSource(address(board), address(asset), address(calendar), 1500, CONFIRM, 0, true);
    }

    function _post(uint256 dollars) internal {
        vm.prank(writer);
        board.post(dollars * USD);
    }

    function _readAt(uint256 at, uint256 dollars) internal {
        vm.warp(at);
        _post(dollars);
        source.read();
    }

    function _assertClose(uint256 dollars, uint256 session) internal view {
        (uint64 cents, uint64 at) = source.lastClose();
        assertEq(cents, dollars * 100, "closing price");
        assertEq(at, session, "session");
    }

    // ---- session closes

    function test_sessionCloses() public {
        assertEq(calendar.currentSessionClose(), CLOSE);
        assertEq(calendar.previousSessionClose(), MONDAY_CLOSE);
        vm.warp(CLOSE - 1);
        assertEq(calendar.currentSessionClose(), CLOSE);
        vm.warp(CLOSE);
        assertEq(calendar.currentSessionClose(), 0);
        assertEq(calendar.previousSessionClose(), CLOSE);
        vm.warp(FRIDAY_CLOSE + 2 days); // Sunday
        assertEq(calendar.previousSessionClose(), FRIDAY_CLOSE);
    }

    function test_sessionClosesOverHolidaysEarlyClosesAndTheClockChange() public {
        vm.warp(1_800_046_800 + 3 days); // Monday 18 January 2027 is a holiday
        assertEq(calendar.previousSessionClose(), 1_800_046_800);
        vm.warp(1_827_252_000); // 13:00 on Friday 26 November 2027, an early close
        assertEq(calendar.previousSessionClose(), 1_827_252_000);
        vm.warp(1_827_252_000 - 1);
        assertEq(calendar.currentSessionClose(), 1_827_252_000);
        vm.warp(1_805_140_800); // 16:00 on Monday 15 March 2027, the first day of summer time
        assertEq(calendar.previousSessionClose(), 1_805_140_800);
        vm.warp(1_805_140_800 - 1);
        assertEq(calendar.previousSessionClose(), 1_804_885_200);
    }

    function test_noSessionCloseOutsideTheCoveredYears() public {
        vm.warp(1_830_286_800 + 1); // just after the last session of 2027
        assertEq(calendar.previousSessionClose(), 1_830_286_800);
        vm.warp(1_830_524_400); // 3 January 2028
        assertEq(calendar.previousSessionClose(), 0);
        assertEq(calendar.currentSessionClose(), 0);
    }

    function test_forcedSessionDoesNotChangeTheCloses() public {
        calendar.forceSession(UsEquityCalendar.Forced.Closed);
        assertEq(calendar.currentSessionClose(), CLOSE);
        vm.warp(CLOSE + 6 hours);
        calendar.forceSession(UsEquityCalendar.Forced.Open);
        assertEq(calendar.currentSessionClose(), 0);
        assertEq(calendar.previousSessionClose(), CLOSE);
    }

    // ---- the record

    function test_recordsOnlyInTheLastThirtyMinutes() public {
        _readAt(CLOSE - 30 minutes - 1, 400);
        _assertClose(0, 0);
        _readAt(CLOSE - 30 minutes, 401);
        _assertClose(401, CLOSE);
        _readAt(CLOSE - 1, 402); // a later read replaces it
        _assertClose(402, CLOSE);
        _readAt(CLOSE, 403); // the session is over
        _assertClose(402, CLOSE);
        _readAt(CLOSE + 8 hours, 410);
        _assertClose(402, CLOSE);
    }

    function test_keepsAnEarlierSessionsRecordUnderItsOwnSession() public {
        _readAt(CLOSE - 1 minutes, 400);
        _readAt(CLOSE + 1 days - 2 hours, 420); // nobody reads near Wednesday's close
        vm.warp(CLOSE + 1 days + 1 hours);
        _assertClose(400, CLOSE);
        assertEq(calendar.previousSessionClose(), CLOSE + 1 days, "so it is no record now");
    }

    function test_recordsTheEarlyClose() public {
        _readAt(1_827_252_000 - 10 minutes, 400);
        _assertClose(400, 1_827_252_000);
    }

    function test_doesNotRecordAnUnconfirmedPrice() public {
        _readAt(CLOSE - 29 minutes, 400);
        _readAt(CLOSE - 5 minutes, 480); // 20% up: the jump guard holds it back
        _assertClose(400, CLOSE);
    }

    function test_anUnconfirmedFallLowersTheRecord() public {
        _readAt(CLOSE - 29 minutes, 400);
        _readAt(CLOSE - 5 minutes, 320); // 20% down: unconfirmed
        _assertClose(320, CLOSE);
        _readAt(CLOSE - 4 minutes, 330); // still unconfirmed, and higher: nothing changes
        _assertClose(320, CLOSE);
        _readAt(CLOSE - 3 minutes, 400); // confirmed again: a later read replaces
        _assertClose(400, CLOSE);
    }

    function test_anUnconfirmedPriceMakesNoRecord() public {
        _readAt(CLOSE - 1 minutes, 400); // today's record
        _readAt(CLOSE + 1 days - 5 minutes, 320); // the next session: unconfirmed, no record of it yet
        _assertClose(400, CLOSE);
    }

    function test_recordsAJumpOnceItIsConfirmed() public {
        _readAt(CLOSE - 29 minutes, 400);
        _readAt(CLOSE - 20 minutes, 480);
        _readAt(CLOSE - 10 minutes, 480);
        _assertClose(480, CLOSE);
    }

    function test_doesNotRecordAPossiblyStalePrice() public {
        VenusPriceSource strict =
            new VenusPriceSource(address(board), address(asset), address(calendar), 1500, CONFIRM, 2 hours, true);
        vm.warp(CLOSE - 10 minutes);
        _post(400); // unchanged for over two open hours
        (,,, bool stale) = strict.read();
        assertTrue(stale, "reposting the same value is no price change");
        (uint64 cents,) = strict.lastClose();
        assertEq(cents, 0);
        vm.warp(block.timestamp + MIN_INTERVAL);
        _post(401);
        strict.read();
        (cents,) = strict.lastClose();
        assertEq(cents, 40_100);
    }

    function test_theTestPriceSwitchDoesNotReachTheRecord() public {
        vm.warp(CLOSE - 1 minutes);
        source.setPriceOverride(15_000);
        _readAt(CLOSE - 1 minutes, 400);
        _assertClose(400, CLOSE);
        (uint64 cents,,,) = source.peek();
        assertEq(cents, 60_000, "the current price is scaled");
    }

    function test_aForcedSessionRecordsNoNightPrice() public {
        _readAt(CLOSE - 1 minutes, 400);
        vm.warp(CLOSE + 5 hours);
        calendar.forceSession(UsEquityCalendar.Forced.Open);
        _readAt(block.timestamp, 440);
        _assertClose(400, CLOSE);
    }

    function test_aBoardThatIsTooOldRecordsNothing() public {
        vm.warp(CLOSE - 10 minutes);
        (, bool valid,,) = source.read();
        assertFalse(valid);
        _assertClose(0, 0);
    }

    // ---- the board

    function test_boardGivesThePostedPrice() public view {
        assertEq(board.getPrice(address(asset)), 400 * USD);
        assertEq(board.price(), 400 * USD);
        assertEq(board.updatedAt(), block.timestamp);
        assertEq(board.writer(), writer);
    }

    function test_boardExpiresAfterMaxAge() public {
        uint256 posted = block.timestamp;
        vm.warp(posted + MAX_AGE);
        assertEq(board.getPrice(address(asset)), 400 * USD);
        vm.warp(posted + MAX_AGE + 1);
        vm.expectRevert(PriceBoard.PriceTooOld.selector);
        board.getPrice(address(asset));
        _post(400); // the same price again renews it
        assertEq(board.getPrice(address(asset)), 400 * USD);
    }

    function test_boardRefusesAnotherAssetAndAnEmptyBoard() public {
        vm.expectRevert(PriceBoard.WrongAsset.selector);
        board.getPrice(address(this));
        PriceBoard empty = new PriceBoard(address(asset), address(this), writer, MAX_AGE, MIN_INTERVAL, WIDE_STEP);
        vm.expectRevert(PriceBoard.NoPrice.selector);
        empty.getPrice(address(asset));
    }

    function test_onlyTheWriterPostsAndOnlyTheOwnerReplacesThem() public {
        vm.expectRevert(PriceBoard.NotWriter.selector);
        board.post(400 * USD);
        vm.prank(writer);
        vm.expectRevert();
        board.setWriter(writer);
        board.setWriter(address(this));
        vm.warp(block.timestamp + MIN_INTERVAL);
        board.post(401 * USD);
        vm.prank(writer);
        vm.expectRevert(PriceBoard.NotWriter.selector);
        board.post(400 * USD);
        vm.expectRevert(PriceBoard.BadConfig.selector);
        board.setWriter(address(0));
    }

    /// A board with the deployed limits, written by this contract.
    function _deployed() internal returns (PriceBoard) {
        return new PriceBoard(address(asset), address(this), address(this), MAX_AGE, CONFIRM, 1500);
    }

    function _source(PriceBoard of_) internal returns (VenusPriceSource) {
        return new VenusPriceSource(address(of_), address(asset), address(calendar), 1500, CONFIRM, 0, true);
    }

    function test_boardTakesOnePostAnInterval() public {
        PriceBoard slow = _deployed();
        slow.post(400 * USD); // the first needs no wait
        vm.warp(block.timestamp + CONFIRM - 1);
        vm.expectRevert(PriceBoard.TooSoon.selector);
        slow.post(460 * USD);
        vm.expectRevert(PriceBoard.TooSoon.selector);
        slow.post(400 * USD); // a renewal too
        vm.warp(block.timestamp + 1);
        slow.post(460 * USD);
    }

    /// Both edges of the band, on a price where 15% does not divide evenly. A full step is confirmed at once.
    function test_boardBandIsTheJumpGuardsAndAFullStepIsConfirmedAtOnce() public {
        PriceBoard slow = _deployed();
        uint256 price = 386_659_331_224_390_181_381;
        slow.post(price);
        VenusPriceSource guarded = _source(slow);
        for (uint256 i; i < 6; i++) {
            bool up = i % 2 == 0;
            uint256 step = price * 1500 / 10_000;
            vm.warp(block.timestamp + CONFIRM);
            vm.expectRevert(PriceBoard.BadPrice.selector);
            slow.post(up ? price + step + 1 : price - step - 1);
            price = up ? price + step : price - step;
            slow.post(price);
            (, bool valid, bool confirmed,) = guarded.read();
            assertTrue(valid && confirmed);
        }
    }

    function test_boardBandHoldsAfterThePriceHasExpired() public {
        PriceBoard slow = _deployed();
        slow.post(400 * USD);
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(PriceBoard.BadPrice.selector);
        slow.post(461 * USD);
        vm.expectRevert(PriceBoard.BadPrice.selector);
        slow.post(0);
        slow.post(460 * USD);
    }

    /// The limit of what the checks give: a wrong writer moves the price one step an interval, compounding.
    function test_whatAWrongWriterCanStillDo() public {
        PriceBoard slow = _deployed();
        slow.post(400 * USD);
        VenusPriceSource guarded = _source(slow);
        uint256 start = block.timestamp;
        uint256 price = 400 * USD;
        for (uint256 i; i < 6; i++) {
            vm.warp(block.timestamp + CONFIRM);
            price += price * 1500 / 10_000;
            slow.post(price);
            guarded.read();
        }
        (uint64 cents,, bool confirmed,) = guarded.read();
        assertTrue(confirmed);
        assertEq(block.timestamp - start, 1 hours);
        assertEq(cents, 92_522); // 400 x 1.15^6
    }

    function test_aRealCrashReachesTheBoardInSteps() public {
        PriceBoard slow = _deployed();
        slow.post(400 * USD);
        VenusPriceSource guarded = _source(slow);
        vm.warp(block.timestamp + CONFIRM);
        vm.expectRevert(PriceBoard.BadPrice.selector);
        slow.post(300 * USD); // -25% at once
        slow.post(340 * USD);
        (uint64 cents,, bool confirmed,) = guarded.read();
        assertTrue(confirmed);
        assertEq(cents, 34_000);
        vm.warp(block.timestamp + CONFIRM);
        slow.post(300 * USD);
        (cents,, confirmed,) = guarded.read();
        assertTrue(confirmed);
        assertEq(cents, 30_000);
    }

    function test_boardConstructorRejectsBadConfig() public {
        _badBoard(address(0), writer, MAX_AGE, CONFIRM, 1500);
        _badBoard(address(asset), address(0), MAX_AGE, CONFIRM, 1500);
        _badBoard(address(asset), writer, 0, CONFIRM, 1500);
        _badBoard(address(asset), writer, MAX_AGE, 0, 1500);
        _badBoard(address(asset), writer, MAX_AGE, MAX_AGE, 1500);
        _badBoard(address(asset), writer, MAX_AGE, CONFIRM, 0);
        _badBoard(address(asset), writer, MAX_AGE, CONFIRM, 10_000);
    }

    function _badBoard(address of_, address writer_, uint256 age, uint256 interval, uint256 step) internal {
        vm.expectRevert(PriceBoard.BadConfig.selector);
        new PriceBoard(of_, address(this), writer_, age, interval, step);
    }

    function test_aRealFallWaitsInTheJumpGuardWhenNobodyReadBetweenTheSteps() public {
        vm.warp(block.timestamp + MIN_INTERVAL);
        _post(300); // -25% since the last reading
        (uint64 cents, bool valid, bool confirmed,) = source.read();
        assertTrue(valid && !confirmed);
        assertEq(cents, 30_000);
        vm.warp(block.timestamp + CONFIRM);
        (, valid, confirmed,) = source.read();
        assertTrue(valid && confirmed);
    }

    function test_anExpiredBoardIsAnInvalidPrice() public {
        vm.warp(block.timestamp + MAX_AGE + 1);
        (uint64 cents, bool valid,,) = source.peek();
        assertFalse(valid);
        assertEq(cents, 0);
    }
}
