// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockFixture, Mark, Sessions } from "./StockFixtures.sol";

/// Regression: a near-term closure cannot relax freshness.
contract F2_ClosureBypassesFreshnessDelay is StockFixture {
    function test_addClosureCannotInstantlyRevalidateStalePrice() public {
        vm.warp(vm.getBlockTimestamp() + 2 hours); // Monday 17:00 UTC, Regular, feed 2h old
        vm.expectRevert(Mark.StaleFeed.selector);
        mark.latestMark();

        uint64 nowTs = uint64(vm.getBlockTimestamp());
        vm.expectRevert(Sessions.InvalidClosure.selector);
        calendar.addClosure(nowTs - 1, nowTs + 1 days);

        // Rejected calendar changes leave the stale mark unavailable.
        vm.expectRevert(Mark.StaleFeed.selector);
        mark.latestMark();
    }
}
