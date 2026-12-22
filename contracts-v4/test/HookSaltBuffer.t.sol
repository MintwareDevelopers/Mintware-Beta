// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

contract HookSaltBufferTest is Test {
    /// The reused preimage must produce precisely the original candidate for every salt.
    function testFuzz_reused_buffer_preserves_candidates(address deployer, bytes32 initHash, uint256 start) public pure {
        bytes memory buf = abi.encodePacked(bytes1(0xff), deployer, bytes32(0), initHash);
        for (uint256 j; j < 8; ++j) {
            uint256 salt;
            unchecked { salt = start + j; }
            assembly ("memory-safe") { mstore(add(buf, 53), salt) }
            assertEq(keccak256(buf), keccak256(abi.encodePacked(bytes1(0xff), deployer, bytes32(salt), initHash)));
        }
    }

    function test_long_search_does_not_grow_memory() public pure {
        bytes memory buf = abi.encodePacked(bytes1(0xff), address(0x1234), bytes32(0), bytes32(uint256(7)));
        uint256 beforeMemory;
        uint256 afterMemory;
        bytes32 digest;
        assembly ("memory-safe") { beforeMemory := mload(0x40) }
        for (uint256 i; i < 100_000; ++i) {
            assembly ("memory-safe") { mstore(add(buf, 53), i) }
            digest = keccak256(buf);
        }
        assembly ("memory-safe") { afterMemory := mload(0x40) }
        assertEq(beforeMemory, afterMemory);
        assertEq(digest, keccak256(abi.encodePacked(bytes1(0xff), address(0x1234), bytes32(uint256(99_999)), bytes32(uint256(7)))));
    }
}
