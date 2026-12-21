// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @dev Shared by lifecycle accounting and quantity exits under engine delegatecall.
/// This is the existing T9 yield namespace; its layout and slot are unchanged.
library MWAdapterYieldStorage {
    bytes32 private constant SLOT = keccak256("mintware.market.adapter-yield.v1");
    struct Layout { mapping(address => uint256) highWaterMark; }
    function layout() internal pure returns (Layout storage s) {
        bytes32 slot = SLOT;
        assembly ("memory-safe") { s.slot := slot }
    }
}
