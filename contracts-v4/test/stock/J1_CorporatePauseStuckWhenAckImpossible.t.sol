// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockLiquidHookTest, Hook } from "./StockLiquidHook.t.sol";
import { Mark, StockFeed } from "./StockFixtures.sol";
import { SwapParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// J1 regression: swap availability has a deadline even when deposit acknowledgment is impossible.
contract J1_CorporatePauseStuckWhenAckImpossible is StockLiquidHookTest {
    function _assertFallbackAndDepositRefusal() internal {
        assertEq(_fee(true), 50000);
        assertEq(_fee(false), 50000);
        // The hook uses the same rule for a keeper/engine sender.
        vm.prank(address(manager));
        (,, uint24 f) = hook.beforeSwap(address(0xBEEF), key, SwapParams(true, -1, 0), "");
        assertEq(f & 0x3fffff, 50000);
        vm.expectRevert();
        mark.latestMark();
    }

    function test_swapsResumeWithFallbackFeeWhenFeedDiesAfterAction() public {
        uint256 effective = vm.getBlockTimestamp() + 2 days;
        stock.stage(4e18, effective);
        feed.set(1e8, effective - 1 days - 1);
        vm.warp(effective + 30 days);
        vm.expectRevert(Mark.StaleFeed.selector);
        mark.acknowledgeCorporateAction();
        assertTrue(mark.corporateActionPending(), "deposit gate remains latched");
        _assertFallbackAndDepositRefusal();
    }

    function test_outOfBoundsPriceCannotProlongSwapPause() public {
        uint256 effective = vm.getBlockTimestamp() + 2 days;
        stock.stage(4e18, effective);
        vm.warp(effective + 25 hours);
        feed.set(10001e8, vm.getBlockTimestamp());
        vm.expectRevert(Mark.InvalidFeed.selector);
        mark.acknowledgeCorporateAction();
        _assertFallbackAndDepositRefusal();
    }

    function test_retiredFeedAndBrokenProbeCannotProlongSwapPause() public {
        uint256 effective = vm.getBlockTimestamp() + 2 days;
        stock.stage(4e18, effective);
        vm.warp(effective + 25 hours);
        vm.mockCallRevert(address(feed), abi.encodeWithSignature("latestRoundData()"), hex"01");
        vm.expectRevert();
        mark.acknowledgeCorporateAction();
        _assertFallbackAndDepositRefusal();
        vm.mockCallRevert(address(stock), abi.encodeWithSignature("uiMultiplier()"), hex"01");
        vm.expectRevert();
        mark.acknowledgeCorporateAction();
        _assertFallbackAndDepositRefusal();
    }

    function test_sequencerFailureCannotProlongSwapPause() public {
        StockFeed seq = new StockFeed();
        seq.set(0, vm.getBlockTimestamp());
        Mark.Config memory c = _config();
        c.sequencerFeed = address(seq);
        c.sequencerGracePeriod = 1 hours;
        mark = new Mark(address(this), address(stock), address(quote), calendar, c);
        hook = _deploy(mark);
        _initialize();
        uint256 effective = vm.getBlockTimestamp() + 2 days;
        stock.stage(4e18, effective);
        vm.warp(effective + 25 hours);
        seq.set(1, vm.getBlockTimestamp());
        vm.expectRevert(Mark.SequencerUnavailable.selector);
        mark.acknowledgeCorporateAction();
        _assertFallbackAndDepositRefusal();
    }

    function testFuzz_announcedActionHasExactSwapWindow(
        uint32 lead_, uint32 pre_, uint32 post_, uint32 settle_, uint32 inside_, uint32 after_
    ) public {
        Mark.Config memory c = _config();
        c.corporateActionWindow = uint32(bound(pre_, 0, 7 days));
        c.corporateActionPostWindow = uint32(bound(post_, 0, 7 days));
        c.corporateActionSettleDelay = uint32(bound(settle_, 0, 7 days));
        mark = new Mark(address(this), address(stock), address(quote), calendar, c);
        hook = _deploy(mark);
        _initialize();
        uint256 effective = vm.getBlockTimestamp() + c.corporateActionWindow + bound(lead_, 1, 30 days);
        uint256 start = effective - c.corporateActionWindow;
        uint256 end = effective + c.corporateActionPostWindow + c.corporateActionSettleDelay;
        stock.stage(4e18, effective);
        vm.warp(start - 1);
        _fee(true);
        if (start < end) {
            vm.warp(start);
            vm.expectRevert(Hook.CorporateActionPending.selector);
            _fee(true);
            vm.warp(bound(inside_, start, end - 1));
            vm.expectRevert(Hook.CorporateActionPending.selector);
            _fee(false);
            vm.warp(end - 1);
            vm.expectRevert(Hook.CorporateActionPending.selector);
            _fee(true);
        }
        vm.warp(end);
        assertEq(_fee(true), 50000);
        vm.warp(end + bound(after_, 1, 365 days));
        _assertFallbackAndDepositRefusal();
    }

    function testFuzz_unannouncedActionCannotRestartOrOutliveObservedWindow(uint32 inside_, uint32 after_) public {
        stock.stage(4e18, 0);
        stock.applyAction();
        assertEq(_fee(true), 50000); // No dated action until the permissionless observation.
        mark.observeCorporateAction();
        uint256 seen = mark.observedChangeAt();
        uint256 end = seen + 25 hours;
        vm.warp(seen + bound(inside_, 0, 25 hours - 1));
        mark.observeCorporateAction();
        assertEq(mark.observedChangeAt(), seen);
        assertEq(mark.swapPauseUntil(), end);
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(true);
        vm.warp(end);
        _assertFallbackAndDepositRefusal();
        vm.warp(end + bound(after_, 0, 365 days));
        mark.observeCorporateAction();
        assertEq(mark.swapPauseUntil(), end);
        _assertFallbackAndDepositRefusal();
    }

    function testFuzz_issuerFlagsExpireWithoutAcknowledgmentBeforeReobserveGrace(bool mainnet, uint32 inside_, uint32 after_) public {
        stock.setPaused(mainnet, !mainnet);
        uint256 seen = vm.getBlockTimestamp();
        vm.prank(address(0xCAFE));
        hook.observeIssuerPause();
        uint256 end = seen + hook.issuerPauseDuration();
        assertEq(end, seen + 25 hours);
        vm.warp(seen + bound(inside_, 0, 25 hours - 1));
        hook.observeIssuerPause();
        assertEq(hook.issuerPauseUntil(), end);
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(true);
        vm.warp(end);
        _assertFallbackAndDepositRefusal();
        vm.warp(end + bound(after_, 0, hook.issuerPauseReobserveGrace() - 1));
        _assertFallbackAndDepositRefusal();
        assertEq(hook.issuerPauseUntil(), end);
    }

    function test_firstSuccessfulSwapPersistsIssuerTimerAndFalseRearmsBeforeGrace() public {
        stock.setPaused(true, false);
        assertEq(_fee(true), 50000);
        uint256 end = hook.issuerPauseUntil();
        assertEq(end, vm.getBlockTimestamp() + 25 hours);
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(false);
        vm.warp(end);
        assertEq(_fee(false), 50000);
        // A failed status read must not erase the expired timer and re-pause on recovery.
        vm.mockCallRevert(address(mark), abi.encodeWithSignature("issuerPaused()"), hex"01");
        assertEq(_fee(true), 50000);
        vm.clearMockedCalls();
        assertEq(_fee(true), 50000);
        assertEq(hook.issuerPauseUntil(), end);
        stock.setPaused(false, false);
        hook.observeIssuerPause();
        assertEq(hook.issuerPauseUntil(), 0);
        stock.setPaused(false, true);
        hook.observeIssuerPause();
        assertEq(hook.issuerPauseUntil(), end + 25 hours);
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(true);
    }

    function test_zeroIssuerDurationImmediatelyUsesFallback() public {
        Mark.Config memory c = _config();
        c.corporateActionPostWindow = 0;
        c.corporateActionSettleDelay = 0;
        mark = new Mark(address(this), address(stock), address(quote), calendar, c);
        hook = _deploy(mark);
        _initialize();
        stock.setPaused(true, true);
        assertEq(_fee(true), 50000);
        assertEq(_fee(false), 50000);
    }
}
