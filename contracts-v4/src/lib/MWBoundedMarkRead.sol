// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IMarketAssetMark} from "../vaults/IMarketAssetMark.sol";

/// @notice Resource-bounded reads of outside mark sources by hooks.
library MWBoundedMarkRead {
    // Allows composed ratio/TWAP adapters (including cold feed and sequencer reads), while
    // bounding the optional price read on an in-kind exit. More expensive sources are unavailable.
    uint256 internal constant GAS_LIMIT = 150_000;
    error MarkUnavailable();

    function latestMark(IMarketAssetMark source) internal view returns (uint256 price, uint64 at) {
        (bool ok, uint256 p, uint256 t) = _read(address(source), IMarketAssetMark.latestMark.selector, 64);
        if (!ok || t > type(uint64).max) revert MarkUnavailable();
        return (p, uint64(t));
    }

    /// @dev Zero denotes unavailable, including non-canonical address encoding. Admission rejects zero.
    function addressValue(address source, bytes4 selector) internal view returns (address) {
        (bool ok, uint256 word,) = _read(source, selector, 32);
        return ok && word <= type(uint160).max ? address(uint160(word)) : address(0);
    }

    /// @dev Only fixed 32/64-byte ABI responses are accepted. Never copy revert data or extra bytes.
    function _read(address source, bytes4 selector, uint256 size)
        private view returns (bool ok, uint256 first, uint256 second)
    {
        bytes memory input = abi.encodeWithSelector(selector);
        uint256[2] memory words;
        assembly ("memory-safe") {
            ok := staticcall(GAS_LIMIT, source, add(input, 32), 4, 0, 0)
            ok := and(ok, eq(returndatasize(), size))
            if ok {
                returndatacopy(words, 0, size)
                first := mload(words)
                second := mload(add(words, 32))
            }
        }
    }
}
