// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OpeningFixture} from "../opening/MarketOpening.t.sol";
import {IMarketAssetMark} from "../../src/vaults/IMarketAssetMark.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketOpening} from "../../src/opening/MintwareMarketOpening.sol";
import {MintwareOpeningHook} from "../../src/opening/MintwareOpeningHook.sol";
import {EngineTestToken} from "../market-engine/MarketEngineTestMocks.sol";

/// A feed that is honest at apply, then can go stale, revert, or burn all gas (e.g. an upgradeable adapter).
contract ToggleFeed is IMarketAssetMark {
    address public immutable asset;
    address public immutable quoteAsset;
    uint256 public price;
    uint64 public at;
    uint8 public mode; // 0 normal, 1 revert, 2 gas bomb, 3 return bomb
    constructor(address a, address q) { asset = a; quoteAsset = q; }
    function set(uint256 p, uint64 t) external { price = p; at = t; }
    function setMode(uint8 m) external { mode = m; }
    function latestMark() external view returns (uint256, uint64) {
        if (mode == 1) revert("down");
        if (mode == 2) { uint256 x; while (true) { unchecked { ++x; } } }
        if (mode == 3) { assembly ("memory-safe") { revert(0, 1000000) } }
        return (price, at);
    }
}

abstract contract T7Review is OpeningFixture {
    ToggleFeed feed;

    function _switch() internal {
        _openWith(40_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        vm.prank(bob); opening.claim();
        feed = new ToggleFeed(address(tok), address(usdc));
        hook.proposeExternalMark(feed);
        vm.warp(hook.externalMarkValidAfter());
        (uint256 spot,) = hook.latestMark();
        feed.set(spot, uint64(block.timestamp));
        hook.applyExternalMark();
        assertEq(address(hook.externalMark()), address(feed));
    }

    /// A failed optional mark read must leave enough gas for the complete in-kind payout.
    function test_gas_burning_feed_keeps_complete_exit_under_1_5M() public {
        _switch();
        feed.setMode(2);
        _boundedExit(bob, engine.balanceOf(bob));
    }

    function test_large_revert_feed_keeps_complete_exit_under_1_5M() public {
        _switch();
        feed.setMode(3);
        _boundedExit(bob, engine.balanceOf(bob));
    }

    function _boundedExit(address who, uint256 shares) internal returns (uint256 burned, uint256 out0, uint256 out1) {
        uint256 beforeShares = engine.balanceOf(who);
        uint256 beforeGas = gasleft();
        vm.prank(who);
        (burned, out0, out1) = engine.withdraw{gas: 1_500_000}(shares, who, 0, 0);
        assertLt(beforeGas - gasleft(), 1_500_000, "bounded complete exit");
        assertEq(burned, shares);
        assertEq(engine.balanceOf(who), beforeShares - shares);
        assertGt(out0, 0);
        assertGt(out1, 0);
    }

    /// Complete delivery has the same payout and share burn with or without an available mark.
    function testFuzz_unavailable_feed_preserves_complete_payout(uint256 requested, uint8 mode) public {
        _switch();
        uint256 shares = bound(requested, 1e18, engine.balanceOf(bob));
        mode = uint8(bound(mode, 1, 3));
        uint256 snapshot = vm.snapshotState();
        (uint256 burned, uint256 out0, uint256 out1) = _boundedExit(bob, shares);
        uint256 supply = engine.totalSupply();
        vm.revertToState(snapshot);
        feed.setMode(mode);
        (uint256 badBurned, uint256 badOut0, uint256 badOut1) = _boundedExit(bob, shares);
        assertEq(badBurned, burned);
        assertEq(badOut0, out0);
        assertEq(badOut1, out1);
        assertEq(engine.totalSupply(), supply);
    }

    /// Reverting/stale feed after the switch: complete exits and fee claims keep working; adds lock.
    function test_reverting_or_stale_feed_keeps_complete_exit_and_fees_but_locks_adds() public {
        _switch();
        _swap(trader, true, 2_000e6);
        feed.setMode(1);
        vm.prank(carol); vm.expectRevert(); opening.add(1_000e6, type(uint256).max, 1);
        uint256 s = engine.balanceOf(bob);
        vm.prank(bob); engine.withdraw(s, bob, 0, 0);
        assertEq(engine.balanceOf(bob), 0);
        vm.prank(alice); assertGt(opening.claimTradingFees(quoteFirst()), 0);
        feed.setMode(0); vm.warp(block.timestamp + 2 hours); // stale (maxMarkAge 1h)
        vm.prank(carol); vm.expectRevert(); opening.add(1_000e6, type(uint256).max, 1);
        s = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(s, alice, 0, 0);
    }

    /// Mock the payload separately from callee memory costs to verify the caller never copies it.
    function test_oversized_success_and_revert_payloads_keep_complete_exit_under_1_5M() public {
        _switch();
        bytes memory payload = new bytes(65_536);
        vm.mockCall(address(feed), abi.encodeCall(feed.latestMark, ()), payload);
        _boundedExit(bob, engine.balanceOf(bob));
        vm.clearMockedCalls();
        vm.mockCallRevert(address(feed), abi.encodeCall(feed.latestMark, ()), payload);
        _boundedExit(alice, engine.balanceOf(alice));
    }

    /// Incomplete exits (one leg undeliverable) used to be priced at pool spot (always available);
    /// after the switch they depend on the outside feed being fresh and in band.
    function test_OBS_incomplete_exit_now_depends_on_outside_feed() public {
        _switch();
        feed.setMode(1);
        // make the token leg undeliverable to bob (frozen-recipient style)
        vm.mockCallRevert(address(tok), abi.encodeWithSelector(tok.transfer.selector, bob), "frozen");
        uint256 s = engine.balanceOf(bob);
        vm.prank(bob);
        vm.expectRevert(MintwareMarketEngineCore.ExitMarkUnavailable.selector);
        engine.withdraw(s, bob, 0, 0);
        feed.setMode(0);
        vm.warp(block.timestamp + 2 hours);
        vm.prank(bob);
        vm.expectRevert(MintwareMarketEngineCore.ExitMarkUnavailable.selector);
        engine.withdraw(s, bob, 0, 0);
        uint256 healthyPrice = feed.price();
        feed.set(healthyPrice * 2, uint64(block.timestamp));
        vm.prank(bob);
        vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        engine.withdraw(s, bob, 0, 0);
        feed.set(healthyPrice, uint64(block.timestamp));
        vm.prank(bob);
        (uint256 burned,,) = engine.withdraw(s, bob, 0, 0);
        assertGt(burned, 0);
        assertLt(burned, s); // live in-band feed restores the isolated partial payout
    }

    /// Anyone can front-run the admin's apply with a swap that moves spot out of band (griefing, costs 1%).
    function test_OBS_apply_can_be_griefed_by_spot_push() public {
        _openWith(40_000e6, 20_000e6);
        feed = new ToggleFeed(address(tok), address(usdc));
        hook.proposeExternalMark(feed);
        vm.warp(hook.externalMarkValidAfter());
        (uint256 spot,) = hook.latestMark();
        feed.set(spot, uint64(block.timestamp));
        _swap(trader, true, 2_000e6); // ~ a few % move on ~$80k of depth
        vm.expectRevert();
        hook.applyExternalMark();
        assertEq(address(hook.pendingExternalMark()), address(feed), "proposal survives; retry later");
    }

    /// Lock-period fee ledger is unaffected by the switch (no mark in the ledger).
    function test_ledger_unaffected_by_switch_during_lock() public {
        _switch();
        _swap(trader, true, 4_000e6);
        feed.setMode(1);
        uint256 a = _claim(alice);
        uint256 b = _claim(bob);
        assertApproxEqRel(a, 2 * b, 0.001e18);
        assertApproxEqAbs(a + b, 40e6, 3);
        vm.warp(opening.unlocksAt());
        _swap(trader, true, 1_000e6);
        vm.prank(team); opening.claimTeam();
        assertTrue(opening.feesFrozen());
    }

    function _claim(address who) internal returns (uint256) {
        vm.prank(who); return opening.claimTradingFees(quoteFirst());
    }
}

contract T7ReviewQuoteFirst is T7Review {
    function quoteFirst() internal pure override returns (bool) { return true; }
}

contract T7ReviewTokenFirst is T7Review {
    function quoteFirst() internal pure override returns (bool) { return false; }
}
