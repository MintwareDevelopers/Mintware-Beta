// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MintwareRwaAppraisalHook} from "../rwa/MintwareRwaAppraisalHook.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";

import {MintwareMarketEngineCore} from "./MintwareMarketEngineCore.sol";

/// @title MintwareMarketEngine
/// @notice Version 2 of the shared market claim, for hookless or open liquid-mode pools.
/// @dev The implementation lives in `MintwareMarketEngineCore` so later generations can add
///      execution modes without cloning the market deposit, NAV, adapter, and exit lifecycle.
contract MintwareMarketEngine is MintwareMarketEngineCore {
    uint16 public constant ENGINE_VERSION = 2;

    bytes32 private constant EXPECTED_LIFECYCLE_MODULE_CODEHASH =
        0x28815e2fe14cdfdbb34859daa3d34dcb34f1e09ab48c8ab6f9449c5c10e42172;

    constructor(MarketConfig memory config)
        MintwareMarketEngineCore(config, address(config.poolKey.hooks) != address(0), EXPECTED_LIFECYCLE_MODULE_CODEHASH)
    {
        if (address(config.poolKey.hooks) == address(0)) return;
        MintwareRwaAppraisalHook hook = MintwareRwaAppraisalHook(address(config.poolKey.hooks));
        address nonQuote = Currency.unwrap(config.poolKey.currency0) == config.quoteAsset
            ? Currency.unwrap(config.poolKey.currency1) : Currency.unwrap(config.poolKey.currency0);
        if (hook.mode() != MintwareRwaAppraisalHook.Mode.Liquid
            || address(hook.poolManager()) != config.poolManager || config.poolKey.fee != 0x800000
            || address(hook.liquidMark()) != config.nonQuoteMark || hook.asset() != nonQuote
            || hook.quoteAsset() != config.quoteAsset || !hook.poolBound()
            || PoolId.unwrap(hook.poolId()) != PoolId.unwrap(PoolIdLibrary.toId(config.poolKey))) revert InvalidConfiguration();
    }
}
