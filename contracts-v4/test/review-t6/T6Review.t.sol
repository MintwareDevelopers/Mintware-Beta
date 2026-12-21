// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OwnedPoolEngineFixture} from "../rwa/OwnedPoolEngine.t.sol";
import {AppraisalFeed} from "../rwa/AppraisalSources.t.sol";
import {MintwareRwaAppraisalHook as Hook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";

/// T6b regressions for signed / oracle appraisal sources, in both quote orientations.
abstract contract T6Review is OwnedPoolEngineFixture {
    uint256 constant SIGNER = 0xA11CE;
    uint256 constant SIGNER2 = 0xB22CE;
    bytes32 constant REPORT = keccak256("appraiser report");
    uint256 constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function _rotate(Hook.PriceSource source, address provider) internal {
        hook.proposePriceSource(source, provider);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        hook.applyPriceSource();
    }
    function _sig(int24 tick, uint64 at, uint64 expiry, uint256 nonce, uint256 signer) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signer, hook.appraisalDigest(tick, at, REPORT, expiry, nonce));
        return abi.encodePacked(r, s, v);
    }
    function _price(int24 tick) internal view returns (uint256) {
        return (hook.priceAtTick(tick) + hook.priceAtTick(tick + 1)) / 2;
    }
    function _feed() internal returns (AppraisalFeed f) {
        f = new AppraisalFeed(address(property), address(usdc));
        f.set(_price(initialTick), uint64(vm.getBlockTimestamp()));
        _rotate(Hook.PriceSource.Oracle, address(f));
    }

    function _seedWithFees() internal {
        marketPolicy.configure(address(engine), 0, 1000, 0);
        marketPolicy.configure(address(engine), 1, uint160(alice), 0);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        marketPolicy.configure(address(engine), 0, 0, 1);
        marketPolicy.configure(address(engine), 1, 0, 1);
        _seed();
        _trade(bob, false, 100e6);
    }

    /// L1: a live move blocks new risk until the cache comes within one step, then converges.
    function test_regression_oracleWalksAndStaleCacheBlocksRisk() public {
        _seedWithFees();
        AppraisalFeed f = _feed();
        f.set(_price(initialTick), uint64(vm.getBlockTimestamp())); hook.refreshOracle();
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        uint64 at = uint64(vm.getBlockTimestamp());
        f.set(_price(initialTick + 2500), at);
        assertFalse(hook.isFresh());
        vm.expectRevert(_hookError(IHooks.beforeSwap.selector, abi.encodeWithSelector(Hook.AppraisalStale.selector)));
        _trade(bob, false, 100e6);
        vm.expectRevert(MintwareMarketEngineCore.ExitMarkUnavailable.selector); _deposit(alice, 1e18, 100e6);
        vm.expectRevert(MintwareMarketEngineCore.ExitMarkUnavailable.selector);
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
        // Valuation for an incomplete exit retains the original age/grace rules.
        assertTrue(hook.oracleReady());
        engine.harvest();
        assertGt(engine.feesOwed0() + engine.feesOwed1(), 0);
        engine.claimFees();
        hook.refreshOracle();
        assertEq(hook.appraisalTick(), initialTick + 1000);
        (uint256 mark,) = hook.latestMark();
        assertEq(mark, hook.priceAtTick(initialTick + 1000));
        assertFalse(hook.isFresh());
        vm.expectRevert(Hook.UpdateTooSoon.selector); hook.refreshOracle();
        vm.warp(vm.getBlockTimestamp() + 1 hours); hook.refreshOracle();
        assertEq(hook.appraisalTick(), initialTick + 2000);
        assertTrue(hook.isFresh());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.expectRevert(Hook.DailyDriftExceeded.selector); hook.refreshOracle();
        vm.warp(at + 1 days); hook.refreshOracle();
        assertEq(hook.appraisalTick(), initialTick + 2500);
        (mark,) = hook.latestMark(); assertEq(mark, _price(initialTick + 2500));
        assertEq(hook.observedAt(), at);
        assertEq(hook.validUntil(), at + 30 days);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
    }

    /// L2: any caller can checkpoint an authentic feed update.
    function test_regression_anyoneRefreshesOracle() public {
        AppraisalFeed f = _feed();
        f.set(_price(initialTick), uint64(vm.getBlockTimestamp()));
        vm.prank(bob); hook.refreshOracle();
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        f.set(_price(initialTick + 800), uint64(vm.getBlockTimestamp()));
        vm.prank(alice); hook.refreshOracle();
        assertEq(hook.appraisalTick(), initialTick + 800);
        (uint256 mark,) = hook.latestMark(); assertEq(mark, _price(initialTick + 800));
    }

    /// L3: reject inconsistent sources atomically; a consistent switch retains the old observation.
    function test_regression_sourceSwitchRetainsMarkAndRejectsFarFeed() public {
        _seedWithFees();
        AppraisalFeed f = new AppraisalFeed(address(property), address(usdc));
        hook.proposePriceSource(Hook.PriceSource.Oracle, address(f));
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        uint64 at = uint64(vm.getBlockTimestamp());
        hook.postAppraisal(initialTick, at, REPORT, at + 30 days, 77, "");
        (uint256 oldMark, uint64 oldAt) = hook.latestMark();
        uint256 epoch = hook.sourceEpoch();
        f.set(_price(initialTick + 1500), at);
        vm.expectRevert(Hook.StepTooLarge.selector); hook.applyPriceSource();
        assertEq(hook.sourceEpoch(), epoch);
        assertEq(hook.sourceProvider(), address(this));
        assertEq(hook.pendingSourceProvider(), address(f));
        f.set(_price(initialTick + 500), at);
        hook.applyPriceSource();
        assertTrue(hook.isFresh()); assertTrue(hook.oracleReady());
        (uint256 mark, uint64 observed) = hook.latestMark();
        assertEq(mark, oldMark); assertEq(observed, oldAt);
        assertEq(hook.validUntil(), at + 30 days);
        _trade(bob, false, 100e6);
        vm.expectRevert(Hook.UpdateTooSoon.selector); hook.refreshOracle();
        vm.warp(at + 1 hours); hook.refreshOracle();
        assertEq(hook.appraisalTick(), initialTick + 500);
        (mark,) = hook.latestMark(); assertEq(mark, _price(initialTick + 500));
        // A later feed divergence, pause and expiry cannot gate removal/collection/full delivery.
        f.set(_price(initialTick + 5000), uint64(vm.getBlockTimestamp()));
        assertFalse(hook.isFresh()); hook.pauseTrading();
        vm.warp(at + 38 days);
        engine.harvest();
        assertGt(engine.feesOwed0() + engine.feesOwed1(), 0);
        engine.claimFees();
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,) = engine.withdraw(shares, alice, 0, 0);
        assertEq(burned, shares);
    }

    function test_sourceAdmissionChecksRollingDriftWithoutResettingHistory() public {
        AppraisalFeed f = new AppraisalFeed(address(property), address(usdc));
        hook.proposePriceSource(Hook.PriceSource.Oracle, address(f));
        vm.warp(vm.getBlockTimestamp() + 47 hours);
        uint64 at = uint64(vm.getBlockTimestamp());
        hook.postAppraisal(initialTick + 1000, at, REPORT, at + 30 days, 1, "");
        vm.warp(at + 1 hours); at = uint64(vm.getBlockTimestamp());
        hook.postAppraisal(initialTick, at, REPORT, at + 30 days, 2, "");
        f.set(_price(initialTick + 1), at);
        vm.expectRevert(Hook.DailyDriftExceeded.selector); hook.applyPriceSource();
        f.set(_price(initialTick), at); hook.applyPriceSource();
        vm.warp(at + 1 hours);
        f.set(_price(initialTick + 1), uint64(vm.getBlockTimestamp()));
        vm.expectRevert(Hook.DailyDriftExceeded.selector); hook.refreshOracle();
        assertEq(hook.appraisalTick(), initialTick);
    }

    function test_oracleOlderRoundCannotReplaceNewerCheckpoint() public {
        AppraisalFeed f = _feed();
        uint64 at = uint64(vm.getBlockTimestamp());
        f.set(_price(initialTick), at); hook.refreshOracle();
        vm.warp(at + 1 hours);
        f.set(_price(initialTick + 1500), at - 1);
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
        assertEq(hook.appraisalTick(), initialTick);
    }

    function test_liveStepBoundaryIsInclusiveInBothDirections() public {
        AppraisalFeed f = _feed();
        uint64 at = uint64(vm.getBlockTimestamp());
        f.set(_price(initialTick + 1000), at); assertTrue(hook.isFresh());
        f.set(_price(initialTick + 1001), at); assertFalse(hook.isFresh());
        f.set(_price(initialTick - 1000), at); assertTrue(hook.isFresh());
        f.set(_price(initialTick - 1001), at); assertFalse(hook.isFresh());
        f.set(type(uint256).max, at); assertFalse(hook.isFresh());
    }

    function test_invalidSourceApplyPreservesPendingProposalAndOldMark() public {
        AppraisalFeed f = new AppraisalFeed(address(property), address(usdc));
        hook.proposePriceSource(Hook.PriceSource.Oracle, address(f));
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        (uint256 oldMark, uint64 oldAt) = hook.latestMark();
        vm.expectRevert(Hook.InvalidObservation.selector); hook.applyPriceSource();
        assertEq(hook.sourceProvider(), address(this));
        assertEq(hook.pendingSourceProvider(), address(f));
        (uint256 mark, uint64 at) = hook.latestMark();
        assertEq(mark, oldMark); assertEq(at, oldAt);
    }

    function test_signedRotationKeepsOriginalExpiryUntilFirstCheckpoint() public {
        uint64 expiry = hook.validUntil();
        (uint256 price, uint64 at) = hook.latestMark();
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        (uint256 retained, uint64 retainedAt) = hook.latestMark();
        assertEq(retained, price); assertEq(retainedAt, at);
        assertEq(hook.validUntil(), expiry);
        vm.warp(expiry + 1); assertFalse(hook.isFresh());
        at = uint64(vm.getBlockTimestamp());
        bytes memory signature = _sig(initialTick, at, at + 30 days, 1, SIGNER);
        vm.prank(bob); hook.postAppraisal(initialTick, at, REPORT, at + 30 days, 1, signature);
        assertTrue(hook.isFresh());
    }

    /// With daily spacing drift never binds; exactly ceil(distance / step) checkpoints suffice.
    /// Repeat one feed round throughout, proving expiry is not renewed by intermediate steps.
    function testFuzz_clampedWalkConverges(uint24 rawDistance, bool up, uint24 rawStep) public {
        uint24 step = uint24(bound(rawStep, 100, 1000));
        Hook.Config memory c = Hook.Config(500, 1500, step, 1 hours, 30 days, 3000, 10000, 2000, 7 days);
        hook.proposeConfig(c);
        vm.warp(vm.getBlockTimestamp() + 48 hours); hook.confirmConfig();
        AppraisalFeed f = _feed();
        uint256 distance = bound(rawDistance, 1, uint256(step) * 20);
        int24 target = initialTick + (up ? int24(int256(distance)) : -int24(int256(distance)));
        uint64 at = uint64(vm.getBlockTimestamp());
        f.set(_price(target), at);
        uint256 count = (distance + step - 1) / step;
        for (uint256 i; i < count; ++i) {
            if (i > 0) vm.warp(vm.getBlockTimestamp() + 1 days);
            int24 beforeTick = hook.appraisalTick();
            uint256 move = distance > step ? step : distance;
            vm.prank(bob); hook.refreshOracle();
            assertEq(hook.appraisalTick(), beforeTick + (up ? int24(int256(move)) : -int24(int256(move))));
            assertLe(move, step); assertLe(move, 2000);
            distance -= move;
            assertEq(hook.isFresh(), distance <= step);
            assertEq(hook.validUntil(), at + 30 days);
            (uint256 price,) = hook.latestMark();
            assertEq(price, distance == 0 ? _price(target) : hook.priceAtTick(hook.appraisalTick()));
        }
        assertEq(hook.appraisalTick(), target);
    }

    // ── held up ──────────────────────────────────────────────────────────────────────

    function test_H_high_s_malleable_signature_rejected() public {
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        uint64 at = uint64(vm.getBlockTimestamp());
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER, hook.appraisalDigest(initialTick, at, REPORT, at + 30 days, 1));
        bytes memory mall = abi.encodePacked(r, bytes32(N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(Hook.InvalidSignature.selector);
        hook.postAppraisal(initialTick, at, REPORT, at + 30 days, 1, mall);
        hook.postAppraisal(initialTick, at, REPORT, at + 30 days, 1, abi.encodePacked(r, s, v));
    }

    function test_H_older_signed_appraisal_cannot_follow_newer() public {
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        uint64 t1 = uint64(vm.getBlockTimestamp());
        bytes memory s1 = _sig(initialTick + 100, t1, t1 + 30 days, 1, SIGNER);
        vm.warp(t1 + 1 hours);
        uint64 t2 = uint64(vm.getBlockTimestamp());
        bytes memory s2 = _sig(initialTick + 200, t2, t2 + 30 days, 2, SIGNER);
        hook.postAppraisal(initialTick + 200, t2, REPORT, t2 + 30 days, 2, s2);
        vm.warp(t2 + 2 hours);
        vm.expectRevert(Hook.InvalidObservation.selector);
        hook.postAppraisal(initialTick + 100, t1, REPORT, t1 + 30 days, 1, s1);
    }

    function test_H_unused_signature_from_old_epoch_dies_after_A_B_A_rotation() public {
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        uint64 at = uint64(vm.getBlockTimestamp() + 100 hours); // observation inside the later window
        bytes memory early = _sig(initialTick, at, at + 30 days, 9, SIGNER); // bound to the current epoch
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER2));
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        vm.warp(at);
        vm.expectRevert(Hook.InvalidSignature.selector);
        hook.postAppraisal(initialTick, at, REPORT, at + 30 days, 9, early);
    }

    function test_regression_anyoneRelaysValidSignature() public {
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        uint64 at = uint64(vm.getBlockTimestamp());
        bytes memory s = _sig(initialTick, at, at + 30 days, 1, SIGNER);
        vm.prank(bob);
        hook.postAppraisal(initialTick, at, REPORT, at + 30 days, 1, s);
        assertTrue(hook.isFresh());
        assertTrue(hook.usedNonces(hook.sourceEpoch(), 1));
    }

    function test_H_switch_does_not_bypass_step_or_drift_via_signed_path() public {
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        uint64 at = uint64(vm.getBlockTimestamp());
        bytes memory s = _sig(initialTick + 1001, at, at + 30 days, 1, SIGNER);
        vm.expectRevert(Hook.StepTooLarge.selector);
        hook.postAppraisal(initialTick + 1001, at, REPORT, at + 30 days, 1, s);
    }

    function test_H_oracle_zero_future_and_stale_rejected() public {
        AppraisalFeed f = _feed();
        f.set(0, uint64(vm.getBlockTimestamp()));
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
        f.set(_price(initialTick), uint64(vm.getBlockTimestamp() + 1));
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
        f.set(_price(initialTick), uint64(1));
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
        f.set(type(uint256).max, uint64(vm.getBlockTimestamp()));
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
    }
}

contract T6ReviewAssetFirst is T6Review {
    function propertyFirst() internal pure override returns (bool) { return true; }
}

contract T6ReviewQuoteFirst is T6Review {
    function propertyFirst() internal pure override returns (bool) { return false; }
}
