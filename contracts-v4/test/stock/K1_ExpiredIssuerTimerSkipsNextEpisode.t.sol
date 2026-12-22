// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockLiquidHookTest, Hook } from "./StockLiquidHook.t.sol";
import { Mark } from "./StockFixtures.sol";

/// K1 regression: a missed down/up transition may start one bounded window after expiry plus grace.
/// Without an observed false read, even a permanently raised flag gets at most two windows.
contract K1_ExpiredIssuerTimerSkipsNextEpisode is StockLiquidHookTest {
    function test_secondIssuerPauseEpisodeIsEnforced() public {
        stock.setPaused(true, false);
        hook.observeIssuerPause(); // starts episode 1 timer
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(true);
        vm.warp(vm.getBlockTimestamp() + hook.issuerPauseDuration() + 1); // episode 1 expires
        _fee(true); // max-fee fallback, as designed

        stock.setPaused(false, false); // flag drops; nobody swaps or observes
        vm.warp(vm.getBlockTimestamp() + 1 days);
        stock.setPaused(true, false); // new, unrelated episode
        hook.observeIssuerPause();
        assertEq(hook.issuerPauseUntil(), vm.getBlockTimestamp() + hook.issuerPauseDuration());
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(true);
    }

    function test_graceBoundaryAndFirstSwapPersistOneRestart() public {
        stock.setPaused(true, false);
        hook.observeIssuerPause();
        uint256 end = hook.issuerPauseUntil();
        uint256 restart = end + hook.issuerPauseReobserveGrace();
        assertEq(hook.issuerPauseReobserveGrace(), 1 days);
        vm.warp(end);
        assertEq(_fee(true), 50000);
        vm.warp(restart - 1);
        assertFalse(hook.observeIssuerPause());
        assertEq(_fee(false), 50000);
        assertEq(hook.issuerPauseUntil(), end);
        vm.warp(restart);
        assertEq(_fee(true), 50000); // First swap persists the restart, as for the first episode.
        uint256 secondEnd = restart + hook.issuerPauseDuration();
        assertEq(hook.issuerPauseUntil(), secondEnd);
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(false);
        vm.warp(secondEnd);
        assertEq(_fee(true), 50000);
        vm.warp(secondEnd + hook.issuerPauseReobserveGrace());
        assertFalse(hook.observeIssuerPause());
        assertEq(_fee(false), 50000);
        assertEq(hook.issuerPauseUntil(), secondEnd);
    }

    function test_falseObservationRearmsBothWindowsButFailuresDoNot() public {
        stock.setPaused(true, true);
        hook.observeIssuerPause();
        vm.warp(hook.issuerPauseUntil() + hook.issuerPauseReobserveGrace());
        hook.observeIssuerPause();
        uint256 end = hook.issuerPauseUntil();
        vm.warp(end + hook.issuerPauseReobserveGrace());
        vm.mockCallRevert(address(mark), abi.encodeWithSignature("issuerPaused()"), hex"01");
        assertFalse(hook.observeIssuerPause());
        vm.mockCall(address(mark), abi.encodeWithSignature("issuerPaused()"), abi.encode(uint256(2)));
        assertFalse(hook.observeIssuerPause());
        vm.clearMockedCalls();
        stock.setPaused(false, true); // One flag down is not an observed combined false.
        assertFalse(hook.observeIssuerPause());
        assertEq(hook.issuerPauseUntil(), end);
        assertEq(_fee(true), 50000);

        stock.setPaused(false, false);
        assertFalse(hook.observeIssuerPause());
        assertEq(hook.issuerPauseUntil(), 0);
        stock.setPaused(false, true);
        hook.observeIssuerPause();
        uint256 freshEnd = vm.getBlockTimestamp() + hook.issuerPauseDuration();
        assertEq(hook.issuerPauseUntil(), freshEnd);
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(true);
        vm.warp(freshEnd + hook.issuerPauseReobserveGrace());
        hook.observeIssuerPause();
        assertEq(hook.issuerPauseUntil(), vm.getBlockTimestamp() + hook.issuerPauseDuration());
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(false);
    }

    function test_failedReadDoesNotConsumeEligibleRestart() public {
        stock.setPaused(true, false);
        hook.observeIssuerPause();
        uint256 end = hook.issuerPauseUntil();
        vm.warp(end + hook.issuerPauseReobserveGrace());
        vm.mockCallRevert(address(mark), abi.encodeWithSignature("issuerPaused()"), hex"01");
        assertFalse(hook.observeIssuerPause());
        assertEq(hook.issuerPauseUntil(), end);
        vm.clearMockedCalls();
        hook.observeIssuerPause();
        assertEq(hook.issuerPauseUntil(), vm.getBlockTimestamp() + hook.issuerPauseDuration());
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(true);
    }

    function test_zeroDurationNeverVetoesEvenAfterReobservation() public {
        Mark.Config memory c = _config();
        c.corporateActionPostWindow = 0;
        c.corporateActionSettleDelay = 0;
        mark = new Mark(address(this), address(stock), address(quote), calendar, c);
        hook = _deploy(mark);
        _initialize();
        assertEq(hook.issuerPauseReobserveGrace(), 1 hours);
        stock.setPaused(true, false);
        assertEq(_fee(true), 50000);
        vm.warp(hook.issuerPauseUntil() + 1 hours);
        assertEq(_fee(false), 50000);
        uint256 end = hook.issuerPauseUntil();
        vm.warp(end + 365 days);
        assertEq(_fee(true), 50000);
        assertEq(hook.issuerPauseUntil(), end);
    }

    function testFuzz_continuousFlagHasAtMostTwoCappedWindows(
        bool mainnet, uint32 post_, uint32 settle_, uint32 inside_, uint32 delay_, uint32 after_
    ) public {
        Mark.Config memory c = _config();
        c.corporateActionPostWindow = uint32(bound(post_, 0, 7 days));
        c.corporateActionSettleDelay = uint32(bound(settle_, 1, 7 days));
        mark = new Mark(address(this), address(stock), address(quote), calendar, c);
        hook = _deploy(mark);
        _initialize();
        uint256 duration = uint256(c.corporateActionPostWindow) + c.corporateActionSettleDelay;
        uint256 grace = c.corporateActionPostWindow < 1 hours ? 1 hours : c.corporateActionPostWindow;
        assertEq(hook.issuerPauseDuration(), duration);
        assertEq(hook.issuerPauseReobserveGrace(), grace);
        stock.setPaused(mainnet, !mainnet);
        for (uint256 episode; episode < 2; ++episode) {
            uint256 start = vm.getBlockTimestamp();
            assertFalse(hook.observeIssuerPause());
            uint256 end = start + duration;
            assertEq(hook.issuerPauseUntil(), end);
            vm.warp(start + bound(inside_, 0, duration - 1));
            assertTrue(hook.observeIssuerPause());
            assertEq(hook.issuerPauseUntil(), end);
            vm.expectRevert(Hook.CorporateActionPending.selector);
            _fee(true);
            vm.warp(end - 1);
            assertTrue(hook.observeIssuerPause());
            assertEq(hook.issuerPauseUntil(), end);
            vm.warp(end);
            assertEq(_fee(false), 50000);
            vm.warp(end + grace + bound(delay_, 0, 365 days));
        }
        uint256 finalEnd = hook.issuerPauseUntil();
        // Repeated, widely spaced observations cannot start a third window.
        for (uint256 i; i < 4; ++i) {
            assertFalse(hook.observeIssuerPause());
            assertEq(_fee(true), 50000);
            assertEq(_fee(false), 50000);
            assertEq(hook.issuerPauseUntil(), finalEnd);
            vm.warp(vm.getBlockTimestamp() + bound(after_, 1, 365 days));
        }
        vm.expectRevert();
        mark.latestMark(); // Deposit availability remains independent of the swap deadline.
    }

    function testFuzz_missedTransitionRestartsAfterGrace(bool mainnet, uint32 delay_) public {
        stock.setPaused(mainnet, !mainnet);
        hook.observeIssuerPause();
        uint256 end = hook.issuerPauseUntil();
        vm.warp(end);
        assertEq(_fee(true), 50000);
        stock.setPaused(false, false); // No observation during the down interval.
        vm.warp(end + hook.issuerPauseReobserveGrace() + bound(delay_, 0, 365 days));
        stock.setPaused(mainnet, !mainnet);
        assertFalse(hook.observeIssuerPause());
        uint256 secondEnd = vm.getBlockTimestamp() + hook.issuerPauseDuration();
        assertEq(hook.issuerPauseUntil(), secondEnd);
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(false);
        vm.warp(secondEnd);
        assertEq(_fee(true), 50000);
    }
}
