// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MarketEngineFixture} from "./MarketEngineCore.t.sol";
import {IPauseDurationModule} from "../../src/lib/MWGuardianPausable.sol";
import {MWPauseDuration} from "../../src/lib/MWPauseDuration.sol";
import {MWGuardianPausable} from "../../src/lib/MWGuardianPausable.sol";

contract MarketEngineGovernanceTest is MarketEngineFixture {
    function _pauseEta() internal view returns (uint256 eta) {
        (, eta) = engine.pendingMaxPauseDuration();
    }

    function test_pauseModuleEntryIsNotRoutedByFallback() public {
        // Only the guarded base can supply a storage slot to the lifecycle module.
        vm.expectRevert();
        IPauseDurationModule(address(engine)).configurePauseDuration(0, 0, 0);
        assertEq(engine.owner(), address(this));
        assertEq(engine.maxPauseDuration(), 30 days);
    }

    function test_twoStepOwnership_andRenounceDisabled() public {
        engine.transferOwnership(alice);
        assertEq(engine.owner(), address(this));
        assertEq(engine.pendingOwner(), alice);
        vm.prank(alice); vm.expectRevert(); engine.setGuardian(alice);
        vm.prank(bob); vm.expectRevert(); engine.acceptOwnership();
        engine.transferOwnership(address(0));
        vm.prank(alice); vm.expectRevert(); engine.acceptOwnership();
        engine.transferOwnership(alice);
        vm.prank(alice); engine.acceptOwnership();
        assertEq(engine.owner(), alice);
        assertEq(engine.pendingOwner(), address(0));
        vm.expectRevert(); engine.setGuardian(bob);
        vm.prank(alice); vm.expectRevert(MWGuardianPausable.RenounceDisabled.selector); engine.renounceOwnership();
    }

    function test_pauseDuration_delayBoundary_disable_cancel_andInstantTighten() public {
        assertEq(engine.maxPauseDuration(), 30 days);
        engine.setMaxPauseDuration(60 days);
        assertEq(engine.maxPauseDuration(), 30 days);
        uint256 eta = _pauseEta();
        vm.warp(eta - 1);
        vm.expectRevert(MWPauseDuration.PauseDurationNotReady.selector); engine.applyMaxPauseDuration();
        vm.warp(eta); engine.applyMaxPauseDuration();
        assertEq(engine.maxPauseDuration(), 60 days);
        vm.expectRevert(MWPauseDuration.PauseDurationNotReady.selector); engine.applyMaxPauseDuration();
        engine.setMaxPauseDuration(0);
        assertEq(engine.maxPauseDuration(), 60 days);
        vm.expectRevert(MWPauseDuration.PauseDurationNotReady.selector); engine.applyMaxPauseDuration();
        engine.cancelMaxPauseDuration();
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        vm.expectRevert(MWPauseDuration.PauseDurationNotReady.selector); engine.applyMaxPauseDuration();
        engine.setMaxPauseDuration(0);
        engine.setMaxPauseDuration(1 days);
        assertEq(engine.maxPauseDuration(), 1 days);
        assertEq(_pauseEta(), 0);
        engine.setMaxPauseDuration(0);
        vm.warp(vm.getBlockTimestamp() + 48 hours); engine.applyMaxPauseDuration();
        assertEq(engine.maxPauseDuration(), 0);
        engine.pause();
        vm.expectRevert(MWGuardianPausable.AutoHealDisabled.selector); engine.unpauseAfterTimeout();
        engine.setMaxPauseDuration(1 days);
        assertEq(engine.maxPauseDuration(), 1 days);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(bob); engine.unpauseAfterTimeout();
        assertFalse(engine.paused());
    }

    function test_replacementRestartsDelay_andOnlyOwnerControlsProposal() public {
        engine.setMaxPauseDuration(40 days);
        vm.warp(vm.getBlockTimestamp() + 47 hours);
        engine.setMaxPauseDuration(50 days);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.expectRevert(MWPauseDuration.PauseDurationNotReady.selector); engine.applyMaxPauseDuration();
        vm.prank(alice); vm.expectRevert(); engine.setMaxPauseDuration(0);
        vm.prank(alice); vm.expectRevert(); engine.applyMaxPauseDuration();
        vm.prank(alice); vm.expectRevert(); engine.cancelMaxPauseDuration();
    }

    function testFuzz_fullExitWhilePausedWithAutoHealDisabledAndStaleMark(uint96 raw) public {
        uint256 amount = bound(raw, 1e18, 100_000e18);
        uint256 shares = _deposit(alice, amount, amount);
        engine.setMaxPauseDuration(0);
        vm.warp(vm.getBlockTimestamp() + 48 hours); engine.applyMaxPauseDuration();
        engine.pause();
        // The mark is now stale. Full exits still return each underlying leg.
        uint256 before0 = token0.balanceOf(alice);
        uint256 before1 = token1.balanceOf(alice);
        vm.prank(alice); (uint256 burned, uint256 a0, uint256 a1) = engine.withdraw(shares, alice, 0, 0);
        assertEq(burned, shares);
        assertEq(engine.balanceOf(alice), 0);
        assertEq(token0.balanceOf(alice) - before0, a0);
        assertEq(token1.balanceOf(alice) - before1, a1);
        assertApproxEqAbs(a0, amount, 1);
        assertApproxEqAbs(a1, amount, 1);
    }

    function testFuzz_pauseDurationDirection(uint32 currentRaw, uint32 nextRaw) public {
        uint256 current = currentRaw;
        uint256 next = nextRaw;
        engine.setMaxPauseDuration(current);
        if (_pauseEta() != 0) {
            vm.warp(_pauseEta()); engine.applyMaxPauseDuration();
        }
        engine.setMaxPauseDuration(next);
        // Compare effective interruption windows; zero represents an unbounded pause.
        uint256 currentWindow = current == 0 ? type(uint256).max : current;
        uint256 nextWindow = next == 0 ? type(uint256).max : next;
        bool delayed = nextWindow > currentWindow;
        assertEq(engine.maxPauseDuration(), delayed ? current : next);
        assertEq(_pauseEta(), delayed ? vm.getBlockTimestamp() + 48 hours : 0);
    }
}
