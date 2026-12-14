// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {MintwareMarketPolicy as Policy} from "../../src/vaults/MintwareMarketPolicy.sol";
contract MarketPolicyTest is Test {
    Policy p;
    address constant ENGINE = address(0xE);
    event PolicyChange(address indexed engine,uint8 indexed param,uint256 oldValue,uint256 newValue,uint256 eta,uint8 operation);
    function setUp() public { p = new Policy(address(this)); }
    function test_increase_decrease_cancel_events() public {
        uint256 eta = vm.getBlockTimestamp() + 48 hours;
        vm.expectEmit(true,true,false,true); emit PolicyChange(ENGINE,0,0,1000,eta,0);
        p.configure(ENGINE,0,1000,0);
        vm.expectRevert(Policy.PolicyTimelock.selector); p.configure(ENGINE,0,0,1);
        vm.warp(eta);
        vm.expectEmit(true,true,false,true); emit PolicyChange(ENGINE,0,0,1000,eta,1);
        p.configure(ENGINE,0,0,1);
        p.configure(ENGINE,0,2000,0);
        p.configure(ENGINE,0,500,0);
        (uint256 v,uint256 pending,uint256 at)=p.settings(ENGINE,0);
        assertEq(v,500); assertEq(pending,0); assertEq(at,0);
        vm.expectRevert(Policy.PolicyTimelock.selector); p.configure(ENGINE,0,0,1);
        p.configure(ENGINE,0,2000,0);
        vm.expectEmit(true,true,false,true); emit PolicyChange(ENGINE,0,2000,500,vm.getBlockTimestamp()+48 hours,2);
        p.configure(ENGINE,0,0,2);
        vm.warp(vm.getBlockTimestamp()+48 hours);
        vm.expectRevert(Policy.PolicyTimelock.selector); p.configure(ENGINE,0,0,1);
    }
    function test_recipient_rotation_always_delayed_and_engine_isolation() public {
        p.configure(ENGINE,1,uint160(address(123)),0);
        (uint256 fee,address recipient)=p.feeTerms(ENGINE); assertEq(fee,0); assertEq(recipient,address(0));
        vm.warp(vm.getBlockTimestamp()+48 hours); p.configure(ENGINE,1,0,1);
        p.configure(ENGINE,1,uint160(address(1)),0);
        (,recipient)=p.feeTerms(ENGINE); assertEq(recipient,address(123));
        (,recipient)=p.feeTerms(address(0xF)); assertEq(recipient,address(0));
        vm.warp(vm.getBlockTimestamp()+48 hours); p.configure(ENGINE,1,0,1);
        (,recipient)=p.feeTerms(ENGINE); assertEq(recipient,address(1));
    }
    function test_ceilings_owner_renunciation() public {
        vm.expectRevert(Policy.InvalidSetting.selector); p.configure(ENGINE,0,2001,0);
        vm.expectRevert(Policy.InvalidSetting.selector); p.configure(ENGINE,1,0,0);
        vm.expectRevert(Policy.InvalidSetting.selector); p.renounceOwnership();
        vm.prank(address(123)); vm.expectRevert(); p.configure(ENGINE,0,0,0);
        assertEq(p.owner(),address(this));
    }
    function test_mistyped_owner_can_be_replaced_before_acceptance() public {
        address typo = address(0xBAD);
        address next = address(0xBEEF);
        p.transferOwnership(typo);
        assertEq(p.owner(), address(this));
        assertEq(p.pendingOwner(), typo);
        vm.prank(typo); vm.expectRevert(); p.configure(ENGINE,0,0,0);
        vm.prank(next); vm.expectRevert(); p.acceptOwnership();
        // The current owner retains control and can correct the proposal.
        p.configure(ENGINE,0,0,0);
        p.transferOwnership(next);
        vm.prank(typo); vm.expectRevert(); p.acceptOwnership();
        vm.prank(next); p.acceptOwnership();
        assertEq(p.owner(), next);
        assertEq(p.pendingOwner(), address(0));
        vm.expectRevert(); p.configure(ENGINE,0,0,0);
        vm.prank(next); p.configure(ENGINE,0,0,0);
        vm.prank(next); vm.expectRevert(Policy.InvalidSetting.selector); p.renounceOwnership();
        assertEq(p.owner(), next);
    }
    function test_pending_ownership_can_be_cancelled_without_renouncing() public {
        address next = address(0xBEEF);
        p.transferOwnership(next);
        p.transferOwnership(address(0));
        assertEq(p.owner(), address(this));
        assertEq(p.pendingOwner(), address(0));
        vm.prank(next); vm.expectRevert(); p.acceptOwnership();
        vm.expectRevert(Policy.InvalidSetting.selector); p.renounceOwnership();
    }
    function test_keeper_and_reserve_direction() public {
        p.configure(ENGINE,4,120,0); p.configure(ENGINE,6,2000,0);
        uint256[5] memory b=p.keeperBounds(ENGINE); assertEq(b[2],120); assertEq(b[4],2000);
        p.configure(ENGINE,4,60,0); p.configure(ENGINE,6,1000,0);
        vm.expectRevert(Policy.PolicyTimelock.selector); p.configure(ENGINE,4,0,1);
        vm.expectRevert(Policy.PolicyTimelock.selector); p.configure(ENGINE,6,0,1);
        p.configure(ENGINE,7,123,0); p.configure(ENGINE,8,10000,0); p.configure(ENGINE,9,1e24,0);
        vm.warp(vm.getBlockTimestamp()+48 hours);
        for(uint8 i=7;i<10;++i) p.configure(ENGINE,i,0,1);
        p.configure(ENGINE,8,5000,0); p.configure(ENGINE,9,1e23,0);
        (address a,uint256 ratio,uint256 cap)=p.reserveTerms(ENGINE);
        assertEq(a,address(123)); assertEq(ratio,5000); assertEq(cap,1e23);
    }
}
