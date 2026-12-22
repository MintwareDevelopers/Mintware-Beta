// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MintwareLiquidHook} from "../rwa/MintwareLiquidHook.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";

import {MintwareMarketEngineCore} from "./MintwareMarketEngineCore.sol";

/// @title MintwareMarketEngine
/// @notice Version 2 of the shared market claim, for hookless pools or pools bound to MintwareLiquidHook.
/// @dev The implementation lives in `MintwareMarketEngineCore` so later generations can add
///      execution modes without cloning the market deposit, NAV, adapter, and exit lifecycle.
contract MintwareMarketEngine is MintwareMarketEngineCore {
    uint16 public constant ENGINE_VERSION = 2;

    bytes32 private constant EXPECTED_LIFECYCLE_MODULE_CODEHASH =
        0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1;

    constructor(MarketConfig memory config)
        MintwareMarketEngineCore(config, address(config.poolKey.hooks) != address(0), EXPECTED_LIFECYCLE_MODULE_CODEHASH)
    {
        if (address(config.poolKey.hooks) == address(0)) return;
        MintwareLiquidHook hook = MintwareLiquidHook(address(config.poolKey.hooks));
        address nonQuote = Currency.unwrap(config.poolKey.currency0) == config.quoteAsset
            ? Currency.unwrap(config.poolKey.currency1) : Currency.unwrap(config.poolKey.currency0);
        if (address(hook.poolManager()) != config.poolManager || config.poolKey.fee != 0x800000
            || address(hook.liquidMark()) != config.nonQuoteMark || hook.asset() != nonQuote
            || hook.quoteAsset() != config.quoteAsset || !hook.poolBound()
            || PoolId.unwrap(hook.poolId()) != PoolId.unwrap(PoolIdLibrary.toId(config.poolKey))) revert InvalidConfiguration();
    }
}
