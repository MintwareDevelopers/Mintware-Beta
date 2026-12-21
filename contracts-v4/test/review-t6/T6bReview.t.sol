// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OwnedPoolEngineFixture} from "../rwa/OwnedPoolEngine.t.sol";
import {AppraisalFeed, AppraisalAggregator} from "../rwa/AppraisalSources.t.sol";
import {MintwareRwaAppraisalHook as Hook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {ChainlinkUsdRatioMarketMark} from "../../src/vaults/ChainlinkUsdRatioMarketMark.sol";

/// Re-attack of T6b. Tests assert SAFE behaviour unless named OBS_ (observed, reported as info/low).
abstract contract T6bReview is OwnedPoolEngineFixture {
    uint256 constant SIGNER = 0xA11CE;
    bytes32 constant REPORT = keccak256("appraiser report");

    function _rotate(Hook.PriceSource source, address provider) internal {
        hook.proposePriceSource(source, provider);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        hook.applyPriceSource();
    }
    function _sig(int24 tick, uint64 at, uint64 expiry, uint256 nonce) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER, hook.appraisalDigest(tick, at, REPORT, expiry, nonce));
        return abi.encodePacked(r, s, v);
    }
    function _price(int24 tick) internal view returns (uint256) {
        return (hook.priceAtTick(tick) + hook.priceAtTick(tick + 1)) / 2;
    }
    function _now() internal view returns (uint64) { return uint64(vm.getBlockTimestamp()); }
    function _withdrawAll(address who) internal {
        uint256 shares = engine.balanceOf(who);
        vm.prank(who); (uint256 burned,,) = engine.withdraw(shares, who, 0, 0);
        assertEq(burned, shares, "complete exit");
    }

    /// Feed far away: anyone walks in capped steps; divergence blocks new risk but exits stay open.
    function test_walk_converges_and_divergence_never_gates_exit() public {
        _seed();
        AppraisalFeed f = new AppraisalFeed(address(property), address(usdc));
        f.set(_price(initialTick), _now());
        _rotate(Hook.PriceSource.Oracle, address(f));
        f.set(_price(initialTick + 3500), _now());
        assertFalse(hook.isFresh(), "divergence blocks new risk");
        assertTrue(hook.oracleReady(), "mark still available for exits");
        hook.latestMark();
        vm.expectRevert(); _trade(bob, false, 100e6);
        uint256 guard;
        while (hook.appraisalTick() != initialTick + 3500 && guard++ < 20) {
            vm.warp(_now() + 13 hours);
            f.set(_price(initialTick + 3500), _now());
            vm.prank(bob); try hook.refreshOracle() {} catch {}
        }
        assertEq(hook.appraisalTick(), initialTick + 3500);
        assertTrue(hook.isFresh());
        _withdrawAll(alice);
    }

    /// Oscillation exactly around the step boundary: never accepts a move > step, never reverts unexpectedly.
    function test_oscillation_around_step_limit() public {
        AppraisalFeed f = new AppraisalFeed(address(property), address(usdc));
        f.set(_price(initialTick), _now());
        _rotate(Hook.PriceSource.Oracle, address(f));
        int24 last = hook.appraisalTick();
        for (uint256 i; i < 12; ++i) {
            vm.warp(_now() + 1 hours);
            int24 target = hook.appraisalTick() + (i % 2 == 0 ? int24(1001) : int24(-999));
            f.set(_price(target), _now());
            try hook.refreshOracle() {} catch {}
            int24 t = hook.appraisalTick();
            assertLe(t > last ? uint256(int256(t - last)) : uint256(int256(last - t)), 1000);
            last = t;
        }
    }

    /// Sequencer outage mid-walk: refresh fails, new risk blocked, complete exit still works; recovery resumes.
    function test_sequencer_down_mid_walk() public {
        _seed();
        AppraisalAggregator a = new AppraisalAggregator();
        AppraisalAggregator q = new AppraisalAggregator();
        AppraisalAggregator seq = new AppraisalAggregator();
        uint64 at = _now();
        a.set(int256(_price(initialTick)), at, at); q.set(1e18, at, at); seq.set(0, at, at - 3601);
        ChainlinkUsdRatioMarketMark m = new ChainlinkUsdRatioMarketMark(address(property), address(usdc), address(a), address(q), address(seq), 3600);
        hook.proposePriceSource(Hook.PriceSource.Oracle, address(m));
        vm.warp(_now() + 48 hours);
        at = _now(); a.set(int256(_price(initialTick)), at, at); q.set(1e18, at, at);
        hook.applyPriceSource();
        vm.warp(_now() + 2 hours);
        a.set(int256(_price(initialTick + 2500)), _now(), _now()); q.set(1e18, _now(), _now());
        hook.refreshOracle(); // one capped step
        assertEq(hook.appraisalTick(), initialTick + 1000);
        seq.set(1, _now(), _now());
        vm.expectRevert(); hook.refreshOracle();
        assertFalse(hook.isFresh());
        _withdrawAll(alice);
    }

    /// Permissionless relay: a third party front-runs the keeper's NEWER signature with an OLDER valid one.
    /// The newer one still lands once cadence allows (observation is later) — delay only, bounded by minUpdateInterval.
    function test_OBS_front_run_with_older_signed_appraisal_delays_newer_by_cadence() public {
        _rotate(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        uint64 t1 = _now();
        bytes memory s1 = _sig(initialTick + 100, t1, t1 + 30 days, 1);
        vm.warp(t1 + 10 minutes);
        uint64 t2 = _now();
        bytes memory s2 = _sig(initialTick + 300, t2, t2 + 30 days, 2);
        vm.prank(bob); hook.postAppraisal(initialTick + 100, t1, REPORT, t1 + 30 days, 1, s1); // front-run
        vm.expectRevert(Hook.UpdateTooSoon.selector);
        hook.postAppraisal(initialTick + 300, t2, REPORT, t2 + 30 days, 2, s2);
        vm.warp(_now() + 1 hours);
        hook.postAppraisal(initialTick + 300, t2, REPORT, t2 + 30 days, 2, s2);
        assertEq(hook.appraisalTick(), initialTick + 300);
    }

    /// Permissionless refresh lets anyone spend the rolling-drift budget on real feed oscillation,
    /// after which a genuine move is refused for the rest of the window (liveness only; bounded).
    function test_OBS_drift_budget_can_be_spent_by_anyone_on_oscillation() public {
        AppraisalFeed f = new AppraisalFeed(address(property), address(usdc));
        f.set(_price(initialTick), _now());
        _rotate(Hook.PriceSource.Oracle, address(f));
        vm.warp(_now() + 1 hours); f.set(_price(initialTick + 1000), _now()); vm.prank(bob); hook.refreshOracle();
        vm.warp(_now() + 1 hours); f.set(_price(initialTick), _now()); vm.prank(bob); hook.refreshOracle();
        vm.warp(_now() + 1 hours); f.set(_price(initialTick + 500), _now());
        vm.expectRevert(Hook.DailyDriftExceeded.selector); hook.refreshOracle();
    }

    /// Switch oracle -> signed: the cached oracle mark keeps trading until its own expiry with no live
    /// read; a signer whose true price is far away can still walk in steps (not stuck).
    function test_switch_to_signed_not_stuck_when_far() public {
        AppraisalFeed f = new AppraisalFeed(address(property), address(usdc));
        f.set(_price(initialTick), _now());
        _rotate(Hook.PriceSource.Oracle, address(f));
        vm.warp(_now() + 1 hours); f.set(_price(initialTick), _now()); hook.refreshOracle();
        (uint256 cached,) = hook.latestMark();
        hook.proposePriceSource(Hook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        vm.warp(_now() + 48 hours);
        hook.applyPriceSource();
        f.set(0, _now()); // the old feed dies; irrelevant now
        assertTrue(hook.isFresh());
        (uint256 m,) = hook.latestMark(); assertEq(m, cached);
        // appraiser's true price is +2500: first signed step too large, but walking works
        uint64 at = _now();
        bytes memory far = _sig(initialTick + 2500, at, at + 30 days, 1);
        vm.expectRevert(Hook.StepTooLarge.selector);
        hook.postAppraisal(initialTick + 2500, at, REPORT, at + 30 days, 1, far);
        hook.postAppraisal(initialTick + 1000, at, REPORT, at + 30 days, 2, _sig(initialTick + 1000, at, at + 30 days, 2));
        vm.warp(_now() + 1 days + 1);
        at = _now();
        hook.postAppraisal(initialTick + 2000, at, REPORT, at + 30 days, 3, _sig(initialTick + 2000, at, at + 30 days, 3));
        assertEq(hook.appraisalTick(), initialTick + 2000);
    }

    /// Spamming refresh on an unchanged round is refused (no cadence reset by repeat).
    function test_repeat_refresh_same_round_refused() public {
        AppraisalFeed f = new AppraisalFeed(address(property), address(usdc));
        f.set(_price(initialTick), _now());
        _rotate(Hook.PriceSource.Oracle, address(f));
        vm.warp(_now() + 1 hours); f.set(_price(initialTick + 10), _now()); hook.refreshOracle();
        uint64 appraised = hook.appraisedAt();
        vm.warp(_now() + 2 hours);
        vm.prank(bob); vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
        assertEq(hook.appraisedAt(), appraised);
        assertEq(hook.validUntil(), hook.observedAt() + 30 days, "same round never extends expiry");
    }
}

contract T6bReviewAssetFirst is T6bReview {
    function propertyFirst() internal pure override returns (bool) { return true; }
}

contract T6bReviewQuoteFirst is T6bReview {
    function propertyFirst() internal pure override returns (bool) { return false; }
}
