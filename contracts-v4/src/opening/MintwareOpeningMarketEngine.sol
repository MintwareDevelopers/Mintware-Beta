// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {MintwareMarketEngineCore} from "../vaults/MintwareMarketEngineCore.sol";
import {MintwareOpeningHook} from "./MintwareOpeningHook.sol";

/// @title MintwareOpeningMarketEngine
/// @notice The shared market engine, unchanged, for a pool created by a market opening.
/// @dev Two additions only: the pool must be this opening's hooked pool with the hook as mark, and new
///      shares are minted only to the opening, which takes new money in the pool's current mix. Shares
///      move and exit freely once minted; exits are the core's in-kind, pro-rata withdraw.
contract MintwareOpeningMarketEngine is MintwareMarketEngineCore {
    bytes32 private constant EXPECTED_LIFECYCLE_MODULE_CODEHASH =
        0x28815e2fe14cdfdbb34859daa3d34dcb34f1e09ab48c8ab6f9449c5c10e42172;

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

    function _update(address from, address to, uint256 value) internal override {
        if (from == address(0) && to != opening) revert MintOnlyThroughOpening();
        super._update(from, to, value);
    }
}
