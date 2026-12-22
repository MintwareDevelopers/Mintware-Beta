// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import { StockFixture, StockFeed, Mark, Sessions } from "./StockFixtures.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";

contract StockMarkT17cTest is StockFixture {
    function test_dropMissingProbeRequiresNoticeAndStillInspectsSupportedProbes() public {
        bytes4 selector = bytes4(keccak256("uiMultiplier()"));
        vm.mockCallRevert(address(stock), abi.encodeWithSelector(selector), "");
        mark.proposeDropProbes(4);
        vm.warp(mark.probeDropReadyAt() - 1);
        vm.expectRevert(Mark.DelayNotElapsed.selector);
        mark.applyDropProbes();
        vm.expectRevert(abi.encodeWithSelector(Mark.RequiredProbeFailed.selector, selector));
        mark.latestMark();
        vm.warp(vm.getBlockTimestamp() + 1);
        mark.applyDropProbes();
        assertEq(mark.requiredProbes(), 27);
        assertEq(mark.pendingProbeDrops(), 0);
        feed.set(100e8, vm.getBlockTimestamp());
        mark.latestMark();
        mark.latestMark();
        // Dropping a requirement never ignores a supported pause signal.
        mark.proposeDropProbes(1);
        vm.warp(mark.probeDropReadyAt());
        mark.applyDropProbes();
        stock.setPaused(true, false);
        assertTrue(mark.corporateActionPending());
    }

    function test_dropProbeAuthorizationExpiryReplacementCancelAndHandoff() public {
        address next = makeAddr("next owner");
        vm.prank(next);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, next));
        mark.proposeDropProbes(1);
        vm.expectRevert(Mark.InvalidConfiguration.selector);
        mark.proposeDropProbes(0);
        vm.expectRevert(Mark.InvalidConfiguration.selector);
        mark.proposeDropProbes(32);
        mark.proposeDropProbes(1);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        mark.proposeDropProbes(2);
        uint64 ready = mark.probeDropReadyAt();
        vm.warp(ready - 1);
        vm.expectRevert(Mark.DelayNotElapsed.selector);
        mark.applyDropProbes();
        vm.warp(ready + 7 days + 1);
        vm.expectRevert(Mark.ProposalExpired.selector);
        mark.applyDropProbes();
        mark.cancelDropProbes();
        vm.expectRevert(Mark.DelayNotElapsed.selector);
        mark.applyDropProbes();
        mark.proposeDropProbes(2);
        ready = mark.probeDropReadyAt();
        mark.transferOwnership(next);
        vm.prank(next);
        mark.acceptOwnership();
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this))
        );
        mark.cancelDropProbes();
        vm.expectRevert(Mark.RenounceDisabled.selector);
        mark.renounceOwnership();
        assertEq(mark.probeDropReadyAt(), ready);
        vm.warp(ready + 7 days);
        vm.prank(next);
        mark.applyDropProbes();
        assertEq(mark.requiredProbes(), 29);
        vm.prank(next);
        vm.expectRevert(Mark.InvalidConfiguration.selector);
        mark.proposeDropProbes(2);
    }

    function test_emergencyClosureNeverExtendsFreshness() public {
        uint64 now_ = uint64(vm.getBlockTimestamp());
        calendar.addEmergencyClosure(now_, now_ + 3 hours);
        assertEq(uint8(calendar.sessionAt(now_)), uint8(Sessions.Session.Regular));
        vm.warp(now_ + 1 hours + 1);
        vm.expectRevert(Mark.StaleFeed.selector);
        mark.latestMark();
        feed.set(100e8 + 1, vm.getBlockTimestamp());
        mark.latestMark();
        feed.set(100e8, vm.getBlockTimestamp());
        mark.latestMark();
        vm.warp(now_ + 4 hours);
        assertEq(calendar.sessionSecondsBetween(now_, vm.getBlockTimestamp()), 1 hours);
        feed.set(100.5e8, vm.getBlockTimestamp());
        mark.latestMark();
    }

    function testFuzz_emergencyOnlySubtractsOpenTime(uint32 offset_, uint32 duration_) public {
        uint64 from = uint64(vm.getBlockTimestamp());
        uint64 start = from + uint64(bound(offset_, 0, 6 days));
        uint64 end = start + uint64(bound(duration_, 1, 7 days - (start - from)));
        uint256 before_ = calendar.sessionSecondsBetween(from, from + 7 days);
        uint256 removed = calendar.sessionSecondsBetween(start, end);
        uint8 label = uint8(calendar.sessionAt(start));
        uint256 next = calendar.nextOpen(start);
        uint256 since = calendar.timeSinceClose(start);
        calendar.addEmergencyClosure(start, end);
        assertEq(calendar.sessionSecondsBetween(from, from + 7 days), before_ - removed);
        assertEq(uint8(calendar.sessionAt(start)), label);
        assertEq(calendar.nextOpen(start), next);
        assertEq(calendar.timeSinceClose(start), since);
    }

    function test_emergencyRemovalNoticeExpiryAndIntervalBinding() public {
        uint64 now_ = uint64(vm.getBlockTimestamp());
        calendar.addEmergencyClosure(now_ + 1 hours, now_ + 10 days);
        calendar.proposeRemoveEmergencyClosure(0);
        // Insertion changes the index, not the approved interval.
        calendar.addEmergencyClosure(now_, now_ + 1 hours);
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.removeEmergencyClosure(1);
        vm.warp(now_ + 48 hours);
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.removeEmergencyClosure(0);
        calendar.removeEmergencyClosure(1);
        calendar.proposeRemoveEmergencyClosure(0);
        vm.warp(vm.getBlockTimestamp() + 9 days + 1);
        vm.expectRevert(Sessions.ProposalExpired.selector);
        calendar.removeEmergencyClosure(0);
        calendar.proposeRemoveEmergencyClosure(0);
        calendar.cancelRemoveEmergencyClosure(0);
        vm.expectRevert(Sessions.DelayNotElapsed.selector);
        calendar.removeEmergencyClosure(0);
    }

    function test_emergencyClosureAuthorizationValidationAndCapacity() public {
        uint64 now_ = uint64(vm.getBlockTimestamp());
        address other = makeAddr("other");
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, other));
        calendar.addEmergencyClosure(now_, now_ + 1);
        vm.expectRevert(Sessions.InvalidClosure.selector);
        calendar.addEmergencyClosure(now_ - 1, now_ + 1);
        vm.expectRevert(Sessions.InvalidClosure.selector);
        calendar.addEmergencyClosure(now_, now_);
        calendar.addEmergencyClosure(now_, now_ + 2);
        vm.expectRevert(Sessions.InvalidClosure.selector);
        calendar.addEmergencyClosure(now_ + 1, now_ + 3);
        for (uint64 i = 1; i < 64; ++i) {
            calendar.addEmergencyClosure(now_ + 2 * i, now_ + 2 * i + 2);
        }
        vm.expectRevert(Sessions.InvalidClosure.selector);
        calendar.addEmergencyClosure(now_ + 128, now_ + 130);
        assertEq(calendar.sessionSecondsBetween(now_, now_ + 130), 2);
    }
}
