// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @dev Fixed return-copy bound with caller-selected gas. Extra or missing bytes are invalid.
library MWAdapterCall {
    function read(address target, bytes memory input, uint256 gasLimit)
        internal view returns (bool ok, uint256 value)
    {
        assembly ("memory-safe") {
            let output := mload(0x40)
            ok := staticcall(gasLimit, target, add(input, 32), mload(input), output, 32)
            ok := and(ok, eq(returndatasize(), 32))
            value := mload(output)
        }
        if (!ok) value = 0;
    }
}
