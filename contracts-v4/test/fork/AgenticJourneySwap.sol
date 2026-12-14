// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";

/// @dev Test-only local deployment. No broadcast script or production integration.
contract AgenticJourneySwap is PoolSwapTest {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    constructor(IPoolManager manager_) PoolSwapTest(manager_) {}

    function observe(PoolKey memory key, uint256 assetUnit, bool quoteIs0)
        external view returns (uint160 sqrtPriceX96, int24 tick, uint128 liquidity, uint256 quoteRaw)
    {
        (sqrtPriceX96, tick,,) = manager.getSlot0(key.toId());
        liquidity = manager.getLiquidity(key.toId());
        quoteRaw = MWV4PositionMath.quoteValue(assetUnit, sqrtPriceX96, quoteIs0);
    }
}
