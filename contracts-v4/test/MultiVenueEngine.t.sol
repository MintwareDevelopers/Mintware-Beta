// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MarketEngineFixture, MarketEngineCoreHarness} from "./market-engine/MarketEngineCore.t.sol";
import {EngineTestAdapter} from "./market-engine/MarketEngineTestMocks.sol";
import {MintwareMarketLifecycleModule} from "../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMultiVenueYieldAdapter} from "../src/vaults/MintwareMultiVenueYieldAdapter.sol";
import {IYieldAdapter} from "../src/vaults/IYieldAdapter.sol";

/// @notice Current claim-owner replacement for the archived Treasury extraction regression.
contract MultiVenueTreasuryExtractionPoC is MarketEngineFixture {
    MintwareMultiVenueYieldAdapter router;
    EngineTestAdapter honest;
    EngineTestAdapter frozen;
    IYieldAdapter[] children;
    uint16[] weights;
    function setUp() public override {
        super.setUp();
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        engine = new MarketEngineCoreHarness(_config(address(module)), address(module).codehash);
        router = new MintwareMultiVenueYieldAdapter(address(token0), address(engine), address(this));
        honest = new EngineTestAdapter(token0); honest.bind(address(router));
        frozen = new EngineTestAdapter(token0); frozen.bind(address(router));
        router.setVenueTrust(address(honest), true); router.setVenueTrust(address(frozen), true);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        router.setVenueTrust(address(honest), true); router.setVenueTrust(address(frozen), true);
        router.setVenueCap(address(honest), type(uint256).max);
        router.setVenueCap(address(frozen), type(uint256).max);
        children.push(honest); children.push(frozen); weights.push(4500); weights.push(4500);
        router.setVenues(children, weights, keccak256("setup"), bytes32(uint256(1)));
        adapter1 = new EngineTestAdapter(token1); adapter1.bind(address(engine));
        engine.configureAdapters(address(router), address(adapter1));
        mark.set(1e18, uint64(block.timestamp)); engine.activate();
        vm.prank(alice); token0.approve(address(engine), type(uint256).max);
        vm.prank(bob); token0.approve(address(engine), type(uint256).max);
    }
    function test_engine_buffer_then_healthy_venue_partial_exit() public {
        _deposit(alice, 100e18, 0);
        // Recall and explicitly exercise allocateIdle in addition to deposit's automatic allocation.
        engine.recallIdle(100e18, 0); engine.allocateIdle(100e18, 0);
        assertEq(token0.balanceOf(address(router)), 10e18);
        router.rebalance(children, weights, keccak256("target"), bytes32(uint256(2)));
        frozen.setWithdrawableCap(0);
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned, uint256 paid,) = engine.withdraw(shares, alice, 0, 0);
        assertEq(paid, 55e18); assertLt(burned, shares); assertGt(burned, 0);
        assertEq(engine.totalNav(), 45e18);
        frozen.setWithdrawableCap(type(uint256).max);
        uint256 remaining = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(remaining, alice, 0, 0);
        assertEq(engine.totalSupply(), 0);
    }
    function test_Fix_phantom_nav_cannot_extract_real_value() public {
        weights[0] = 5000; weights[1] = 0;
        router.setVenues(children, weights, bytes32(0), bytes32(0));
        _deposit(alice, 100e18, 0); _deposit(bob, 100e18, 0);
        uint256 nav = engine.totalNav();
        vm.mockCall(address(frozen), abi.encodeWithSignature("totalAssets()"), abi.encode(type(uint256).max));
        assertEq(router.deployedPrincipal(address(frozen)), 0);
        assertEq(engine.totalNav(), nav);
        uint256 shares = engine.balanceOf(bob);
        vm.prank(bob); (, uint256 paid,) = engine.withdraw(shares, bob, 0, 0);
        assertLe(paid, 100e18); assertGe(engine.totalNav(), 100e18);
    }
    function test_trust_delay_cancel_and_keeper_cannot_change_caps() public {
        router.setVenueTrust(address(honest), false);
        router.setVenueTrust(address(honest), true);
        vm.expectRevert(MintwareMultiVenueYieldAdapter.TrustPending.selector);
        router.setVenueTrust(address(honest), true);
        router.setVenueTrust(address(honest), false);
        assertEq(router.trustEta(address(honest)), 0);
        router.setKeeper(bob);
        vm.prank(bob); vm.expectRevert(); router.setLimits(10000, 0, 0);
        vm.prank(bob); vm.expectRevert(); router.setVenueTrust(address(honest), true);
    }
    function test_revocation_stops_lending_and_funded_removal_and_duplicates_fail() public {
        _deposit(alice, 100e18, 0);
        router.setVenueTrust(address(frozen), false);
        _deposit(bob, 100e18, 0);
        assertEq(frozen.totalAssets(), 45e18);
        IYieldAdapter[] memory one = new IYieldAdapter[](1); one[0] = honest;
        uint16[] memory w = new uint16[](1); w[0] = 4500;
        vm.expectRevert(MintwareMultiVenueYieldAdapter.FundedVenue.selector);
        router.setVenues(one, w, bytes32(0), bytes32(0));
        router.setVenueTrust(address(frozen), true); vm.warp(vm.getBlockTimestamp() + 48 hours);
        router.setVenueTrust(address(frozen), true);
        children.push(honest); weights.push(0);
        vm.expectRevert(MintwareMultiVenueYieldAdapter.DuplicateVenue.selector);
        router.setVenues(children, weights, bytes32(0), bytes32(0));
    }
    function test_caps_buffer_and_frozen_rebalance() public {
        router.setVenueCap(address(honest), 20e18);
        router.setLimits(6000, 3000, 40e18);
        weights[0] = 3000; weights[1] = 3000;
        router.setVenues(children, weights, bytes32(0), bytes32(0));
        _deposit(alice, 100e18, 0);
        assertEq(honest.totalAssets(), 20e18); assertEq(frozen.totalAssets(), 30e18);
        assertEq(token0.balanceOf(address(router)), 50e18);
        frozen.setWithdrawableCap(0);
        for (uint256 i; i < 3; ++i) router.rebalance(children, weights, bytes32(0), bytes32(0));
        assertEq(frozen.totalAssets(), 30e18); assertEq(honest.totalAssets(), 20e18);
    }
    function test_reverting_liquidity_view_and_false_receipt_do_not_block_buffer() public {
        _deposit(alice, 100e18, 0);
        vm.mockCallRevert(address(honest), abi.encodeWithSignature("maxWithdrawable()"), "frozen");
        vm.mockCall(address(frozen), abi.encodeWithSignature("withdraw(uint256)", 45e18), abi.encode(type(uint256).max));
        vm.prank(address(engine)); uint256 got = router.withdraw(100e18);
        assertEq(got, 10e18);
        assertEq(router.deployedPrincipal(address(frozen)), 45e18);
    }
}
