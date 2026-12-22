// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockFixture, Sessions } from "./StockFixtures.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";

contract MintwareMarketSessionsTest is StockFixture {
    function test_latestOpenIgnoresOpenLabelChangesAndEmergencyClosures() public {
        uint256 open = MON + 1 hours;
        assertEq(calendar.latestOpen(open, 1 days), open);
        assertEq(calendar.latestOpen(MON + 15 hours, 1 days), open);
        assertEq(calendar.latestOpen(open + 1 days, 1 days), 0);
        assertEq(calendar.latestOpen(MON + 6 days, 1 days), 0);
        calendar.addEmergencyClosure(uint64(MON + 15 hours), uint64(MON + 16 hours));
        assertEq(calendar.latestOpen(MON + 16 hours, 1 days), open);
        assertEq(calendar.latestOpen(0, 0), 0);
        vm.expectRevert(Sessions.SearchLimit.selector);
        calendar.latestOpen(MON, 8 days);
    }

    function test_latestOpenHolidayAdjacentClosuresAndDst() public {
        uint64 start = uint64(MON + 3 days);
        calendar.addClosure(start, start + 1 hours);
        calendar.addClosure(start + 1 hours, start + 2 hours);
        assertEq(calendar.latestOpen(start + 2 hours, 1 days), start + 2 hours);
        uint256 springOpen = SPRING - 7 hours + 1 days;
        uint256 fallOpen = FALL - 6 hours + 1 days + 1 hours;
        assertEq(calendar.latestOpen(springOpen + 1, 1 days), springOpen);
        assertEq(calendar.latestOpen(fallOpen + 1, 1 days), fallOpen);
    }

    function testFuzz_latestOpenMatchesShortSecondScan(uint16 offset_, uint16 lookback_)
        public
        view
    {
        uint256 at = MON + 1 hours - 60 + bound(offset_, 0, 120);
        uint256 lookback = bound(lookback_, 0, 120);
        uint256 expected;
        if (calendar.sessionAt(at) != Sessions.Session.Closed) {
            for (uint256 i; i < lookback; ++i) {
                if (calendar.sessionAt(at - i - 1) == Sessions.Session.Closed) {
                    expected = at - i;
                    break;
                }
            }
        }
        assertEq(calendar.latestOpen(at, lookback), expected);
    }

    function test_sessionBoundariesAndHelpers() public view {
        assertEq(uint8(calendar.sessionAt(MON)), uint8(Sessions.Session.Closed));
        assertEq(calendar.nextOpen(MON), MON + 1 hours);
        assertEq(uint8(calendar.sessionAt(MON + 1 hours)), uint8(Sessions.Session.Overnight));
        assertEq(uint8(calendar.sessionAt(MON + 9 hours)), uint8(Sessions.Session.Extended));
        assertEq(
            uint8(calendar.sessionAt(MON + 14 hours + 30 minutes)), uint8(Sessions.Session.Regular)
        );
        assertEq(uint8(calendar.sessionAt(MON + 21 hours)), uint8(Sessions.Session.Extended));
        assertEq(uint8(calendar.sessionAt(MON + 5 days + 1 hours)), uint8(Sessions.Session.Closed));
        assertEq(calendar.timeSinceClose(MON + 5 days + 1 hours), 0);
        assertEq(calendar.timeSinceClose(MON + 6 days), 23 hours);
        assertEq(calendar.timeSinceClose(MON + 15 hours), 0);
        assertEq(calendar.nextOpen(MON + 6 days), MON + 7 days + 1 hours);
        assertEq(calendar.sessionSecondsBetween(MON, MON + 7 days), 5 days);
    }

    function test_dstSwitchesAdjustNextOpenAndPreserveRealCloseTime() public view {
        uint256 springSunday = SPRING - 7 hours;
        uint256 fallSunday = FALL - 6 hours;
        assertEq(calendar.nextOpen(springSunday), springSunday + 1 days);
        assertEq(calendar.nextOpen(fallSunday), fallSunday + 1 days + 1 hours);
        assertEq(calendar.timeSinceClose(SPRING + 2 hours), 32 hours);
        assertEq(calendar.timeSinceClose(FALL + 2 hours), 32 hours);
        // Explicit UTC regular opens shift from 14:30 to 13:30 after spring, back after fall.
        assertEq(
            uint8(calendar.sessionAt(springSunday + 1 days + 13 hours + 30 minutes)),
            uint8(Sessions.Session.Regular)
        );
        assertEq(
            uint8(calendar.sessionAt(fallSunday + 1 days + 13 hours + 30 minutes)),
            uint8(Sessions.Session.Extended)
        );
    }

    function test_holidayAndEarlyClosePublishedAhead() public {
        calendar.addClosure(uint64(MON + 2 days + 18 hours), uint64(MON + 3 days + 1 hours));
        calendar.addClosure(uint64(MON + 4 days + 1 hours), uint64(MON + 5 days + 1 hours));
        assertEq(uint8(calendar.sessionAt(MON + 2 days + 18 hours)), uint8(Sessions.Session.Closed));
        assertEq(calendar.timeSinceClose(MON + 2 days + 20 hours), 2 hours);
        assertEq(calendar.nextOpen(MON + 4 days + 10 hours), MON + 7 days + 1 hours);
        assertEq(calendar.sessionSecondsBetween(MON, MON + 7 days), 5 days - 31 hours);
    }

    function test_governanceDelaysIdentityAndCancellation() public {
        vm.warp(MON - 5 days);
        calendar.addClosure(uint64(MON), uint64(MON + 1 days));
        calendar.proposeRemoveClosure(0);
        // Inserting before the proposed interval must not transfer its approval to a new index.
        calendar.addClosure(uint64(MON - 2 days), uint64(MON - 1 days));
        vm.warp(vm.getBlockTimestamp() + 48 hours - 1);
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.removeClosure(1);
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.removeClosure(0);
        calendar.removeClosure(1);
        calendar.proposeRemoveClosure(0);
        calendar.cancelRemoveClosure(0);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.removeClosure(0);
        Sessions.Window[] memory w = _windows();
        w[0].start += 1;
        calendar.proposeSchedule(w, _transitions());
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.applySchedule(w, _transitions());
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.applySchedule(_windows(), _transitions());
        calendar.applySchedule(w, _transitions());
        assertEq(calendar.nextOpen(MON), MON + 1 hours + 1);
        calendar.proposeSchedule(_windows(), _transitions());
        calendar.cancelSchedule();
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.applySchedule(_windows(), _transitions());
    }

    function test_ownershipTwoStepAndNoRenounce() public {
        address successor = makeAddr("successor");
        calendar.transferOwnership(successor);
        assertEq(calendar.owner(), address(this));
        vm.prank(successor);
        calendar.acceptOwnership();
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this))
        );
        calendar.addClosure(uint64(MON + 3 days), uint64(MON + 4 days));
        vm.prank(successor);
        calendar.addClosure(uint64(MON + 3 days), uint64(MON + 4 days));
        vm.expectRevert(Sessions.RenounceDisabled.selector);
        calendar.renounceOwnership();
    }

    function test_storageAndInputBounds() public {
        vm.expectRevert(Sessions.InvalidClosure.selector);
        calendar.addClosure(3, 3);
        for (uint64 i; i < 64; ++i) {
            calendar.addClosure(uint64(MON + 3 days) + i * 2, uint64(MON + 3 days) + i * 2 + 1);
        }
        vm.expectRevert(Sessions.InvalidClosure.selector);
        calendar.addClosure(uint64(MON + 3 days + 130), uint64(MON + 3 days + 131));
        Sessions.Window[] memory w = _windows();
        w[1].start = w[0].end - 1;
        vm.expectRevert(Sessions.InvalidSchedule.selector);
        calendar.proposeSchedule(w, _transitions());
        Sessions.Transition[] memory t = _transitions();
        t[1].at = t[0].at;
        vm.expectRevert(Sessions.InvalidSchedule.selector);
        calendar.proposeSchedule(_windows(), t);
        vm.expectRevert(Sessions.SearchLimit.selector);
        calendar.sessionSecondsBetween(MON, MON + 8 days);
    }

    function test_longClosureAndEpochHelpers() public {
        vm.warp(MON - 400 days);
        calendar.addClosure(uint64(MON - 398 days), uint64(MON + 400 days));
        assertEq(calendar.nextOpen(MON), 0);
        assertEq(calendar.timeSinceClose(MON), type(uint256).max);
    }

    function testFuzz_dstBoundariesMatchShiftedStandardWeek(uint32 delta, bool fall) public view {
        uint256 at = (fall ? FALL : SPRING) - 2 days + bound(delta, 0, 4 days);
        uint256 shift = at >= SPRING && at < FALL ? 1 hours : 0;
        uint256 phase = (at + 3 days + shift) % 7 days;
        Sessions.Session expected = Sessions.Session.Closed;
        Sessions.Window[] memory w = _windows();
        for (uint256 i; i < w.length; ++i) {
            if (phase >= w[i].start && phase < w[i].end) expected = w[i].kind;
        }
        assertEq(uint8(calendar.sessionAt(at)), uint8(expected));
    }

    function testFuzz_holidayHalfOpenAndElapsed(uint32 offset, uint32 duration) public {
        uint256 start = MON + 1 hours + bound(offset, 1, 3 days);
        uint256 length = bound(duration, 1, 1 days);
        vm.warp(start - 48 hours);
        calendar.addClosure(uint64(start), uint64(start + length));
        assertTrue(calendar.sessionAt(start - 1) != Sessions.Session.Closed);
        assertEq(uint8(calendar.sessionAt(start)), uint8(Sessions.Session.Closed));
        assertEq(uint8(calendar.sessionAt(start + length - 1)), uint8(Sessions.Session.Closed));
        assertTrue(calendar.sessionAt(start + length) != Sessions.Session.Closed);
        assertEq(calendar.nextOpen(start), start + length);
        assertEq(calendar.timeSinceClose(start + length - 1), length - 1);
        assertEq(calendar.sessionSecondsBetween(MON, MON + 7 days), 5 days - length);
    }

    function testFuzz_elapsedAcrossDstMatchesSecondSampling(uint32 delta, bool fall) public view {
        uint256 at = (fall ? FALL : SPRING) - 200 + bound(delta, 0, 400);
        uint256 expected;
        for (uint256 i; i < 120; ++i) {
            if (calendar.sessionAt(at + i) != Sessions.Session.Closed) ++expected;
        }
        assertEq(calendar.sessionSecondsBetween(at, at + 120), expected);
    }
}
