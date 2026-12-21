// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IMarketAssetMark} from "../src/vaults/IMarketAssetMark.sol";
import {MWBoundedMarkRead} from "../src/lib/MWBoundedMarkRead.sol";

contract BoundedMarkHarness {
    function latest(address source) external view returns (uint256, uint64) {
        return MWBoundedMarkRead.latestMark(IMarketAssetMark(source));
    }
    function identity(address source) external view returns (address) {
        return MWBoundedMarkRead.addressValue(source, IMarketAssetMark.asset.selector);
    }
}

contract MarkGasProbe {
    function latestMark() external view returns (uint256, uint64) { return (gasleft(), 1); }
}

contract MWBoundedMarkReadTest is Test {
    BoundedMarkHarness harness = new BoundedMarkHarness();
    address source = address(0xfeed);

    function test_call_budget_is_150k() public {
        MarkGasProbe probe = new MarkGasProbe();
        (uint256 gasReceived,) = harness.latest(address(probe));
        assertLe(gasReceived, 150_000);
        assertGt(gasReceived, 149_000);
    }

    function testFuzz_valid_mark_preserves_all_bits(uint256 price, uint64 at) public {
        vm.mockCall(source, abi.encodeCall(IMarketAssetMark.latestMark, ()), abi.encode(price, at));
        (uint256 actualPrice, uint64 actualAt) = harness.latest(source);
        assertEq(actualPrice, price);
        assertEq(actualAt, at);
    }

    function testFuzz_short_odd_and_oversized_mark_data_are_unavailable(uint16 length) public {
        uint256 size = bound(length, 0, 4096);
        vm.assume(size != 64);
        vm.mockCall(source, abi.encodeCall(IMarketAssetMark.latestMark, ()), new bytes(size));
        vm.expectRevert(MWBoundedMarkRead.MarkUnavailable.selector);
        harness.latest(source);
    }

    function testFuzz_noncanonical_timestamp_is_unavailable(uint256 timestamp) public {
        timestamp = bound(timestamp, uint256(type(uint64).max) + 1, type(uint256).max);
        vm.mockCall(source, abi.encodeCall(IMarketAssetMark.latestMark, ()), abi.encode(1e18, timestamp));
        vm.expectRevert(MWBoundedMarkRead.MarkUnavailable.selector);
        harness.latest(source);
    }

    function testFuzz_address_requires_canonical_word(uint256 word) public {
        vm.mockCall(source, abi.encodeCall(IMarketAssetMark.asset, ()), abi.encode(word));
        assertEq(harness.identity(source), word <= type(uint160).max ? address(uint160(word)) : address(0));
    }

    function testFuzz_address_requires_exact_size(uint8 length) public {
        vm.assume(length != 32);
        vm.mockCall(source, abi.encodeCall(IMarketAssetMark.asset, ()), new bytes(length));
        assertEq(harness.identity(source), address(0));
    }

    function test_no_code_and_revert_are_unavailable() public {
        vm.expectRevert(MWBoundedMarkRead.MarkUnavailable.selector);
        harness.latest(source);
        assertEq(harness.identity(source), address(0));
        vm.mockCallRevert(source, abi.encodeCall(IMarketAssetMark.latestMark, ()), new bytes(65_536));
        vm.expectRevert(MWBoundedMarkRead.MarkUnavailable.selector);
        harness.latest(source);
    }
}
