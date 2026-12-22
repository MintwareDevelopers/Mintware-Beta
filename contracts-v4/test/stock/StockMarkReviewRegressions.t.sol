// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import { StockFixture, StockFeed, Mark, Sessions } from "./StockFixtures.sol";

contract StockMarkReviewRegressionsTest is StockFixture {
    function test_localAutoSwitchNeedsPostWindowAndSettledAcknowledgment() public {
        Mark.Config memory c = _config();
        c.corporateActionPostWindow = 30 minutes;
        Mark guarded = new Mark(address(this), address(stock), address(quote), calendar, c);
        uint256 at = vm.getBlockTimestamp() + 2 hours;
        stock.stage(4e18, at);
        assertTrue(guarded.corporateActionPending());
        vm.warp(at);
        assertEq(stock.uiMultiplier(), 2e18);
        vm.warp(at + 1);
        assertEq(stock.uiMultiplier(), stock.newUIMultiplier());
        assertTrue(guarded.corporateActionPending());
        feed.set(100e8, at + 1);
        vm.expectRevert(Mark.CorporateActionPending.selector);
        guarded.acknowledgeCorporateAction();
        vm.warp(at + 1 hours + 1);
        // Out of the post window, but the observation is not after the settle boundary.
        feed.set(100e8, at + 1 hours);
        vm.expectRevert(Mark.CorporateActionPending.selector);
        guarded.acknowledgeCorporateAction();
        feed.set(100e8, vm.getBlockTimestamp());
        assertTrue(guarded.corporateActionPending());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        guarded.latestMark();
        guarded.acknowledgeCorporateAction();
        assertFalse(guarded.corporateActionPending());
        assertEq(guarded.lastMultiplier(), 4e18);
        (uint256 price,) = guarded.latestMark();
        assertEq(price, 100e18);
    }

    function testFuzz_actionPostWindowIsInclusive(uint32 offset_) public {
        uint256 at = vm.getBlockTimestamp() + 2 hours;
        stock.stage(4e18, at);
        uint256 offset = bound(offset_, 0, 1 days);
        vm.warp(at + offset);
        feed.set(100e8, vm.getBlockTimestamp());
        assertTrue(mark.corporateActionPending());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        mark.acknowledgeCorporateAction();
    }

    function test_unannouncedChangeStartsObservedWindowAndCannotRestartIt() public {
        stock.stage(4e18, 0);
        stock.applyAction();
        assertTrue(mark.corporateActionPending());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        mark.acknowledgeCorporateAction();
        mark.observeCorporateAction();
        uint256 seen = mark.observedChangeAt();
        vm.warp(seen + 12 hours);
        mark.observeCorporateAction();
        assertEq(mark.observedChangeAt(), seen);
        feed.set(100e8, vm.getBlockTimestamp());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        mark.acknowledgeCorporateAction();
        vm.warp(seen + 1 days + 1);
        feed.set(100e8, vm.getBlockTimestamp());
        mark.acknowledgeCorporateAction();
        assertFalse(mark.corporateActionPending());
        assertEq(mark.lastMultiplier(), 4e18);
    }

    function test_observedActionStaysLatchedWhenMultiplierReturnsToOriginal() public {
        stock.stage(4e18, 0);
        stock.applyAction();
        mark.observeCorporateAction();
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        stock.stage(2e18, 0);
        stock.applyAction();
        assertTrue(mark.corporateActionPending());
        feed.set(100e8, vm.getBlockTimestamp());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        mark.acknowledgeCorporateAction();
        mark.observeCorporateAction();
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        feed.set(100e8, vm.getBlockTimestamp());
        assertTrue(mark.corporateActionPending());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        mark.latestMark();
        mark.acknowledgeCorporateAction();
        assertFalse(mark.corporateActionPending());
    }

    function test_acknowledgedUnannouncedActionRetainsFeedSettleBoundary() public {
        Mark.Config memory c = _config();
        c.corporateActionPostWindow = 0;
        Mark guarded = new Mark(address(this), address(stock), address(quote), calendar, c);
        stock.stage(4e18, 0);
        stock.applyAction();
        guarded.observeCorporateAction();
        uint256 seen = guarded.observedChangeAt();
        vm.warp(seen + 1 hours + 1);
        feed.set(100e8, vm.getBlockTimestamp());
        vm.prank(makeAddr("action observer"));
        guarded.acknowledgeCorporateAction();
        assertEq(guarded.acknowledgedActionAt(), seen);
        assertEq(guarded.observedMultiplier(), 0);
        assertFalse(guarded.corporateActionPending());
        // Still-fresh data at the settle boundary cannot become usable after acknowledgment.
        feed.set(100e8, seen + 1 hours);
        assertTrue(guarded.corporateActionPending());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        guarded.latestMark();
        feed.set(100e8, vm.getBlockTimestamp());
        guarded.latestMark();
    }

    function test_requiredProbeFailureIsExplicitAfterAdmission() public {
        bytes4 selector = bytes4(keccak256("uiMultiplier()"));
        vm.mockCallRevert(address(stock), abi.encodeWithSelector(selector), "");
        vm.expectRevert(abi.encodeWithSelector(Mark.RequiredProbeFailed.selector, selector));
        mark.latestMark();
        vm.expectRevert(abi.encodeWithSelector(Mark.RequiredProbeFailed.selector, selector));
        mark.acknowledgeCorporateAction();
    }

    function test_requiredProbeFailureAtAdmissionAndStickyDiscovery() public {
        Mark.Config memory c = _config();
        c.requiredProbes = 0;
        Mark detected = new Mark(address(this), address(stock), address(quote), calendar, c);
        assertEq(detected.requiredProbes(), 31);
        bytes4 selector = bytes4(keccak256("effectiveAt()"));
        vm.mockCall(address(stock), abi.encodeWithSelector(selector), hex"01");
        vm.expectRevert(abi.encodeWithSelector(Mark.RequiredProbeFailed.selector, selector));
        detected.corporateActionPending();
        vm.expectRevert(abi.encodeWithSelector(Mark.RequiredProbeFailed.selector, selector));
        new Mark(address(this), address(stock), address(quote), calendar, _config());
    }

    function test_heavierMultiplierProbeFitsRaisedBudget() public {
        HeavyProbeToken heavy = new HeavyProbeToken();
        Mark.Config memory c = _config();
        c.requiredProbes = 28;
        Mark compatible = new Mark(address(this), address(heavy), address(quote), calendar, c);
        (uint256 price,) = compatible.latestMark();
        assertEq(price, 100e18);
        heavy.setWork(110_000);
        vm.expectRevert(
            abi.encodeWithSelector(
                Mark.RequiredProbeFailed.selector, bytes4(keccak256("uiMultiplier()"))
            )
        );
        compatible.latestMark();
    }

    function testFuzz_closureRequiresFullNotice(uint32 notice_) public {
        uint256 notice = bound(notice_, 0, 3 days);
        uint64 start = uint64(vm.getBlockTimestamp() + notice);
        if (notice < 48 hours) vm.expectRevert(Sessions.InvalidClosure.selector);
        calendar.addClosure(start, start + 1 days);
    }

    function test_scheduleAndClosureRemovalExpireAndCanBeReproposed() public {
        uint64 start = uint64(vm.getBlockTimestamp() + 48 hours);
        calendar.addClosure(start, start + 1 days);
        calendar.proposeRemoveClosure(0);
        calendar.proposeSchedule(_windows(), _transitions());
        vm.warp(vm.getBlockTimestamp() + 9 days + 1);
        vm.expectRevert(Sessions.ProposalExpired.selector);
        calendar.removeClosure(0);
        vm.expectRevert(Sessions.ProposalExpired.selector);
        calendar.applySchedule(_windows(), _transitions());
        calendar.proposeRemoveClosure(0);
        calendar.proposeSchedule(_windows(), _transitions());
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        calendar.removeClosure(0);
        calendar.applySchedule(_windows(), _transitions());
    }

    function test_proposalsApplyAtExpiryBoundary() public {
        uint64 start = uint64(vm.getBlockTimestamp() + 48 hours);
        calendar.addClosure(start, start + 1 days);
        calendar.proposeRemoveClosure(0);
        calendar.proposeSchedule(_windows(), _transitions());
        mark.proposeDropProbes(1);
        vm.warp(vm.getBlockTimestamp() + 9 days);
        calendar.removeClosure(0);
        calendar.applySchedule(_windows(), _transitions());
        feed.set(100e8, vm.getBlockTimestamp());
        mark.applyDropProbes();
    }

    function testFuzz_quietWeekendStockWithLiveQuote(uint32 rawQuote_) public {
        StockFeed q = new StockFeed();
        Mark.Config memory c = _config();
        c.fixedQuote = false;
        c.quoteFeed = address(q);
        vm.warp(MON + 5 days + 1 hours);
        feed.set(100e8, vm.getBlockTimestamp());
        q.set(1e8, vm.getBlockTimestamp());
        Mark ratio = new Mark(address(this), address(stock), address(quote), calendar, c);
        vm.warp(vm.getBlockTimestamp() + 12 hours);
        uint256 rawQuote = bound(rawQuote_, 0.999e8, 1.001e8);
        q.set(int256(rawQuote), vm.getBlockTimestamp());
        (uint256 price, uint64 time) = ratio.latestMark();
        assertEq(price, uint256(100e18) * 1e18 / (rawQuote * 1e10));
        assertEq(time, MON + 5 days + 1 hours);
    }
}

contract HeavyProbeToken {
    uint256 public work = 30_000;
    uint256 public newUIMultiplier = 2e18;
    uint256 public effectiveAt;

    function setWork(uint256 value) external {
        work = value;
    }

    function uiMultiplier() external view returns (uint256) {
        uint256 initial = gasleft();
        uint256 budget = work;
        while (initial - gasleft() < budget) { }
        return 2e18;
    }
}
