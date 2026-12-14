// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareRwaWrapperTest} from "../rwa/MintwareRwaWrapper.t.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";

/// Run only through the T28 Vitest runner, which owns the local Anvil child.
contract AgenticRwaWrapperForkTest is MintwareRwaWrapperTest {
    function setUp() public override {
        string memory url = vm.envOr("T28_LOCAL_FORK_URL", string(""));
        if (bytes(url).length == 0) { vm.skip(true); return; }
        bytes memory prefix = bytes("http://127.0.0.1:");
        bytes memory endpoint = bytes(url);
        require(endpoint.length > prefix.length, "local fork required");
        for (uint256 i; i < prefix.length; ++i) require(endpoint[i] == prefix[i], "local fork required");
        for (uint256 i = prefix.length; i < endpoint.length; ++i) require(endpoint[i] >= 0x30 && endpoint[i] <= 0x39, "port only");
        vm.createSelectFork(url);
        require(block.chainid == 31337 && block.number == 69975289, "owned pinned local fork required");
        super.setUp();
    }
    function testForkMarketPracticeProof() public {
        vm.prank(alice); wrapper.mint(outsider, 1000);
        vm.prank(outsider); wrapper.redeem(bob, 200);
        assertEq(token.balanceOf(bob), 200);
        vm.prank(outsider); wrapper.transfer(bob, 400);
        token.seize(address(wrapper), 200);
        vm.prank(outsider); assertEq(wrapper.redeem(alice, 400), 300);
        vm.prank(bob); assertEq(wrapper.redeem(bob, 400), 300);
        vm.prank(alice); wrapper.mint(outsider, 100);
        token.setFrozen(address(wrapper), true);
        vm.prank(outsider); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingFrozen.selector, address(wrapper))); wrapper.redeem(bob, 100);
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingFrozen.selector, address(wrapper))); wrapper.mint(alice, 1);
        vm.prank(outsider); wrapper.transfer(bob, 100);
    }
}
