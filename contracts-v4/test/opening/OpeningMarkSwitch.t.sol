// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OpeningFixture} from "./MarketOpening.t.sol";
import {EngineTestMark} from "../market-engine/MarketEngineTestMocks.sol";
import {MintwareOpeningHook} from "../../src/opening/MintwareOpeningHook.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MWBoundedMarkRead} from "../../src/lib/MWBoundedMarkRead.sol";
import {IMarketAssetMark} from "../../src/vaults/IMarketAssetMark.sol";
import {MWMarketValuation} from "../../src/lib/MWMarketValuation.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

abstract contract OpeningMarkSwitchTests is OpeningFixture {
    EngineTestMark mark;
    // Core issues shares from NAV in raw quote units. One floor of the non-quote contribution
    // and one floor of existing NAV can affect a round trip below one 6-decimal quote unit.
    // Keep the bound absolute (one micro-quote), independent of deposit/portfolio size.
    uint256 constant NAV_ROUNDING_WAD = 1e12;

    function _start() internal {
        _openWith(40_000e6, 20_000e6);
        mark = new EngineTestMark(address(tok), address(usdc));
        _refreshAtSpot();
    }

    function _refreshAtSpot() internal {
        (uint256 spot,) = hook.latestMark();
        mark.set(spot, uint64(block.timestamp));
    }

    function _queueAndWait() internal {
        hook.proposeExternalMark(mark);
        vm.warp(hook.externalMarkValidAfter());
        _refreshAtSpot();
    }

    function _assertPending() internal view {
        assertEq(address(hook.externalMark()), address(0));
        assertEq(address(hook.pendingExternalMark()), address(mark));
        assertGt(hook.externalMarkValidAfter(), 0);
    }

    function test_switch_only_after_open() public {
        EngineTestMark candidate = new EngineTestMark(address(tok), address(usdc));
        vm.expectRevert(MintwareOpeningHook.NotOpen.selector);
        hook.proposeExternalMark(candidate);
        _commit(); _setEngine();
        vm.expectRevert(MintwareOpeningHook.NotOpen.selector);
        hook.proposeExternalMark(candidate);
    }

    function test_only_opening_admin_proposes_applies_and_cancels() public {
        _start();
        vm.prank(alice);
        vm.expectRevert(MintwareOpeningHook.NotAdmin.selector);
        hook.proposeExternalMark(mark);
        _queueAndWait();
        vm.prank(alice);
        vm.expectRevert(MintwareOpeningHook.NotAdmin.selector);
        hook.applyExternalMark();
        vm.prank(alice);
        vm.expectRevert(MintwareOpeningHook.NotAdmin.selector);
        hook.cancelExternalMark();
        _assertPending();
        hook.applyExternalMark();
    }

    function test_no_early_apply_exact_deadline_succeeds() public {
        _start();
        uint64 eta = uint64(block.timestamp + 48 hours);
        vm.expectEmit(true, false, false, true, address(hook));
        emit MintwareOpeningHook.ExternalMarkProposed(address(mark), eta);
        hook.proposeExternalMark(mark);
        assertEq(hook.externalMarkValidAfter(), eta);
        vm.warp(eta - 1);
        vm.expectRevert(MintwareOpeningHook.ExternalMarkTooEarly.selector);
        hook.applyExternalMark();
        _assertPending();
        vm.warp(eta);
        _refreshAtSpot();
        vm.expectEmit(true, false, false, true, address(hook));
        emit MintwareOpeningHook.ExternalMarkApplied(address(mark));
        hook.applyExternalMark();
        assertEq(address(hook.externalMark()), address(mark));
        assertEq(address(hook.pendingExternalMark()), address(0));
        assertEq(hook.externalMarkValidAfter(), 0);
    }

    function test_cancel_and_reproposal_restart_full_delay() public {
        _start();
        _queueAndWait();
        vm.expectEmit(true, false, false, true, address(hook));
        emit MintwareOpeningHook.ExternalMarkCancelled(address(mark));
        hook.cancelExternalMark();
        assertEq(address(hook.pendingExternalMark()), address(0));
        assertEq(hook.externalMarkValidAfter(), 0);
        vm.expectRevert(MintwareOpeningHook.NoPendingExternalMark.selector);
        hook.applyExternalMark();
        hook.proposeExternalMark(mark);
        assertEq(hook.externalMarkValidAfter(), block.timestamp + 48 hours);
        vm.expectRevert(MintwareOpeningHook.ExternalMarkTooEarly.selector);
        hook.applyExternalMark();
    }

    function test_replacing_mature_proposal_restarts_delay() public {
        _start();
        _queueAndWait();
        EngineTestMark replacement = new EngineTestMark(address(tok), address(usdc));
        hook.proposeExternalMark(replacement);
        assertEq(address(hook.pendingExternalMark()), address(replacement));
        assertEq(hook.externalMarkValidAfter(), block.timestamp + 48 hours);
        vm.expectRevert(MintwareOpeningHook.ExternalMarkTooEarly.selector);
        hook.applyExternalMark();
        vm.warp(hook.externalMarkValidAfter());
        (uint256 spot,) = hook.latestMark();
        replacement.set(spot, uint64(block.timestamp));
        hook.applyExternalMark();
        assertEq(address(hook.externalMark()), address(replacement));
    }

    function test_missing_proposal_cannot_apply_or_cancel() public {
        _start();
        vm.expectRevert(MintwareOpeningHook.NoPendingExternalMark.selector);
        hook.applyExternalMark();
        vm.expectRevert(MintwareOpeningHook.NoPendingExternalMark.selector);
        hook.cancelExternalMark();
    }

    function test_one_way_no_return_to_spot_or_second_source() public {
        _start(); _queueAndWait(); hook.applyExternalMark();
        EngineTestMark replacement = new EngineTestMark(address(tok), address(usdc));
        vm.expectRevert(MintwareOpeningHook.ExternalMarkAlreadySet.selector);
        hook.proposeExternalMark(replacement);
        vm.expectRevert(MintwareOpeningHook.ExternalMarkAlreadySet.selector);
        hook.proposeExternalMark(IMarketAssetMark(address(0)));
        vm.expectRevert(MintwareOpeningHook.NoPendingExternalMark.selector);
        hook.applyExternalMark();
        vm.expectRevert(MintwareOpeningHook.NoPendingExternalMark.selector);
        hook.cancelExternalMark();
        assertEq(address(hook.externalMark()), address(mark));
    }

    function test_proposal_rejects_no_code_self_and_wrong_pair() public {
        _start();
        vm.expectRevert(MintwareOpeningHook.InvalidExternalMark.selector);
        hook.proposeExternalMark(IMarketAssetMark(address(0)));
        vm.expectRevert(MintwareOpeningHook.InvalidExternalMark.selector);
        hook.proposeExternalMark(IMarketAssetMark(alice));
        vm.expectRevert(MintwareOpeningHook.InvalidExternalMark.selector);
        hook.proposeExternalMark(hook);
        EngineTestMark inverse = new EngineTestMark(address(usdc), address(tok));
        vm.expectRevert(MintwareOpeningHook.InvalidExternalMark.selector);
        hook.proposeExternalMark(inverse);
        EngineTestMark wrongQuote = new EngineTestMark(address(tok), alice);
        vm.expectRevert(MintwareOpeningHook.InvalidExternalMark.selector);
        hook.proposeExternalMark(wrongQuote);
    }

    function test_orientation_is_revalidated_at_apply() public {
        _start(); _queueAndWait();
        vm.mockCall(address(mark), abi.encodeCall(IMarketAssetMark.asset, ()), abi.encode(address(usdc)));
        vm.expectRevert(MintwareOpeningHook.InvalidExternalMark.selector);
        hook.applyExternalMark();
        _assertPending();
        vm.clearMockedCalls();
        vm.mockCall(address(mark), abi.encodeCall(IMarketAssetMark.quoteAsset, ()), abi.encode(address(tok)));
        vm.expectRevert(MintwareOpeningHook.InvalidExternalMark.selector);
        hook.applyExternalMark();
        _assertPending();
        vm.clearMockedCalls();
        hook.applyExternalMark();
    }

    function test_apply_rechecks_code() public {
        _start(); _queueAndWait();
        vm.etch(address(mark), hex"");
        vm.expectRevert(MintwareOpeningHook.InvalidExternalMark.selector);
        hook.applyExternalMark();
        _assertPending();
    }

    function test_decimals_match_engine_cached_units() public {
        _start(); _queueAndWait();
        (uint64 age, uint16 band, uint8 assetDecimals, uint8 quoteDecimals) = engine.openingMarkConfig();
        assertEq(age, 1 hours); assertEq(band, 100);
        assertEq(assetDecimals, 18); assertEq(quoteDecimals, 6);
        vm.mockCall(address(tok), abi.encodeCall(IERC20Metadata.decimals, ()), abi.encode(uint8(6)));
        vm.expectRevert(MintwareOpeningHook.InvalidMarkDecimals.selector);
        hook.applyExternalMark();
        _assertPending();
        vm.clearMockedCalls();
        vm.mockCall(address(usdc), abi.encodeCall(IERC20Metadata.decimals, ()), abi.encode(uint8(19)));
        vm.expectRevert(MintwareOpeningHook.InvalidMarkDecimals.selector);
        hook.applyExternalMark();
        _assertPending();
        vm.clearMockedCalls();
        hook.applyExternalMark();
        assertGt(engine.totalNav(), 0);
    }

    function test_raw_feed_decimals_are_not_a_wad_mark() public {
        _start(); _queueAndWait();
        mark.set(mark.price() / 1e10, uint64(block.timestamp)); // unnormalized 8-decimal feed
        vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        hook.applyExternalMark();
        _assertPending();
    }

    function test_apply_uses_configured_engine_band() public {
        _commit();
        MintwareMarketEngineCore.MarketConfig memory config = _engineConfig();
        config.maxSpotMarkDeviationBps = 1;
        engine = _engineWith(config);
        a0.setVault(address(engine)); a1.setVault(address(engine));
        opening.setEngine(engine, address(a0), address(a1), address(this));
        _pair(alice, 40_000e6);
        vm.warp(closesAt); opening.close();
        mark = new EngineTestMark(address(tok), address(usdc));
        _queueAndWait();
        mark.set(mark.price() * 1005 / 1000, uint64(block.timestamp));
        vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        hook.applyExternalMark();
        _assertPending();
        _refreshAtSpot();
        hook.applyExternalMark();
    }

    function _checkExactBandBoundary(bool upper) internal {
        _start(); _queueAndWait();
        uint256 poolRaw = MWV4PositionMath.quoteValue(1e18, _spot(), quoteFirst());
        uint256 boundary = upper ? poolRaw * 10_000 / 9_900 : (poolRaw * 10_000 + 10_099) / 10_100;
        uint256 outside = upper ? boundary + 1 : boundary - 1;
        mark.set(outside * 1e12, uint64(block.timestamp));
        vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        hook.applyExternalMark();
        _assertPending();
        mark.set(boundary * 1e12, uint64(block.timestamp));
        hook.applyExternalMark();
        vm.prank(carol); opening.add(1_000e6, type(uint256).max, 1);
    }

    function test_lower_band_boundary_matches_entry() public { _checkExactBandBoundary(false); }
    function test_upper_band_boundary_matches_entry() public { _checkExactBandBoundary(true); }

    function test_invalid_observations_revert_atomically_and_can_retry() public {
        _start(); _queueAndWait();
        uint256 price = mark.price();
        mark.set(0, uint64(block.timestamp));
        vm.expectRevert(MWMarketValuation.ZeroMark.selector); hook.applyExternalMark();
        mark.set(price, 0);
        vm.expectRevert(MWMarketValuation.MissingMarkTimestamp.selector); hook.applyExternalMark();
        mark.set(price, uint64(block.timestamp + 1));
        vm.expectRevert(MWMarketValuation.FutureMark.selector); hook.applyExternalMark();
        mark.set(price, uint64(block.timestamp - 1 hours - 1));
        vm.expectRevert(MWMarketValuation.StaleMark.selector); hook.applyExternalMark();
        vm.mockCallRevert(address(mark), abi.encodeCall(IMarketAssetMark.latestMark, ()), "unavailable");
        vm.expectRevert(MWBoundedMarkRead.MarkUnavailable.selector); hook.applyExternalMark();
        _assertPending();
        vm.clearMockedCalls();
        mark.set(price, uint64(block.timestamp - 1 hours)); // inclusive age boundary
        hook.applyExternalMark();
    }

    function test_band_checked_at_apply_after_pool_moves() public {
        _start();
        hook.proposeExternalMark(mark);
        _swap(trader, true, 5_000e6);
        vm.warp(hook.externalMarkValidAfter());
        mark.set(mark.price(), uint64(block.timestamp));
        vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        hook.applyExternalMark();
        _assertPending();
        // Failed admission leaves spot in use and does not lock deposits.
        vm.prank(carol); opening.add(1_000e6, type(uint256).max, 1);
        _refreshAtSpot();
        hook.applyExternalMark();
        vm.prank(carol); opening.add(1_000e6, type(uint256).max, 1);
    }

    function test_router_preserves_source_price_and_observation_time() public {
        _start(); _queueAndWait();
        uint256 price = mark.price() * 1005 / 1000;
        uint64 observationTime = uint64(block.timestamp - 30 minutes);
        mark.set(price, observationTime);
        hook.applyExternalMark();
        (uint256 routedPrice, uint64 routedTime) = hook.latestMark();
        assertEq(routedPrice, price); assertEq(routedTime, observationTime);
        vm.warp(block.timestamp + 1 hours);
        (, routedTime) = hook.latestMark();
        assertEq(routedTime, observationTime);
        vm.expectRevert(MWMarketValuation.StaleMark.selector); engine.totalNav();
        vm.prank(carol);
        vm.expectRevert(MWMarketValuation.StaleMark.selector);
        opening.add(1_000e6, type(uint256).max, 1);
        // There is deliberately no silent fallback to spot.
        assertEq(address(hook.externalMark()), address(mark));
    }

    function test_post_switch_band_still_gates_deposits() public {
        _start(); _queueAndWait(); hook.applyExternalMark();
        mark.set(mark.price() * 2, uint64(block.timestamp));
        vm.prank(carol);
        vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        opening.add(1_000e6, type(uint256).max, 1);
    }

    function _exitAlice() internal {
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice);
        (uint256 burned, uint256 amount0, uint256 amount1) = engine.withdraw(shares, alice, 0, 0);
        assertEq(burned, shares); assertEq(engine.balanceOf(alice), 0);
        assertGt(amount0, 0); assertGt(amount1, 0);
    }

    function test_full_exit_with_stale_mark_and_paused_engine() public {
        _start();
        vm.prank(alice); opening.claim();
        _queueAndWait(); hook.applyExternalMark();
        opening.pauseEngine();
        vm.warp(block.timestamp + 1 hours + 1);
        _exitAlice();
    }

    function test_full_exit_with_reverting_mark_and_paused_engine() public {
        _start();
        vm.prank(alice); opening.claim();
        _queueAndWait(); hook.applyExternalMark();
        opening.pauseEngine();
        vm.mockCallRevert(address(mark), abi.encodeCall(IMarketAssetMark.latestMark, ()), "unavailable");
        _exitAlice();
    }

    function test_full_exit_with_out_of_band_mark() public {
        _start();
        vm.prank(alice); opening.claim();
        _queueAndWait(); hook.applyExternalMark();
        mark.set(mark.price() * 2, uint64(block.timestamp));
        _exitAlice();
    }

    function test_post_switch_failed_token_leg_preserves_other_payout_and_unburned_shares() public {
        _start();
        vm.prank(alice); opening.claim();
        _queueAndWait(); hook.applyExternalMark();
        uint256 shares = engine.balanceOf(alice);
        tok.freezeRecipient(alice);
        vm.prank(alice);
        (uint256 burned, uint256 amount0, uint256 amount1) = engine.withdraw(shares, alice, 0, 0);
        assertGt(burned, 0); assertLt(burned, shares);
        assertEq(engine.balanceOf(alice), shares - burned);
        assertGt(quoteFirst() ? amount0 : amount1, 0);
        assertEq(quoteFirst() ? amount1 : amount0, 0);
        tok.freezeRecipient(address(0));
        _exitAlice();
    }

    function testFuzz_apply_band_matches_raw_quote_rule(uint256 factor) public {
        _start(); _queueAndWait();
        factor = bound(factor, 9_800, 10_200);
        uint256 price = mark.price() * factor / 10_000;
        uint256 poolRaw = MWV4PositionMath.quoteValue(1e18, _spot(), quoteFirst());
        uint256 markedRaw = price / 1e12; // one whole 18-decimal token valued in 6-decimal quote
        uint256 difference = poolRaw > markedRaw ? poolRaw - markedRaw : markedRaw - poolRaw;
        bool withinBand = difference <= markedRaw * 100 / 10_000;
        mark.set(price, uint64(block.timestamp));
        if (!withinBand) vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        hook.applyExternalMark();
        assertEq(address(hook.externalMark()), withinBand ? address(mark) : address(0));
        if (!withinBand) _assertPending();
    }

    function _valueWad(uint256 quoteAmount, uint256 tokenAmount, uint256 price) internal pure returns (uint256) {
        return quoteAmount * 1e12 + Math.mulDiv(tokenAmount, price, 1e18);
    }

    function _assertRoundTripValue(uint256 out0, uint256 out1, uint256 quoteIn, uint256 tokenIn, uint256 price)
        internal pure
    {
        uint256 quoteOut = quoteFirst() ? out0 : out1;
        uint256 tokenOut = quoteFirst() ? out1 : out0;
        assertLe(_valueWad(quoteOut, tokenOut, price), _valueWad(quoteIn, tokenIn, price) + NAV_ROUNDING_WAD);
    }

    function testFuzz_add_exit_preserves_value_across_switch(uint256 quoteIn, uint256 factor) public {
        _start();
        quoteIn = bound(quoteIn, 1e6, 5_000e6);
        factor = bound(factor, 9_920, 10_080);
        (uint256 spotPrice,) = hook.latestMark();
        vm.prank(carol);
        (uint256 beforeTokenIn, uint256 beforeShares) = opening.add(quoteIn, type(uint256).max, 1);
        vm.prank(carol);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(beforeShares, carol, 0, 0);
        assertEq(burned, beforeShares);
        _assertRoundTripValue(out0, out1, quoteIn, beforeTokenIn, spotPrice);
        vm.prank(alice); opening.claim();
        _queueAndWait();
        mark.set(mark.price() * factor / 10_000, uint64(block.timestamp));
        hook.applyExternalMark();
        uint256 aliceShares = engine.balanceOf(alice);
        uint256 supplyBefore = engine.totalSupply();
        (uint256 heldQuoteBefore, uint256 heldTokenBefore) = opening.holdings();
        vm.prank(carol);
        (uint256 tokenIn, uint256 shares) = opening.add(quoteIn, type(uint256).max, 1);
        vm.prank(carol);
        (burned, out0, out1) = engine.withdraw(shares, carol, 0, 0);
        assertEq(burned, shares); assertEq(engine.balanceOf(carol), 0);
        _assertRoundTripValue(out0, out1, quoteIn, tokenIn, spotPrice);
        _assertRoundTripValue(out0, out1, quoteIn, tokenIn, mark.price());
        // Raw-quote share rounding can shift sub-quote-unit dust between legs. Check value at both
        // endpoints, with WAD precision, rather than incorrectly requiring each raw leg to increase.
        (uint256 heldQuoteAfter, uint256 heldTokenAfter) = opening.holdings();
        assertEq(engine.totalSupply(), supplyBefore);
        assertEq(engine.balanceOf(alice), aliceShares);
        assertGe(_valueWad(heldQuoteAfter, heldTokenAfter, spotPrice) + NAV_ROUNDING_WAD,
            _valueWad(heldQuoteBefore, heldTokenBefore, spotPrice));
        assertGe(_valueWad(heldQuoteAfter, heldTokenAfter, mark.price()) + NAV_ROUNDING_WAD,
            _valueWad(heldQuoteBefore, heldTokenBefore, mark.price()));
        _exitAlice();
    }
}

contract OpeningMarkSwitchQuote0Test is OpeningMarkSwitchTests {
    function quoteFirst() internal pure override returns (bool) { return true; }
}

contract OpeningMarkSwitchQuote1Test is OpeningMarkSwitchTests {
    function quoteFirst() internal pure override returns (bool) { return false; }
}
