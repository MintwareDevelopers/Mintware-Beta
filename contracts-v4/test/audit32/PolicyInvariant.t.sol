// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {PolicyHarness} from "./PolicyHarness.sol";

contract PolicyForgeHandler is PolicyHarness, Test {
    function handler_time(uint32 seconds_) external { vm.warp(block.timestamp + uint256(seconds_ % 7 days)); }
}
contract PolicyInvariantTest is Test {
    PolicyForgeHandler h;
    function setUp() public {
        h = new PolicyForgeHandler();
        bytes4[] memory selectors = new bytes4[](5);
        selectors[0] = h.handler_propose.selector;
        selectors[1] = h.handler_confirm.selector;
        selectors[2] = h.handler_cancel.selector;
        selectors[3] = h.handler_unauthorized.selector;
        selectors[4] = h.handler_time.selector;
        targetSelector(FuzzSelector(address(h), selectors));
        targetContract(address(h));
    }
    function invariant_policyProperties() public view {
        assertTrue(h.property_transitions()); assertTrue(h.property_owner());
        assertTrue(h.property_feeCeiling()); assertTrue(h.property_engineIsolation());
    }
    function test_reachableLifecycle() public {
        h.handler_propose(0, 2000);
        h.handler_time(48 hours);
        h.handler_confirm(0);
        h.handler_propose(0, 1000);
        h.handler_cancel(0);
        h.handler_unauthorized(0, 0);
        assertEq(h.proposals(), 1); assertEq(h.confirmations(), 1);
        assertEq(h.tightenings(), 1); assertEq(h.cancellations(), 1);
        invariant_policyProperties();
    }
}
