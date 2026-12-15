// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {DeployTestRwaWrapper, TestRwaIssuerToken} from "../../script/agentic/DeployTestRwaWrapper.s.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";

contract DeployTestRwaWrapperTest is Test {
    DeployTestRwaWrapper internal script;
    TestRwaIssuerToken internal token;
    MintwareRwaWrapper internal wrapper;
    address internal issuer = 0x9c646C48a302f4725450669f1218d3FDb3e933AD;
    address internal holder = address(0x5757);
    function setUp() public virtual {
        vm.chainId(31337);
        deploy();
    }
    function deploy() internal {
        vm.setEnv("TEST_WRAPPER_BROADCAST", "false");
        vm.setEnv("TEST_WRAPPER_HOLDER", vm.toString(holder));
        script = new DeployTestRwaWrapper();
        (token, wrapper) = script.run();
    }
    function wrap() internal {
        vm.startPrank(issuer);
        vm.expectRevert(MintwareRwaWrapper.TimelockActive.selector);
        wrapper.confirmAddition(holder);
        vm.warp(block.timestamp + 48 hours);
        wrapper.confirmAddition(holder);
        token.issue(holder, 100e6);
        vm.stopPrank();
        vm.startPrank(holder);
        token.approve(address(wrapper), 100e6);
        wrapper.deposit(100e6, holder);
        vm.stopPrank();
    }
    function testJourney() public {
        assertEq(wrapper.issuer(), issuer);
        assertEq(wrapper.feeSink(), issuer);
        assertEq(uint256(wrapper.redemptionMode()), 1);
        assertEq(token.name(), "Mintware Test Issuer Token (testnet, no value)");
        wrap();
        vm.prank(holder); wrapper.requestRedeem(40e6, holder, holder);
        assertEq(wrapper.totalPendingShares(), 40e6);
        // Test issuer policy: 48 hours notice AFTER request (not enforced by wrapper).
        vm.warp(block.timestamp + 48 hours);
        vm.prank(issuer); wrapper.fulfillRedeem(holder, 40e6, 40e6);
        assertEq(wrapper.claimableReserve(), 40e6);
        vm.prank(holder); wrapper.redeem(40e6, holder, holder);
        assertEq(token.balanceOf(holder), 40e6);
        assertEq(wrapper.totalPendingShares(), 0);
        assertEq(wrapper.claimableReserve(), 0);
        assertEq(wrapper.totalBacking(), 60e6);
    }
    function testPauseFreezePassThrough() public {
        wrap();
        vm.prank(issuer); token.setPaused(true);
        vm.prank(holder); vm.expectRevert(MintwareRwaWrapper.UnderlyingPaused.selector);
        wrapper.requestRedeem(40e6, holder, holder);
        vm.prank(issuer); token.setPaused(false);
        vm.prank(issuer); token.setFrozen(holder, true);
        vm.prank(holder); vm.expectRevert(); wrapper.requestRedeem(40e6, holder, holder);
        vm.prank(issuer); token.setFrozen(holder, false);
        vm.prank(holder); wrapper.requestRedeem(40e6, holder, holder);
        vm.warp(block.timestamp + 48 hours);
        vm.prank(issuer); wrapper.fulfillRedeem(holder, 40e6, 40e6);
        vm.prank(issuer); token.setFrozen(address(wrapper), true);
        vm.prank(holder); vm.expectRevert(); wrapper.redeem(40e6, holder, holder);
        assertEq(wrapper.claimableReserve(), 40e6);
        vm.prank(issuer); token.setFrozen(address(wrapper), false);
        vm.prank(holder); wrapper.redeem(40e6, holder, holder);
    }
    function testRejectsMainnetAndUnauthorizedIssuer() public {
        vm.prank(holder); vm.expectRevert("issuer only"); token.issue(holder, 1);
        vm.prank(holder); vm.expectRevert("issuer only"); token.setPaused(true);
        vm.prank(holder); vm.expectRevert("issuer only"); token.setFrozen(issuer, true);
        vm.chainId(8453); vm.expectRevert("testnet only"); script.run();
    }
}
contract DeployTestRwaWrapperForkTest is DeployTestRwaWrapperTest {
    function setUp() public override {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) { vm.skip(true); return; }
        vm.createSelectFork(rpc);
        require(block.chainid == 84532, "Base Sepolia fork required");
        deploy();
    }
}
