// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MarketEngineFixture, MarketEngineCoreHarness} from "./MarketEngineCore.t.sol";
import {MintwareMarketEngineCore as Core} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketPolicy as Policy} from "../../src/vaults/MintwareMarketPolicy.sol";

/// @dev Engines mint to their caller only. This models a third-party deposit-and-forward receiver path.
contract ReserveForwarder {
    function depositTo(Core engine, address receiver, uint256 amount) external {
        engine.token0().approve(address(engine), amount);
        uint256 shares = engine.deposit(amount, 0, 1);
        engine.transfer(receiver, shares);
    }
}

contract MarketEngineReserveTest is MarketEngineFixture {
    function _terms(uint256 ratio, uint256 cap) internal {
        marketPolicy.configure(address(engine), 7, uint160(bob), 0);
        marketPolicy.configure(address(engine), 8, ratio, 0);
        marketPolicy.configure(address(engine), 9, cap, 0);
        vm.warp(block.timestamp + 48 hours);
        marketPolicy.configure(address(engine), 7, 0, 1);
        if (ratio != 0) marketPolicy.configure(address(engine), 8, 0, 1);
        if (cap != 0) marketPolicy.configure(address(engine), 9, 0, 1);
        mark.set(1e18, uint64(block.timestamp));
    }

    function test_ratio_exact_and_one_over_rollback() public {
        _terms(5000, 1000e18);
        _deposit(alice, 100e18, 0);
        _deposit(bob, 50e18, 0);
        uint256 wallet = token0.balanceOf(bob);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(bob, 1, 0);
        assertEq(engine.balanceOf(bob), 50e18);
        assertEq(token0.balanceOf(bob), wallet);
        assertEq(engine.totalNav(), 150e18);
        (uint256 r,uint256 o,uint256 b,uint256 c,uint256 h) = marketPolicy.reserveState(address(engine));
        assertEq(r,50e18); assertEq(o,100e18); assertEq(b,5000); assertEq(c,1000e18); assertEq(h,0);
    }

    function test_absolute_exact_and_one_over() public {
        _terms(10000, 30e18);
        _deposit(alice, 100e18, 0);
        _deposit(bob, 20e18, 0);
        (,,,,uint256 headroom) = marketPolicy.reserveState(address(engine));
        assertEq(headroom,10e18);
        _deposit(bob, 10e18, 0);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(bob, 1, 0);
    }

    function test_cap_uses_current_nav_and_rounds_up() public {
        _terms(10000, 30e18);
        _deposit(alice, 100e18, 0); _deposit(bob, 30e18, 0);
        adapter0.accrue(1); // reserve NAV exceeds cap by less than one raw quote unit
        vm.expectRevert(Core.ReserveCapExceeded.selector); marketPolicy.checkReserve(address(engine));
        vm.prank(alice); vm.expectRevert(Core.ReserveCapExceeded.selector); engine.transfer(bob,1);
    }

    function test_user_exit_over_ratio_then_reserve_blocked() public {
        _terms(5000, 1000e18);
        uint256 shares = _deposit(alice, 100e18, 0); _deposit(bob, 50e18, 0);
        vm.prank(alice); (uint256 burned,,) = engine.withdraw(shares / 2, alice, 0, 0);
        assertEq(burned,shares / 2);
        (uint256 r,uint256 o,,,uint256 room) = marketPolicy.reserveState(address(engine));
        assertGt(r,o / 2); assertEq(room,0);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(bob,1,0);
        vm.prank(alice); engine.withdraw(shares / 2, alice, 0, 0);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(bob,1,0);
        vm.prank(bob); engine.withdraw(50e18,bob,0,0);
        assertEq(engine.totalSupply(),0);
    }

    function test_users_never_read_reserve_terms_even_when_policy_fails() public {
        _terms(5000, 1000e18);
        _deposit(alice,100e18,0); _deposit(bob,20e18,0);
        vm.etch(address(marketPolicy), hex"60006000fd");
        _deposit(alice,1e18,0);
        vm.prank(alice); engine.transfer(address(123),1e18);
        vm.prank(bob); engine.transfer(alice,1e18); // transfer out never checks
        vm.prank(alice); engine.withdraw(101e18,alice,0,0);
        vm.prank(bob); engine.withdraw(19e18,bob,0,0);
        assertEq(engine.balanceOf(alice),0); assertEq(engine.balanceOf(bob),0);
    }

    function test_rotation_delayed_atomic_counts_existing_shares_and_setter_is_policy_only() public {
        _terms(5000,1000e18);
        _deposit(alice,100e18,0); _deposit(bob,20e18,0);
        vm.expectRevert(Core.InvalidConfiguration.selector); engine.setReserveAddress(alice);
        marketPolicy.configure(address(engine),7,uint160(alice),0);
        vm.expectRevert(Policy.PolicyTimelock.selector); marketPolicy.configure(address(engine),7,0,1);
        assertEq(engine.reserveAddress(),bob);
        vm.warp(block.timestamp + 48 hours); mark.set(1e18,uint64(block.timestamp));
        marketPolicy.configure(address(engine),7,0,1);
        assertEq(engine.reserveAddress(),alice);
        (uint256 r,uint256 o,,,) = marketPolicy.reserveState(address(engine));
        assertEq(r,100e18); assertEq(o,20e18);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(alice,1,0);
        _deposit(bob,1e18,0); // old reserve now ordinary holder
        vm.prank(alice); engine.withdraw(100e18,alice,0,0);
    }

    function test_predeployment_identity_loaded_by_constructor() public {
        Core.MarketConfig memory config = _config(address(engine.lifecycleModule()));
        bytes32 moduleHash = address(engine.lifecycleModule()).codehash;
        bytes32 salt = keccak256("preconfigured reserve");
        bytes32 initHash = keccak256(abi.encodePacked(type(MarketEngineCoreHarness).creationCode,abi.encode(config,moduleHash)));
        address predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff),address(this),salt,initHash)))));
        marketPolicy.configure(predicted,7,uint160(bob),0);
        vm.warp(block.timestamp + 48 hours); marketPolicy.configure(predicted,7,0,1);
        MarketEngineCoreHarness next = new MarketEngineCoreHarness{salt:salt}(config,moduleHash);
        assertEq(address(next),predicted); assertEq(next.reserveAddress(),bob);
    }

    function test_transfer_and_transferFrom_to_reserve_check_post_balance() public {
        _terms(5000,1000e18); _deposit(alice,150e18,0);
        vm.prank(alice); engine.transfer(bob,50e18);
        vm.prank(alice); engine.approve(address(this),1);
        vm.expectRevert(Core.ReserveCapExceeded.selector); engine.transferFrom(alice,bob,1);
        assertEq(engine.allowance(alice,address(this)),1);
        assertEq(engine.balanceOf(bob),50e18);
        vm.prank(bob); engine.transfer(alice,1e18);
        engine.transferFrom(alice,bob,1);
    }

    function test_third_party_deposit_and_forward_cannot_bypass() public {
        _terms(5000,1000e18); _deposit(alice,100e18,0);
        ReserveForwarder router = new ReserveForwarder();
        token0.mint(address(router),50e18+1);
        router.depositTo(engine,bob,50e18);
        vm.expectRevert(Core.ReserveCapExceeded.selector); router.depositTo(engine,bob,1);
        assertEq(token0.balanceOf(address(router)),1);
        assertEq(engine.balanceOf(address(router)),0);
        assertEq(engine.balanceOf(bob),50e18);
    }

    function test_zero_limits_bootstrap_and_instant_tightening() public {
        _terms(5000,1000e18);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(bob,1e18,0);
        _deposit(alice,100e18,0); _deposit(bob,10e18,0);
        marketPolicy.configure(address(engine),8,0,0);
        marketPolicy.configure(address(engine),9,0,0);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(bob,1,0);
        _deposit(alice,1,0);
        vm.prank(alice); engine.withdraw(100e18,alice,0,0);
    }
}
