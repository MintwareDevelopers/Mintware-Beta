// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {MintwareMarketEngineCore} from "../vaults/MintwareMarketEngineCore.sol";
import {MintwareOpeningHook} from "./MintwareOpeningHook.sol";

interface IOpeningRewards {
    function beforeShareTransfer(address from, address to, uint256 value) external;
}

/// @title MintwareOpeningMarketEngine
/// @notice The shared market engine core for a pool created by a market opening.
/// @dev The pool must be this opening's hooked pool with the hook as mark, and new
///      shares are minted only to the opening, which takes new money in the pool's current mix.
///      Share movements checkpoint the opening's separate fee ledger. Shares move and exit freely
///      once minted; exits are the core's in-kind, pro-rata withdraw.
contract MintwareOpeningMarketEngine is MintwareMarketEngineCore {
    bytes32 private constant EXPECTED_LIFECYCLE_MODULE_CODEHASH =
        0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1;

    address public immutable opening;

    error MintOnlyThroughOpening();

    constructor(MarketConfig memory config)
        MintwareMarketEngineCore(config, true, EXPECTED_LIFECYCLE_MODULE_CODEHASH)
    {
        MintwareOpeningHook hook = MintwareOpeningHook(address(config.poolKey.hooks));
        address opening_ = address(hook.opening());
        PoolKey memory expected = hook.opening().poolKey();
        if (
            config.nonQuoteMark != address(hook) || config.initialOwner != opening_
                || address(hook.poolManager()) != config.poolManager
                || PoolId.unwrap(PoolIdLibrary.toId(expected)) != PoolId.unwrap(PoolIdLibrary.toId(config.poolKey))
        ) revert InvalidConfiguration();
        opening = opening_;
    }

    function openingLimits() external view returns (uint256, uint256, uint16) {
        return (minInitialContribution, principalCap, maxPositionBps);
    }

    /// @notice Immutable valuation rules used by the hook when admitting its outside mark.
    function openingMarkConfig() external view returns (uint64, uint16, uint8, uint8) {
        return (maxMarkAge, maxSpotMarkDeviationBps, quoteIsToken0 ? token1Decimals : token0Decimals, quoteDecimals);
    }

    /// @dev Only the opening mints. Policy reserve settings must never gate its close, claims or adds.
    function _checkReserve(address) internal pure override {}

    function _update(address from, address to, uint256 value) internal override {
        if (from == address(0) && to != opening) revert MintOnlyThroughOpening();
        // Compact the fixed, no-return callback at each inlined mint/burn/transfer site.
        // The immutable opening was validated against the pool hook during construction.
        address target = opening;
        bytes4 selector = IOpeningRewards.beforeShareTransfer.selector;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, selector)
            mstore(add(ptr, 4), from)
            mstore(add(ptr, 36), to)
            mstore(add(ptr, 68), value)
            if iszero(call(gas(), target, 0, ptr, 100, 0, 0)) {
                returndatacopy(ptr, 0, returndatasize())
                revert(ptr, returndatasize())
            }
        }
        super._update(from, to, value);
    }
}
