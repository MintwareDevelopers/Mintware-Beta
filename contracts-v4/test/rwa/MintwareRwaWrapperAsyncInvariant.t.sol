// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {WrapperAsyncHarness} from "./WrapperAsyncHarness.sol";
contract MintwareRwaWrapperAsyncInvariantTest is Test {
    WrapperAsyncHarness h;
    function setUp() public {
        h = new WrapperAsyncHarness(); vm.warp(block.timestamp + 48 hours);
        h.mint(1000); h.request(600, false); h.fulfill(300, false); h.claim(100, false, false);
        targetContract(address(h));
    }
    function invariantAccounting() public view {
        assertTrue(h.property_conservation()); assertTrue(h.property_queues());
        assertTrue(h.property_reserves()); assertTrue(h.property_backing());
    }
    function afterInvariant() public view { assertGt(h.requests(), 0); assertGt(h.claims(), 0); }
}
